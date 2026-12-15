import { NinjaPromise } from "ninja-promise";

import {
  QueueClosedError,
  TaskAbortedError,
  TaskIgnoredError,
  TaskTimeoutError,
} from "./errors.js";
import type {
  TaskStatus,
  TaskContext,
  TaskMatcher,
  TaskPromise,
  WaitOptions,
  WaitSummary,
  TaskFunction,
  TaskSnapshot,
  QueueEventMap,
  QueueSnapshot,
  AddTaskOptions,
  ConflictPolicy,
  NinjaQueueOptions,
} from "./types.js";

let nextTaskSequence = 0;

const MAX_PUBLISH_PASSES = 100;
const MAX_REPLACE_ABORT_PASSES = 100;

type TaskRecord = {
  readonly fn: TaskFunction<unknown>;
  readonly id: string;
  readonly seq: number;
  readonly name: string | undefined;
  readonly reject: (reason?: unknown) => void;
  readonly context: TaskContext;
  readonly resolve: (value: unknown) => void;
  readonly priority: number;
  readonly createdAt: number;
  readonly timeoutMs: number | undefined;
  readonly controller: AbortController;
  readonly externalSignal: AbortSignal | undefined;

  timer: ReturnType<typeof setTimeout> | undefined;
  status: TaskStatus;
  invoked: boolean;
  slotHeld: boolean;
  snapshot: TaskSnapshot;
  startedAt: number | undefined;
  finishedAt: number | undefined;
  abortRequested: boolean;
  removeExternalListener: (() => void) | undefined;
};

type HistoryEntry = {
  readonly seq: number;
  readonly snapshot: TaskSnapshot;
};

type TaskSnapshotDraft = {
  id: string;
  name?: string;
  status: TaskStatus;
  priority: number;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
};

type TaskContextDraft = {
  id: string;
  name?: string;
  signal: AbortSignal;
};

type Waiter = {
  readonly reject: (reason?: unknown) => void;
  readonly resolve: (summary: WaitSummary) => void;
  readonly pendingIds: Set<string>;

  done: boolean;
  total: number;
  aborted: number;
  rejected: number;
  fulfilled: number;
  detachSignal: (() => void) | undefined;
};

function isRegExp(value: TaskMatcher): value is RegExp {
  // oxlint-disable-next-line @nkzw/no-instanceof -- ブラウザー互換かつ Symbol.toStringTag による誤判定を避けるため instanceof を使用します。
  return value instanceof RegExp;
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function assertMatcher(matcher: TaskMatcher): void {
  if (typeof matcher !== "string" && typeof matcher !== "function" && !isRegExp(matcher)) {
    throw new TypeError("matcher must be a string, RegExp, or predicate function");
  }
}

function assertConflictPolicy(policy: ConflictPolicy): void {
  if (policy !== "allow" && policy !== "replace" && policy !== "ignore") {
    throw new RangeError('conflictPolicy must be one of "allow", "replace", or "ignore"');
  }
}

function assertConcurrency(concurrency: number): void {
  if (concurrency !== Infinity && (!Number.isInteger(concurrency) || concurrency < 1)) {
    throw new RangeError("concurrency must be Infinity or an integer greater than or equal to 1");
  }
}

function assertMaxHistory(maxHistory: number): void {
  if (!Number.isInteger(maxHistory) || maxHistory < 0) {
    throw new RangeError("maxHistory must be an integer greater than or equal to 0");
  }
}

function assertPriority(priority: number): void {
  if (!Number.isFinite(priority)) {
    throw new RangeError("priority must be a finite number");
  }
}

function assertTimeout(timeoutMs: number): void {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new RangeError("timeoutMs must be a finite number greater than or equal to 0");
  }
}

function normalizeMatcher(matcher: TaskMatcher): TaskMatcher {
  if (isRegExp(matcher)) {
    return new RegExp(matcher.source, matcher.flags);
  }

  return matcher;
}

