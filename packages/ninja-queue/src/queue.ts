import { NinjaPromise } from "ninja-promise";

import { TaskAbortedError, TaskIgnoredError, TaskTimeoutError } from "./errors.js";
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
const MAX_TRACKED_RECORDS = 100;

interface TaskRecord {
  readonly id: string;
  readonly seq: number;
  readonly name: string | undefined;
  readonly priority: number;
  readonly createdAt: number;
  readonly fn: TaskFunction<unknown>;
  readonly context: TaskContext;
  readonly controller: AbortController;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason?: unknown) => void;
  readonly timeoutMs: number | undefined;
  status: TaskStatus;
  startedAt: number | undefined;
  finishedAt: number | undefined;
  abortRequested: boolean;
  invoked: boolean;
  slotHeld: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  removeExternalListener: (() => void) | undefined;
  snapshot: TaskSnapshot;
}

interface HistoryEntry {
  readonly seq: number;
  readonly snapshot: TaskSnapshot;
}

interface TaskSnapshotDraft {
  createdAt: number;
  finishedAt?: number;
  id: string;
  name?: string;
  priority: number;
  startedAt?: number;
  status: TaskStatus;
}

interface TaskContextDraft {
  id: string;
  name?: string;
  signal: AbortSignal;
}

interface Waiter {
  readonly matcher: TaskMatcher;
  readonly includeFuture: boolean;
  readonly tracked: Map<string, TaskSnapshot>;
  readonly resolve: (summary: WaitSummary) => void;
  readonly reject: (reason?: unknown) => void;
  detachSignal: (() => void) | undefined;
  done: boolean;
  ready: boolean;
}