function createTaskSnapshot(
  id: string,
  name: string | undefined,
  status: TaskStatus,
  priority: number,
  createdAt: number,
  startedAt: number | undefined,
  finishedAt: number | undefined,
): TaskSnapshot {
  const snapshot: TaskSnapshotDraft = {
    id,
    status,
    priority,
    createdAt,
  };

  if (name !== undefined) {
    snapshot.name = name;
  }
  if (startedAt !== undefined) {
    snapshot.startedAt = startedAt;
  }
  if (finishedAt !== undefined) {
    snapshot.finishedAt = finishedAt;
  }

  return Object.freeze(snapshot);
}

function createTaskContext(id: string, name: string | undefined, signal: AbortSignal): TaskContext {
  const context: TaskContextDraft = {
    id,
    signal,
  };

  if (name !== undefined) {
    context.name = name;
  }

  return Object.freeze(context);
}

function createWaitSummary(waiter: Waiter): WaitSummary {
  return {
    total: waiter.total,
    aborted: waiter.aborted,
    rejected: waiter.rejected,
    fulfilled: waiter.fulfilled,
  };
}

function noop(): undefined {
  return undefined;
}

function attachCancel<T>(
  promise: NinjaPromise<T>,
  cancel: (reason?: unknown) => void,
): TaskPromise<T> {
  Object.defineProperty(promise, "cancel", {
    value: cancel,
    writable: false,
    enumerable: false,
    configurable: true,
  });

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- cancel を実行時に定義するため、戻り値だけを交差型として扱います。
  return promise as TaskPromise<T>;
}

function swallowRejection(promise: Promise<unknown>): void {
  promise.catch(noop);
}