function isTerminalStatus(status: TaskStatus): boolean {
  return status === "fulfilled" || status === "rejected" || status === "aborted";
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

function assertTimeout(timeoutMs: number): void {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new RangeError("timeoutMs must be a finite number greater than or equal to 0");
  }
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

function createWaitSummary(tracked: Map<string, TaskSnapshot>): WaitSummary {
  let aborted = 0;
  let fulfilled = 0;
  let rejected = 0;

  for (const snapshot of tracked.values()) {
    if (snapshot.status === "fulfilled") {
      fulfilled += 1;
    } else if (snapshot.status === "rejected") {
      rejected += 1;
    } else if (snapshot.status === "aborted") {
      aborted += 1;
    }
  }

  return {
    total: tracked.size,
    aborted,
    rejected,
    fulfilled,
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

/**
 * 並列数制御つきの非同期タスクキューです。
 */
export class NinjaQueue {
  #active: TaskRecord[] = [];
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
  #pendingTrackedRecords: TaskRecord[] = [];
  #publishPending = false;
  #publishing = false;
  #pumping = false;
  #pumpSuspensions = 0;
  #snapshot: QueueSnapshot | undefined;
  #subscribers: Set<(snapshot: QueueSnapshot) => void> = new Set();
  #trackingWaiters = false;
  #waiters: Set<Waiter> = new Set();

  /**
   * 新しいキューを作成します。
   *
   * @throws {RangeError} 設定値が不正な場合
   */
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

  /**
   * 一致するすべてのアクティブなタスクを中断し、新たに中断した件数を返します。
   *
   * @param reason 中断理由（省略時は `TaskAbortedError`）
   * @throws 述語が例外を投げた場合、その例外を同期的に再送出します。
   */
  public abort(matcher: TaskMatcher, reason?: unknown): number {
    const abortReason = reason === undefined ? new TaskAbortedError() : reason;
    let count = 0;

    this.#suspendPump();

    try {
      for (const record of this.#active.slice()) {
        if (!this.#matches(matcher, record.snapshot)) {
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

  /**
   * すべてのアクティブなタスクを中断し、中断した件数を返します。
   *
   * @param reason 中断理由（省略時は `TaskAbortedError`）
   */
  public abortAll(reason?: unknown): number {
    return this.abort(() => true, reason);
  }

  /**
   * タスクをキューに登録します。
   *
   * @throws {RangeError} `timeoutMs` または `conflictPolicy` が不正な場合
   */
  public add<T>(fn: TaskFunction<T>, options: AddTaskOptions = {}): TaskPromise<T> {
    const { name, signal, priority = 0, timeoutMs, conflictPolicy } = options;

    if (timeoutMs !== undefined) {
      assertTimeout(timeoutMs);
    }
    if (conflictPolicy !== undefined) {
      assertConflictPolicy(conflictPolicy);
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
          return attachCancel(NinjaPromise.reject<T>(new TaskIgnoredError(name)), noop);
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
      this.#trackWaiters(record);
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

  /**
   * `queued` 状態のタスクのみを中断し、中断した件数を返します。
   *
   * @param reason 中断理由（省略時は `TaskAbortedError`）
   */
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

  /**
   * 現在のキューのスナップショットを返します。
   *
   * 状態が変化するまで同一のオブジェクトを返します。
   */
  public getSnapshot(): QueueSnapshot {
    if (this.#snapshot === undefined) {
      this.#snapshot = this.#buildSnapshot();
    }

    return this.#snapshot;
  }

  /**
   * ライフサイクルイベントを購読します。
   *
   * 同じ関数を重複登録しても 1 件として扱われます。返された解除関数を呼び出すと、その登録が解除されます。
   */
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

  /**
   * 新規タスクの実行開始を一時停止します。
   *
   * 既に `running` のタスクは継続します。
   */
  public pause(): void {
    if (this.#paused) {
      return;
    }

    this.#paused = true;
    this.#invalidate();
    this.#publish();
  }

  /**
   * 一時停止を解除し、待機中のタスクの起動を再開します。
   */
  public resume(): void {
    if (!this.#paused) {
      return;
    }

    this.#paused = false;
    this.#invalidate();
    this.#publish();
    this.#pump();
  }

  /**
   * 最大並列数を変更します。
   *
   * 上限を引き上げた場合は待機中のタスクを即座に起動します。
   *
   * @throws {RangeError} 値が不正な場合
   */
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

  /**
   * スナップショットが変化するたびに呼び出されるリスナーを登録します。
   *
   * 同じ関数を重複登録しても 1 件として扱われます。返された解除関数を呼び出すと、その登録が解除されます。
   */
  public subscribe(listener: (snapshot: QueueSnapshot) => void): () => void {
    this.#subscribers.add(listener);

    return (): void => {
      this.#subscribers.delete(listener);
    };
  }

  /**
   * `matcher` に一致するタスクがすべて終端状態になるまで待機します。
   *
   * @throws 述語が例外を投げた場合、その例外を同期的に再送出します。
   */
  public wait(matcher: TaskMatcher, options: WaitOptions = {}): NinjaPromise<WaitSummary> {
    const { signal, includeFuture = false } = options;

    if (signal?.aborted === true) {
      return NinjaPromise.reject<WaitSummary>(signal.reason);
    }

    const { reject, promise, resolve } = NinjaPromise.withResolvers<WaitSummary>();
    const tracked = new Map<string, TaskSnapshot>();
    const waiter: Waiter = {
      done: false,
      ready: false,
      reject,
      matcher,
      resolve,
      tracked,
      detachSignal: undefined,
      includeFuture,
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

    if (includeFuture) {
      this.#waiters.add(waiter);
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
        if (this.#matches(matcher, candidate.snapshot)) {
          matched.push(candidate.record);
        }
      }
    } catch (error) {
      if (waiter.done) {
        return promise;
      }

      this.#waiters.delete(waiter);
      waiter.detachSignal?.();
      waiter.detachSignal = undefined;
      throw error;
    }

    if (waiter.done) {
      return promise;
    }

    for (const record of matched) {
      tracked.set(record.id, record.snapshot);
    }

    if (tracked.size === 0 && !includeFuture) {
      waiter.done = true;
      this.#waiters.delete(waiter);
      waiter.detachSignal?.();
      waiter.detachSignal = undefined;
      waiter.resolve(createWaitSummary(tracked));

      return promise;
    }

    if (!includeFuture) {
      this.#waiters.add(waiter);
    }

    waiter.ready = true;
    this.#evaluateWaiter(waiter);

    return promise;
  }

  /**
   * 現在登録されている（または今後追加される）すべてのタスクが終端状態になるまで待機します。
   */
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
    if (!record.controller.signal.aborted) {
      record.controller.abort(reason);
    }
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
        this.#abortTask(record, new TaskTimeoutError(timeoutMs));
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
    if (!waiter.ready || waiter.done || waiter.tracked.size === 0) {
      return;
    }
    if (!this.#hasAllTrackedTerminal(waiter)) {
      return;
    }
    if (waiter.includeFuture) {
      if (this.#hasActiveMatch(waiter)) {
        return;
      }
      if (waiter.done || !this.#hasAllTrackedTerminal(waiter)) {
        return;
      }
    }

    waiter.done = true;
    this.#waiters.delete(waiter);
    waiter.detachSignal?.();
    waiter.detachSignal = undefined;
    waiter.resolve(createWaitSummary(waiter.tracked));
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
    record.reject(reason);
    this.#disposeTask(record);
    this.#invalidate();
    this.#emit("task:aborted", record.snapshot, reason);
    this.#emit("task:settled", record.snapshot);
    this.#publish();
    this.#updateWaiters(record);
    this.#pump();
  }

  #hasActiveMatch(waiter: Waiter): boolean {
    for (const record of this.#active.slice()) {
      if (waiter.done) {
        return true;
      }
      try {
        if (this.#matches(waiter.matcher, record.snapshot)) {
          return true;
        }
      } catch {
        continue;
      }
    }

    return false;
  }

  #hasAllTrackedTerminal(waiter: Waiter): boolean {
    for (const snapshot of waiter.tracked.values()) {
      if (!isTerminalStatus(snapshot.status)) {
        return false;
      }
    }

    return true;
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

    return new RegExp(matcher.source, matcher.flags).test(snapshot.name);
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
    if (timeoutMs === 0) {
      this.#abortTask(record, new TaskTimeoutError(0));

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

  #trackWaiters(record: TaskRecord): void {
    if (this.#trackingWaiters) {
      this.#pendingTrackedRecords.push(record);

      return;
    }

    this.#trackingWaiters = true;
    const pending: TaskRecord[] = [record];

    try {
      let processed = 0;

      while (pending.length > 0 && processed < MAX_TRACKED_RECORDS) {
        const current = pending.shift();

        if (current === undefined) {
          break;
        }

        processed += 1;

        for (const waiter of new Set(this.#waiters)) {
          if (!waiter.includeFuture || waiter.done || waiter.tracked.has(current.id)) {
            continue;
          }

          try {
            if (this.#matches(waiter.matcher, current.snapshot) && !waiter.done) {
              waiter.tracked.set(current.id, current.snapshot);
            }
          } catch {
            continue;
          }
        }

        if (this.#pendingTrackedRecords.length > 0) {
          pending.push(...this.#pendingTrackedRecords);
          this.#pendingTrackedRecords.length = 0;
        }
      }
    } finally {
      this.#trackingWaiters = false;
      this.#pendingTrackedRecords.length = 0;
    }
  }

  #updateWaiters(record: TaskRecord): void {
    for (const waiter of this.#waiters) {
      if (waiter.tracked.has(record.id)) {
        waiter.tracked.set(record.id, record.snapshot);
      }
    }

    this.#checkWaiters();
  }
}