/** [Document](https://tai-kun.github.io/ninja-queue/guides/#architecture-overview) */
export class NinjaQueue {
  #active: TaskRecord[] = [];
  #closed = false;
  #concurrency: number;
  #defaultConflictPolicy: ConflictPolicy;
  #defaultTimeoutMs: number | undefined;
  #eventListeners: Map<keyof QueueEventMap, Set<(...args: never[]) => void>> = new Map();
  #heldSlots = 0;
  #history: HistoryEntry[] = [];
  #idle = true;
  #lastPublished: QueueSnapshot | undefined = undefined;
  #maxHistory: number;
  #paused: boolean;
  #publishPending = false;
  #publishing = false;
  #pumping = false;
  #pumpSuspensions = 0;
  #snapshot: QueueSnapshot | undefined;
  #subscribers: Set<(snapshot: QueueSnapshot) => void> = new Set();
  #waiters: Set<Waiter> = new Set();

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#type-ninja-queue-options) */
  public constructor(options: NinjaQueueOptions = {}) {
    const {
      autoStart = true,
      maxHistory = 0,
      concurrency = Infinity,
      defaultTimeoutMs,
      defaultConflictPolicy = "allow",
    } = options;

    assertConcurrency(concurrency);
    assertMaxHistory(maxHistory);
    if (defaultTimeoutMs !== undefined) {
      assertTimeout(defaultTimeoutMs);
    }
    assertConflictPolicy(defaultConflictPolicy);

    this.#concurrency = concurrency;
    this.#maxHistory = maxHistory;
    this.#defaultTimeoutMs = defaultTimeoutMs;
    this.#defaultConflictPolicy = defaultConflictPolicy;
    this.#paused = !autoStart;
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/cancellation-and-timeouts/#bulk-abort-and-clear) */
  public abort(matcher: TaskMatcher, reason?: unknown): number {
    assertMatcher(matcher);
    const normalizedMatcher = normalizeMatcher(matcher);
    const abortReason = reason === undefined ? new TaskAbortedError() : reason;
    let count = 0;

    this.#suspendPump();

    try {
      for (const record of this.#active.slice()) {
        if (record.status !== "queued" && record.status !== "running") {
          continue;
        }
        if (!this.#matches(normalizedMatcher, record.snapshot)) {
          continue;
        }
        if (this.#abortTask(record, abortReason)) {
          count += 1;
        }
      }
    } finally {
      this.#resumePump();
    }

    return count;
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/cancellation-and-timeouts/#bulk-abort-and-clear) */
  public abortAll(reason?: unknown): number {
    return this.abort(() => true, reason);
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#methods) */
  public add<T>(fn: TaskFunction<T>, options: AddTaskOptions = {}): TaskPromise<T> {
    if (typeof fn !== "function") {
      throw new TypeError("fn must be a function");
    }

    const { name, signal, priority = 0, timeoutMs, conflictPolicy } = options;

    assertPriority(priority);
    if (timeoutMs !== undefined) {
      assertTimeout(timeoutMs);
    }
    if (conflictPolicy !== undefined) {
      assertConflictPolicy(conflictPolicy);
    }
    if (this.#closed) {
      return attachCancel(NinjaPromise.reject<T>(new QueueClosedError()), noop);
    }
    if (signal?.aborted === true) {
      return attachCancel(NinjaPromise.reject<T>(signal.reason), noop);
    }

    const policy = name === undefined ? "allow" : (conflictPolicy ?? this.#defaultConflictPolicy);

    let pumpSuspended = false;

    try {
      if (name !== undefined && policy !== "allow") {
        const conflicts = this.#active.filter((record) => record.name === name);

        if (policy === "ignore" && conflicts.length > 0) {
          return attachCancel(
            NinjaPromise.reject<T>(new TaskIgnoredError({ taskName: name })),
            noop,
          );
        }
        if (policy === "replace") {
          const reason = new TaskAbortedError();

          this.#suspendPump();
          pumpSuspended = true;

          for (let pass = 0; pass < MAX_REPLACE_ABORT_PASSES; pass += 1) {
            const activeConflicts = this.#active.filter((record) => record.name === name);

            if (activeConflicts.length === 0) {
              break;
            }

            let aborted = 0;

            for (const record of activeConflicts) {
              if (this.#abortTask(record, reason)) {
                aborted += 1;
              }
            }
            if (aborted === 0) {
              break;
            }
          }
        }
      }

      if (this.#closed) {
        return attachCancel(NinjaPromise.reject<T>(new QueueClosedError()), noop);
      }
      if (isSignalAborted(signal)) {
        return attachCancel(NinjaPromise.reject<T>(signal?.reason), noop);
      }

      const { reject, promise, resolve } = NinjaPromise.withResolvers<T>();
      const seq = ++nextTaskSequence;
      const id = `task-${seq}`;
      const createdAt = Date.now();
      const controller = new AbortController();
      const snapshot = createTaskSnapshot(
        id,
        name,
        "queued",
        priority,
        createdAt,
        undefined,
        undefined,
      );
      const record: TaskRecord = {
        fn,
        id,
        seq,
        name,
        timer: undefined,
        reject: (reason?: unknown): void => {
          reject(reason);
        },
        status: "queued",
        context: createTaskContext(id, name, controller.signal),
        invoked: false,
        resolve: (value: unknown): void => {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- settle で型消去された結果を復元します。
          resolve(value as T | PromiseLike<T>);
        },
        priority,
        slotHeld: false,
        snapshot,
        createdAt,
        startedAt: undefined,
        timeoutMs: timeoutMs ?? this.#defaultTimeoutMs,
        controller,
        finishedAt: undefined,
        abortRequested: false,
        externalSignal: signal,
        removeExternalListener: undefined,
      };

      if (signal !== undefined) {
        const onAbort = (): void => {
          this.#abortTask(record, signal.reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        record.removeExternalListener = (): void => {
          signal.removeEventListener("abort", onAbort);
        };
      }

      const taskPromise = attachCancel(promise, (reason?: unknown): void => {
        this.#abortTask(record, reason === undefined ? new TaskAbortedError() : reason);
      });

      this.#active.push(record);
      this.#idle = false;
      this.#invalidate();
      this.#emit("task:queued", snapshot);
      this.#publish();
      this.#pump();

      return taskPromise;
    } finally {
      if (pumpSuspended) {
        this.#resumePump();
      }
    }
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/cancellation-and-timeouts/#bulk-abort-and-clear) */
  public clearQueue(reason?: unknown): number {
    const abortReason = reason === undefined ? new TaskAbortedError() : reason;
    let count = 0;

    this.#suspendPump();

    try {
      for (const record of this.#active.slice()) {
        if (record.status !== "queued") {
          continue;
        }
        if (this.#abortTask(record, abortReason)) {
          count += 1;
        }
      }
    } finally {
      this.#resumePump();
    }

    return count;
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/waiting-and-events/#graceful-shutdown) */
  public close(): void {
    if (this.#closed) {
      return;
    }

    this.#closed = true;
    this.#invalidate();
    this.#emit("close");
    this.#publish();
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/waiting-and-events/#snapshots-and-subscribe) */
  public getSnapshot(): QueueSnapshot {
    if (this.#snapshot === undefined) {
      this.#snapshot = this.#buildSnapshot();
    }

    return this.#snapshot;
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/waiting-and-events/#events-and-on) */
  public on<K extends keyof QueueEventMap>(event: K, listener: QueueEventMap[K]): () => void {
    let listeners = this.#eventListeners.get(event);

    if (listeners === undefined) {
      listeners = new Set();
      this.#eventListeners.set(event, listeners);
    }

    const entry = listener;
    listeners.add(entry);

    return (): void => {
      listeners.delete(entry);
    };
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/scheduling/#pause-and-resume) */
  public pause(): void {
    if (this.#paused) {
      return;
    }

    this.#paused = true;
    this.#invalidate();
    this.#publish();
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/waiting-and-events/#graceful-shutdown) */
  public reopen(): void {
    if (!this.#closed) {
      return;
    }

    this.#closed = false;
    this.#invalidate();
    this.#publish();
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/scheduling/#pause-and-resume) */
  public resume(): void {
    if (!this.#paused) {
      return;
    }

    this.#paused = false;
    this.#invalidate();
    this.#publish();
    this.#pump();
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/scheduling/#dynamic-concurrency) */
  public setConcurrency(concurrency: number): void {
    assertConcurrency(concurrency);
    if (concurrency === this.#concurrency) {
      return;
    }

    this.#concurrency = concurrency;
    this.#invalidate();
    this.#publish();
    this.#pump();
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/waiting-and-events/#snapshots-and-subscribe) */
  public subscribe(listener: (snapshot: QueueSnapshot) => void): () => void {
    this.#subscribers.add(listener);

    return (): void => {
      this.#subscribers.delete(listener);
    };
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/waiting-and-events/#wait-and-wait-all) */
  public wait(matcher: TaskMatcher, options: WaitOptions = {}): NinjaPromise<WaitSummary> {
    assertMatcher(matcher);
    const normalizedMatcher = normalizeMatcher(matcher);
    const { signal } = options;

    if (signal?.aborted === true) {
      return NinjaPromise.reject<WaitSummary>(signal.reason);
    }

    const { reject, promise, resolve } = NinjaPromise.withResolvers<WaitSummary>();
    const pendingIds = new Set<string>();
    const waiter: Waiter = {
      done: false,
      total: 0,
      reject,
      aborted: 0,
      resolve,
      rejected: 0,
      fulfilled: 0,
      pendingIds,
      detachSignal: undefined,
    };

    if (signal !== undefined) {
      const onAbort = (): void => {
        this.#rejectWaiter(waiter, signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      waiter.detachSignal = (): void => {
        signal.removeEventListener("abort", onAbort);
      };
    }

    const candidates = this.#active.map((record) => ({
      record,
      snapshot: record.snapshot,
    }));
    const matched: TaskRecord[] = [];

    try {
      for (const candidate of candidates) {
        if (waiter.done) {
          break;
        }
        if (this.#matches(normalizedMatcher, candidate.snapshot)) {
          matched.push(candidate.record);
        }
      }
    } catch (error) {
      if (waiter.done) {
        return promise;
      }

      waiter.done = true;
      waiter.detachSignal?.();
      waiter.detachSignal = undefined;
      throw error;
    }

    if (waiter.done) {
      return promise;
    }

    for (const record of matched) {
      this.#recordWaiterMatch(waiter, record);
    }

    if (waiter.total === 0) {
      waiter.done = true;
      waiter.detachSignal?.();
      waiter.detachSignal = undefined;
      waiter.resolve(createWaitSummary(waiter));

      return promise;
    }

    this.#waiters.add(waiter);
    this.#evaluateWaiter(waiter);

    return promise;
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/waiting-and-events/#wait-and-wait-all) */
  public waitAll(options: WaitOptions = {}): NinjaPromise<WaitSummary> {
    return this.wait(() => true, options);
  }

  #abortTask(record: TaskRecord, reason: unknown): boolean {
    if (record.status !== "queued" && record.status !== "running") {
      return false;
    }
    if (record.abortRequested) {
      return false;
    }

    record.abortRequested = true;
    this.#finishAborted(record, reason);

    return true;
  }

  #addHistory(record: TaskRecord): void {
    if (this.#maxHistory === 0) {
      return;
    }

    this.#history.push({
      seq: record.seq,
      snapshot: record.snapshot,
    });
    if (this.#history.length > this.#maxHistory) {
      this.#history.shift();
    }
  }

  #armTimeout(record: TaskRecord, timeoutMs: number, remaining: number): void {
    // setTimeout は 2^31-1 ms を超えると即時発火するため、区間ごとに再設定します。
    const delay = Math.min(remaining, 2_147_483_647);

    record.timer = setTimeout(() => {
      record.timer = undefined;

      if (record.status !== "running") {
        return;
      }

      const next = remaining - delay;

      if (next > 0) {
        this.#armTimeout(record, timeoutMs, next);
      } else {
        this.#abortTask(record, new TaskTimeoutError({ timeoutMs }));
      }
    }, delay);
  }

  #buildSnapshot(): QueueSnapshot {
    const entries: HistoryEntry[] = this.#active.map((record) => ({
      seq: record.seq,
      snapshot: record.snapshot,
    }));

    entries.push(...this.#history);
    entries.sort((a, b) => a.seq - b.seq);

    const snapshot: QueueSnapshot = {
      tasks: Object.freeze(entries.map((entry) => entry.snapshot)),
      isIdle: this.#isIdle(),
      isClosed: this.#closed,
      isPaused: this.#paused,
      concurrency: this.#concurrency,
      queuedCount: this.#active.filter((record) => record.status === "queued").length,
      runningCount: this.#heldSlots,
    };

    return Object.freeze(snapshot);
  }

  #checkWaiters(): void {
    for (const waiter of new Set(this.#waiters)) {
      this.#evaluateWaiter(waiter);
    }
  }

  #disposeTask(record: TaskRecord): void {
    if (record.timer !== undefined) {
      clearTimeout(record.timer);
      record.timer = undefined;
    }
    if (record.removeExternalListener !== undefined) {
      record.removeExternalListener();
      record.removeExternalListener = undefined;
    }
  }

  #emit<K extends keyof QueueEventMap>(event: K, ...args: Parameters<QueueEventMap[K]>): void {
    const listeners = this.#eventListeners.get(event);

    if (listeners === undefined) {
      return;
    }

    for (const listener of new Set(listeners)) {
      try {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- on() の型でイベント名と引数の対応を保証しています。
        (listener as (...args: Parameters<QueueEventMap[K]>) => void)(...args);
      } catch {
        continue;
      }
    }
  }

  #emitIdleIfNeeded(): void {
    const idle = this.#isIdle();

    if (idle === this.#idle) {
      return;
    }

    this.#idle = idle;
    if (idle) {
      this.#emit("idle");
    }
  }

  #evaluateWaiter(waiter: Waiter): void {
    if (waiter.done || waiter.total === 0 || waiter.pendingIds.size > 0) {
      return;
    }

    waiter.done = true;
    this.#waiters.delete(waiter);
    waiter.detachSignal?.();
    waiter.detachSignal = undefined;
    waiter.resolve(createWaitSummary(waiter));
  }

  #finishAborted(record: TaskRecord, reason: unknown): void {
    if (record.status !== "queued" && record.status !== "running") {
      return;
    }

    const wasRunning = record.status === "running";

    record.status = "aborted";
    record.finishedAt = Date.now();
    this.#removeActive(record);

    if (wasRunning && !record.invoked) {
      this.#releaseSlot(record);
    }

    record.snapshot = createTaskSnapshot(
      record.id,
      record.name,
      "aborted",
      record.priority,
      record.createdAt,
      record.startedAt,
      record.finishedAt,
    );
    this.#addHistory(record);
    this.#disposeTask(record);
    this.#invalidate();
    record.reject(reason);
    if (!record.controller.signal.aborted) {
      record.controller.abort(reason);
    }
    this.#emit("task:aborted", record.snapshot, reason);
    this.#emit("task:settled", record.snapshot);
    this.#publish();
    this.#updateWaiters(record);
    this.#pump();
  }

  #invalidate(): void {
    this.#snapshot = undefined;
  }

  #isIdle(): boolean {
    return this.#active.length === 0 && this.#heldSlots === 0;
  }

  #matches(matcher: TaskMatcher, snapshot: TaskSnapshot): boolean {
    if (typeof matcher === "string") {
      return snapshot.name === matcher;
    }
    if (typeof matcher === "function") {
      return matcher(snapshot);
    }
    if (snapshot.name === undefined) {
      return false;
    }

    matcher.lastIndex = 0;

    return matcher.test(snapshot.name);
  }

  #nextQueued(): TaskRecord | undefined {
    let next: TaskRecord | undefined;

    for (const record of this.#active) {
      if (record.status !== "queued") {
        continue;
      }
      if (
        next === undefined ||
        record.priority > next.priority ||
        (record.priority === next.priority && record.seq < next.seq)
      ) {
        next = record;
      }
    }

    return next;
  }

  #notify(snapshot: QueueSnapshot): boolean {
    for (const listener of new Set(this.#subscribers)) {
      try {
        listener(snapshot);
      } catch {
        if (this.#publishPending) {
          return true;
        }
      }
      if (this.#publishPending) {
        return true;
      }
    }

    return false;
  }

  #notifyFinal(snapshot: QueueSnapshot): void {
    for (const listener of new Set(this.#subscribers)) {
      try {
        listener(snapshot);
      } catch {
        continue;
      }
    }
  }

  #publish(): void {
    if (this.#publishing) {
      this.#publishPending = true;

      return;
    }

    const snapshot = this.getSnapshot();

    if (snapshot === this.#lastPublished) {
      return;
    }

    this.#publishing = true;

    try {
      let pending = false;

      for (let pass = 0; pass < MAX_PUBLISH_PASSES; pass += 1) {
        this.#publishPending = false;
        const current = this.getSnapshot();

        pending = this.#notify(current);
        if (!pending) {
          this.#lastPublished = current;
          break;
        }
      }

      if (pending) {
        this.#publishPending = false;
        const current = this.getSnapshot();

        this.#notifyFinal(current);
        this.#publishPending = false;
        this.#lastPublished = undefined;
      }
    } finally {
      this.#publishing = false;
    }

    this.#emitIdleIfNeeded();
  }

  #pump(): void {
    if (this.#pumping || this.#pumpSuspensions > 0) {
      return;
    }

    this.#pumping = true;

    try {
      while (!this.#paused && this.#heldSlots < this.#concurrency) {
        const record = this.#nextQueued();

        if (record === undefined) {
          break;
        }

        this.#startTask(record);
      }
    } finally {
      this.#pumping = false;
    }
  }

  #recordWaiterMatch(waiter: Waiter, record: TaskRecord): void {
    if (waiter.done || waiter.pendingIds.has(record.id)) {
      return;
    }

    waiter.total += 1;

    if (record.status === "fulfilled") {
      waiter.fulfilled += 1;
    } else if (record.status === "rejected") {
      waiter.rejected += 1;
    } else if (record.status === "aborted") {
      waiter.aborted += 1;
    } else {
      waiter.pendingIds.add(record.id);
    }
  }

  #rejectWaiter(waiter: Waiter, reason: unknown): void {
    if (waiter.done) {
      return;
    }

    waiter.done = true;
    this.#waiters.delete(waiter);
    waiter.detachSignal?.();
    waiter.detachSignal = undefined;
    waiter.reject(reason);
  }

  #releaseSlot(record: TaskRecord): void {
    if (!record.slotHeld) {
      return;
    }

    record.slotHeld = false;
    this.#heldSlots -= 1;
  }

  #removeActive(record: TaskRecord): void {
    const index = this.#active.indexOf(record);

    if (index !== -1) {
      this.#active.splice(index, 1);
    }
  }

  #resumePump(): void {
    if (this.#pumpSuspensions === 0) {
      return;
    }

    this.#pumpSuspensions -= 1;
    if (this.#pumpSuspensions === 0) {
      this.#pump();
    }
  }

  #settle(record: TaskRecord, outcome: "fulfilled" | "rejected", value: unknown): void {
    if (record.status === "aborted") {
      this.#releaseSlot(record);
      this.#invalidate();
      this.#publish();
      this.#pump();

      return;
    }
    if (record.status !== "running") {
      return;
    }

    this.#releaseSlot(record);
    record.status = outcome;
    record.finishedAt = Date.now();
    this.#removeActive(record);
    record.snapshot = createTaskSnapshot(
      record.id,
      record.name,
      outcome,
      record.priority,
      record.createdAt,
      record.startedAt,
      record.finishedAt,
    );
    this.#addHistory(record);
    this.#disposeTask(record);
    this.#invalidate();

    if (outcome === "fulfilled") {
      record.resolve(value);
      this.#emit("task:fulfilled", record.snapshot, value);
    } else {
      record.reject(value);
      this.#emit("task:rejected", record.snapshot, value);
    }

    this.#emit("task:settled", record.snapshot);
    this.#publish();
    this.#updateWaiters(record);
    this.#pump();
  }

  #startTask(record: TaskRecord): void {
    if (record.status !== "queued") {
      return;
    }
    if (record.externalSignal?.aborted === true) {
      this.#abortTask(record, record.externalSignal.reason);

      return;
    }

    record.status = "running";
    record.startedAt = Date.now();
    record.slotHeld = true;
    this.#heldSlots += 1;
    record.snapshot = createTaskSnapshot(
      record.id,
      record.name,
      "running",
      record.priority,
      record.createdAt,
      record.startedAt,
      undefined,
    );
    this.#invalidate();

    const timeoutMs = record.timeoutMs;

    if (timeoutMs !== undefined && timeoutMs > 0) {
      this.#armTimeout(record, timeoutMs, timeoutMs);
    }

    this.#emit("task:start", record.snapshot);
    this.#publish();

    if (record.status !== "running") {
      return;
    }
    if (isSignalAborted(record.externalSignal)) {
      this.#abortTask(record, record.externalSignal?.reason);

      return;
    }
    if (timeoutMs === 0) {
      this.#abortTask(record, new TaskTimeoutError({ timeoutMs: 0 }));

      return;
    }

    record.invoked = true;

    let result: unknown;

    try {
      result = record.fn(record.context);
    } catch (error) {
      this.#settle(record, "rejected", error);

      return;
    }

    swallowRejection(
      Promise.resolve(result).then(
        (value: unknown): void => {
          this.#settle(record, "fulfilled", value);
        },
        (error: unknown): void => {
          this.#settle(record, "rejected", error);
        },
      ),
    );
  }

  #suspendPump(): void {
    this.#pumpSuspensions += 1;
  }

  #updateWaiters(record: TaskRecord): void {
    for (const waiter of this.#waiters) {
      if (!waiter.pendingIds.delete(record.id)) {
        continue;
      }
      if (record.status === "fulfilled") {
        waiter.fulfilled += 1;
      } else if (record.status === "rejected") {
        waiter.rejected += 1;
      } else if (record.status === "aborted") {
        waiter.aborted += 1;
      }
    }

    this.#checkWaiters();
  }
}
