import { vi, test, expect, describe, afterEach } from "vite-plus/test";

import {
  NinjaQueue,
  NinjaQueueError,
  TaskAbortedError,
  TaskIgnoredError,
  TaskTimeoutError,
} from "../src/index.js";
import type { TaskContext, TaskPromise, TaskSnapshot } from "../src/index.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return {
    reject,
    promise,
    resolve,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 10; index++) {
    await Promise.resolve();
  }
}

function findTask(queue: NinjaQueue, name: string) {
  return queue.getSnapshot().tasks.find((task) => task.name === name);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("conflictPolicy: allow", () => {
  test("既定値は allow で同名タスクを中断せず並行実行する", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const firstFn = vi.fn(() => first.promise);
    const secondFn = vi.fn(() => second.promise);
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);

    // 実行
    const firstPromise = queue.add(firstFn, { name: "same" });
    const secondPromise = queue.add(secondFn, { name: "same" });
    await flushMicrotasks();

    // 検証
    expect(firstFn).toHaveBeenCalledTimes(1);
    expect(secondFn).toHaveBeenCalledTimes(1);
    expect(aborted).not.toHaveBeenCalled();
    expect(findTask(queue, "same")?.status).toBe("running");
    expect(
      queue.getSnapshot().tasks.filter((task) => task.name === "same" && task.status === "running"),
    ).toHaveLength(2);

    first.resolve("first");
    second.resolve("second");
    await flushMicrotasks();
    expect(firstPromise.status).toBe("fulfilled");
    expect(secondPromise.status).toBe("fulfilled");
  });

  test("defaultConflictPolicy の ignore がタスク単位の指定なしで適用される", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      defaultConflictPolicy: "ignore",
    });
    const first = createDeferred<string>();
    const firstPromise = queue.add(() => first.promise, { name: "same" });
    await flushMicrotasks();
    const fn = vi.fn(() => "ignored");

    // 実行
    const ignoredPromise = queue.add(fn, { name: "same" });

    // 検証
    expect(ignoredPromise.status).toBe("rejected");
    if (ignoredPromise.status === "rejected") {
      expect(ignoredPromise.reason).toBeInstanceOf(TaskIgnoredError);
    }
    expect(fn).not.toHaveBeenCalled();
    expect(firstPromise.status).toBe("pending");
    expect(queue.getSnapshot().tasks.filter((task) => task.name === "same")).toHaveLength(1);

    first.resolve("first");
    await flushMicrotasks();
  });

  test("defaultConflictPolicy が ignore でもタスク単位の allow 指定が優先される", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      defaultConflictPolicy: "ignore",
    });
    const first = createDeferred<string>();
    const firstPromise = queue.add(() => first.promise, { name: "same" });
    await flushMicrotasks();
    const secondFn = vi.fn(() => "allowed");

    // 実行
    const secondPromise = queue.add(secondFn, {
      name: "same",
      conflictPolicy: "allow",
    });
    await flushMicrotasks();

    // 検証
    expect(secondFn).toHaveBeenCalledTimes(1);
    expect(secondPromise.status).toBe("fulfilled");
    if (secondPromise.status === "fulfilled") {
      expect(secondPromise.value).toBe("allowed");
    }
    expect(firstPromise.status).toBe("pending");

    first.resolve("first");
    await flushMicrotasks();
  });

  test("name が undefined なら conflictPolicy は常に allow として扱われる", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      defaultConflictPolicy: "ignore",
    });
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const firstFn = vi.fn(() => first.promise);
    const secondFn = vi.fn(() => second.promise);
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);

    // 実行
    const firstPromise = queue.add(firstFn, { conflictPolicy: "ignore" });
    const secondPromise = queue.add(secondFn, { conflictPolicy: "replace" });
    await flushMicrotasks();

    // 検証
    expect(firstFn).toHaveBeenCalledTimes(1);
    expect(secondFn).toHaveBeenCalledTimes(1);
    expect(aborted).not.toHaveBeenCalled();
    expect(firstPromise.status).toBe("pending");
    expect(secondPromise.status).toBe("pending");
    expect(queue.getSnapshot().runningCount).toBe(2);

    first.resolve("first");
    second.resolve("second");
    await flushMicrotasks();
  });
});

describe("conflictPolicy: ignore", () => {
  test("既存の同名アクティブタスクがある場合は TaskIgnoredError で拒否し、登録しない", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const first = createDeferred<string>();
    const firstPromise = queue.add(() => first.promise, { name: "same" });
    await flushMicrotasks();
    const events: string[] = [];
    queue.on("task:queued", () => events.push("queued"));
    queue.on("task:start", () => events.push("start"));
    queue.on("task:aborted", () => events.push("aborted"));
    queue.on("task:settled", () => events.push("settled"));
    queue.on("idle", () => events.push("idle"));
    const fn = vi.fn(() => "skipped");

    // 実行
    const ignoredPromise = queue.add(fn, {
      name: "same",
      conflictPolicy: "ignore",
    });

    // 検証
    expect(ignoredPromise.status).toBe("rejected");
    if (ignoredPromise.status === "rejected") {
      expect(ignoredPromise.reason).toBeInstanceOf(TaskIgnoredError);
      const reason = ignoredPromise.reason;
      if (reason instanceof TaskIgnoredError) {
        expect(reason.name).toBe("TaskIgnoredError");
        expect(reason.taskName).toBe("same");
        expect(reason.message).toBe('Task "same" was ignored due to conflictPolicy: "ignore"');
      }
    }
    expect(fn).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(queue.getSnapshot().tasks.filter((task) => task.name === "same")).toHaveLength(1);
    expect(firstPromise.status).toBe("pending");

    first.resolve("first");
    await flushMicrotasks();
  });

  test("既存の同名タスクが終端状態なら ignore でも新規登録される", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const firstPromise = queue.add(() => "first", { name: "same" });
    await flushMicrotasks();
    expect(firstPromise.status).toBe("fulfilled");
    expect(findTask(queue, "same")?.status).toBe("fulfilled");
    const secondFn = vi.fn(() => "second");

    // 実行
    const secondPromise = queue.add(secondFn, {
      name: "same",
      conflictPolicy: "ignore",
    });
    await flushMicrotasks();

    // 検証
    expect(secondFn).toHaveBeenCalledTimes(1);
    expect(secondPromise.status).toBe("fulfilled");
    if (secondPromise.status === "fulfilled") {
      expect(secondPromise.value).toBe("second");
    }
  });
});

describe("conflictPolicy: replace", () => {
  test("同名の queued/running タスクを中断し、新しいタスクはスロット解放後に実行する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const running = createDeferred<string>();
    const runningPromise = queue.add(() => running.promise, { name: "same" });
    await flushMicrotasks();
    const queued = createDeferred<string>();
    const queuedFn = vi.fn(() => queued.promise);
    const queuedPromise = queue.add(queuedFn, {
      name: "same",
      conflictPolicy: "allow",
    });
    await flushMicrotasks();
    const replacement = createDeferred<string>();
    const replacementFn = vi.fn(() => replacement.promise);

    // 実行
    const replacementPromise = queue.add(replacementFn, {
      name: "same",
      conflictPolicy: "replace",
    });
    await flushMicrotasks();

    // 検証
    expect(runningPromise.status).toBe("rejected");
    if (runningPromise.status === "rejected") {
      expect(runningPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    expect(queuedPromise.status).toBe("rejected");
    if (queuedPromise.status === "rejected") {
      expect(queuedPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    expect(queuedFn).not.toHaveBeenCalled();
    expect(replacementFn).not.toHaveBeenCalled();
    expect(queue.getSnapshot().runningCount).toBe(1);
    const activeSameName = queue
      .getSnapshot()
      .tasks.filter(
        (task) => task.name === "same" && (task.status === "queued" || task.status === "running"),
      );
    expect(activeSameName).toHaveLength(1);
    expect(activeSameName[0]?.status).toBe("queued");

    running.resolve("late");
    await flushMicrotasks();
    expect(replacementFn).toHaveBeenCalledTimes(1);
    expect(runningPromise.status).toBe("rejected");

    replacement.resolve("replacement");
    await flushMicrotasks();
    expect(replacementPromise.status).toBe("fulfilled");
    if (replacementPromise.status === "fulfilled") {
      expect(replacementPromise.value).toBe("replacement");
    }
    expect(queue.getSnapshot().runningCount).toBe(0);
  });

  test("defaultConflictPolicy の replace が適用される", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
      defaultConflictPolicy: "replace",
    });
    const first = createDeferred<string>();
    const firstPromise = queue.add(() => first.promise, { name: "same" });
    await flushMicrotasks();
    const second = createDeferred<string>();
    const secondFn = vi.fn(() => second.promise);

    // 実行
    const secondPromise = queue.add(secondFn, { name: "same" });
    await flushMicrotasks();

    // 検証
    expect(firstPromise.status).toBe("rejected");
    if (firstPromise.status === "rejected") {
      expect(firstPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    expect(secondFn).not.toHaveBeenCalled();
    expect(secondPromise.status).toBe("pending");

    first.resolve("late");
    await flushMicrotasks();
    expect(secondFn).toHaveBeenCalledTimes(1);

    second.resolve("second");
    await flushMicrotasks();
    expect(secondPromise.status).toBe("fulfilled");
  });

  test("replace 中の abort イベントで同名タスクが追加されても古い同名タスクを残さない", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const original = createDeferred<string>();
    queue.add(() => original.promise, { name: "x" });
    await flushMicrotasks();
    const reentrant = createDeferred<string>();
    const replacement = createDeferred<string>();
    let reentrantPromise: TaskPromise<string> | undefined;
    let listenerAdded = false;
    queue.on("task:aborted", (task) => {
      if (task.name !== "x" || listenerAdded) {
        return;
      }
      listenerAdded = true;
      reentrantPromise = queue.add(() => reentrant.promise, {
        name: "x",
        conflictPolicy: "allow",
      });
    });
    const replacementFn = vi.fn(() => replacement.promise);

    // 実行
    const replacementPromise = queue.add(replacementFn, {
      name: "x",
      conflictPolicy: "replace",
    });
    await flushMicrotasks();

    // 検証
    expect(listenerAdded).toBe(true);
    expect(reentrantPromise?.status).toBe("rejected");
    if (reentrantPromise?.status === "rejected") {
      expect(reentrantPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    const activeSameName = queue
      .getSnapshot()
      .tasks.filter(
        (task) => task.name === "x" && (task.status === "queued" || task.status === "running"),
      );
    expect(activeSameName).toHaveLength(1);
    expect(activeSameName[0]?.status).toBe("queued");
    expect(replacementFn).not.toHaveBeenCalled();

    original.resolve("late");
    await flushMicrotasks();
    expect(replacementFn).toHaveBeenCalledTimes(1);

    replacement.resolve("replacement");
    reentrant.resolve("late");
    await flushMicrotasks();
    expect(replacementPromise.status).toBe("fulfilled");
    expect(reentrantPromise?.status).toBe("rejected");
  });

  test("replace は abort リスナーが追加する複数世代の同名タスクをすべて中断する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const original = createDeferred<string>();
    queue.add(() => original.promise, { name: "x" });
    await flushMicrotasks();
    const addedPromises: TaskPromise<string>[] = [];
    const addedDeferreds: Deferred<string>[] = [];
    let generations = 0;
    const off = queue.on("task:aborted", (task) => {
      if (task.name !== "x" || generations >= 3) {
        return;
      }
      generations += 1;
      const deferred = createDeferred<string>();
      addedDeferreds.push(deferred);
      addedPromises.push(
        queue.add(() => deferred.promise, {
          name: "x",
          conflictPolicy: "allow",
        }),
      );
    });
    const replacement = createDeferred<string>();
    const replacementFn = vi.fn(() => replacement.promise);

    // 実行
    const replacementPromise = queue.add(replacementFn, {
      name: "x",
      conflictPolicy: "replace",
    });
    await flushMicrotasks();

    // 検証
    expect(generations).toBe(3);
    expect(addedPromises).toHaveLength(3);
    for (const promise of addedPromises) {
      expect(promise.status).toBe("rejected");
      if (promise.status === "rejected") {
        expect(promise.reason).toBeInstanceOf(TaskAbortedError);
      }
    }
    const activeSameName = queue
      .getSnapshot()
      .tasks.filter(
        (task) => task.name === "x" && (task.status === "queued" || task.status === "running"),
      );
    expect(activeSameName).toHaveLength(1);
    expect(activeSameName[0]?.status).toBe("queued");
    expect(replacementFn).not.toHaveBeenCalled();

    original.resolve("late");
    await flushMicrotasks();
    expect(replacementFn).toHaveBeenCalledTimes(1);

    replacement.resolve("replacement");
    for (const deferred of addedDeferreds) {
      deferred.resolve("late");
    }
    await flushMicrotasks();
    expect(replacementPromise.status).toBe("fulfilled");
    off();
  });

  test("replace は abort リスナーが無制限に同名タスクを追加しても有限回で戻る", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const original = createDeferred<string>();
    queue.add(() => original.promise, { name: "x" });
    await flushMicrotasks();
    const safetyCap = 2000;
    let addedCount = 0;
    const off = queue.on("task:aborted", (task) => {
      if (task.name !== "x" || addedCount >= safetyCap) {
        return;
      }
      addedCount += 1;
      queue.add(() => "added", {
        name: "x",
        conflictPolicy: "allow",
      });
    });
    const replacement = createDeferred<string>();

    // 実行
    let addError: unknown;
    let replacementPromise: TaskPromise<string> | undefined;
    try {
      replacementPromise = queue.add(() => replacement.promise, {
        name: "x",
        conflictPolicy: "replace",
      });
    } catch (error) {
      addError = error;
    }

    // 検証
    expect(addError).toBeUndefined();
    expect(replacementPromise).toBeDefined();
    expect(addedCount).toBeGreaterThan(0);
    expect(addedCount).toBeLessThan(1000);
    const snapshot = queue.getSnapshot();
    expect(snapshot.tasks.length).toBeGreaterThan(0);
    expect(snapshot.concurrency).toBe(1);

    off();
    queue.clearQueue("cleanup");
    original.resolve("late");
    await flushMicrotasks();
    queue.abortAll();
    await flushMicrotasks();
    expect(queue.getSnapshot().runningCount).toBe(0);
  });

  test("replace 中の context.signal abort リスナーが追加した同名タスクも中断する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const original = createDeferred<string>();
    let context!: TaskContext;
    queue.add(
      (taskContext) => {
        context = taskContext;
        return original.promise;
      },
      { name: "x" },
    );
    await flushMicrotasks();
    const added = createDeferred<string>();
    let addedPromise: TaskPromise<string> | undefined;
    context.signal.addEventListener(
      "abort",
      () => {
        addedPromise = queue.add(() => added.promise, {
          name: "x",
          conflictPolicy: "allow",
        });
      },
      { once: true },
    );
    const replacement = createDeferred<string>();
    const replacementFn = vi.fn(() => replacement.promise);

    // 実行
    const replacementPromise = queue.add(replacementFn, {
      name: "x",
      conflictPolicy: "replace",
    });
    await flushMicrotasks();

    // 検証
    expect(addedPromise).toBeDefined();
    expect(addedPromise?.status).toBe("rejected");
    if (addedPromise?.status === "rejected") {
      expect(addedPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    const activeSameName = queue
      .getSnapshot()
      .tasks.filter(
        (task) => task.name === "x" && (task.status === "queued" || task.status === "running"),
      );
    expect(activeSameName).toHaveLength(1);
    expect(activeSameName[0]?.status).toBe("queued");
    expect(replacementFn).not.toHaveBeenCalled();

    original.resolve("late");
    await flushMicrotasks();
    expect(replacementFn).toHaveBeenCalledTimes(1);

    replacement.resolve("replacement");
    added.resolve("late");
    await flushMicrotasks();
    expect(replacementPromise.status).toBe("fulfilled");
  });

  test("完了リスナーで free したスロットからの replace は queued の同名タスクを実行しない", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 2,
    });
    const a = createDeferred<string>();
    const b = createDeferred<string>();
    const c = createDeferred<string>();
    const d = createDeferred<string>();
    const replacement = createDeferred<string>();
    const aPromise = queue.add(() => a.promise, { name: "other" });
    const bFn = vi.fn(() => b.promise);
    const bPromise = queue.add(bFn, { name: "x" });
    const cFn = vi.fn(() => c.promise);
    const dFn = vi.fn(() => d.promise);
    const cPromise = queue.add(cFn, { name: "x" });
    const dPromise = queue.add(dFn, { name: "x" });
    await flushMicrotasks();
    const queuedXIds = queue
      .getSnapshot()
      .tasks.filter((task) => task.name === "x" && task.status === "queued")
      .map((task) => task.id);
    expect(queuedXIds).toHaveLength(2);
    const startedIds: string[] = [];
    queue.on("task:start", (task) => {
      startedIds.push(task.id);
    });
    const replacementFn = vi.fn(() => replacement.promise);
    let replacementPromise: TaskPromise<string> | undefined;
    let listenerCalls = 0;
    const off = queue.on("task:fulfilled", (task) => {
      if (task.name === "other" && listenerCalls === 0) {
        listenerCalls += 1;
        replacementPromise = queue.add(replacementFn, {
          name: "x",
          conflictPolicy: "replace",
        });
      }
    });

    // 実行
    a.resolve("A");
    await flushMicrotasks();

    // 検証
    expect(listenerCalls).toBe(1);
    expect(cFn).not.toHaveBeenCalled();
    expect(dFn).not.toHaveBeenCalled();
    for (const id of queuedXIds) {
      expect(startedIds).not.toContain(id);
    }
    expect(cPromise.status).toBe("rejected");
    if (cPromise.status === "rejected") {
      expect(cPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    expect(dPromise.status).toBe("rejected");
    if (dPromise.status === "rejected") {
      expect(dPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    expect(bPromise.status).toBe("rejected");
    if (bPromise.status === "rejected") {
      expect(bPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    const activeX = queue
      .getSnapshot()
      .tasks.filter(
        (task) => task.name === "x" && (task.status === "queued" || task.status === "running"),
      );
    expect(activeX).toHaveLength(1);
    expect(["queued", "running"]).toContain(activeX[0]?.status);

    b.resolve("late");
    await flushMicrotasks();
    expect(replacementFn).toHaveBeenCalledTimes(1);
    expect(replacementPromise?.status).toBe("pending");

    replacement.resolve("replacement");
    c.resolve("late");
    d.resolve("late");
    await flushMicrotasks();
    expect(replacementPromise?.status).toBe("fulfilled");
    expect(cPromise.status).toBe("rejected");
    expect(dPromise.status).toBe("rejected");
    expect(aPromise.status).toBe("fulfilled");
    off();
  });
});

describe("conflictPolicy と事前中断の順序", () => {
  test("事前中断された add は replace でも既存の同名タスクを中断せず登録もしない", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const running = createDeferred<string>();
    const runningPromise = queue.add(() => running.promise, { name: "same" });
    await flushMicrotasks();
    const events: string[] = [];
    queue.on("task:queued", () => events.push("queued"));
    queue.on("task:start", () => events.push("start"));
    queue.on("task:aborted", () => events.push("aborted"));
    queue.on("task:settled", () => events.push("settled"));
    const controller = new AbortController();
    const reason = new Error("pre-aborted replace");
    controller.abort(reason);
    const fn = vi.fn(() => "should not run");

    // 実行
    const promise = queue.add(fn, {
      name: "same",
      signal: controller.signal,
      conflictPolicy: "replace",
    });
    await flushMicrotasks();

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBe(reason);
    }
    expect(fn).not.toHaveBeenCalled();
    expect(runningPromise.status).toBe("pending");
    expect(findTask(queue, "same")?.status).toBe("running");
    expect(queue.getSnapshot().tasks.filter((task) => task.name === "same")).toHaveLength(1);
    expect(events).toEqual([]);

    running.resolve("first");
    await flushMicrotasks();
  });

  test("事前中断された add は ignore でも signal.reason で拒否する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const running = createDeferred<string>();
    const runningPromise = queue.add(() => running.promise, { name: "same" });
    await flushMicrotasks();
    const controller = new AbortController();
    const reason = new Error("pre-aborted ignore");
    controller.abort(reason);
    const fn = vi.fn(() => "should not run");

    // 実行
    const promise = queue.add(fn, {
      name: "same",
      signal: controller.signal,
      conflictPolicy: "ignore",
    });

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBe(reason);
      expect(promise.reason).not.toBeInstanceOf(TaskIgnoredError);
    }
    expect(fn).not.toHaveBeenCalled();
    expect(runningPromise.status).toBe("pending");
    expect(queue.getSnapshot().tasks.filter((task) => task.name === "same")).toHaveLength(1);

    running.resolve("first");
    await flushMicrotasks();
  });

  test("事前中断でも不正な timeoutMs は同期的に RangeError を投げる", () => {
    // 準備
    const queue = new NinjaQueue();
    const controller = new AbortController();
    controller.abort("pre-aborted");
    const fn = vi.fn(() => "should not run");

    // 実行
    let thrown: unknown;
    try {
      queue.add(fn, {
        signal: controller.signal,
        timeoutMs: -1,
      });
    } catch (error) {
      thrown = error;
    }

    // 検証
    expect(thrown).toBeInstanceOf(RangeError);
    expect(fn).not.toHaveBeenCalled();
    expect(queue.getSnapshot().tasks).toHaveLength(0);

    const validPromise = queue.add(fn, {
      name: "valid",
      signal: controller.signal,
      timeoutMs: 100,
    });
    expect(validPromise.status).toBe("rejected");
    if (validPromise.status === "rejected") {
      expect(validPromise.reason).toBe("pre-aborted");
    }
    expect(fn).not.toHaveBeenCalled();
  });

  test("事前中断でも不正な conflictPolicy は同期的に RangeError を投げる", () => {
    // 準備
    const queue = new NinjaQueue();
    const controller = new AbortController();
    controller.abort("pre-aborted");
    const fn = vi.fn(() => "should not run");

    // 実行
    let thrown: unknown;
    try {
      queue.add(fn, {
        name: "invalid",
        signal: controller.signal,
        // @ts-expect-error 実行時のバリデーションを検証するため、意図的に不正な値を渡します。
        conflictPolicy: "invalid",
      });
    } catch (error) {
      thrown = error;
    }

    // 検証
    expect(thrown).toBeInstanceOf(RangeError);
    expect(fn).not.toHaveBeenCalled();
    expect(queue.getSnapshot().tasks).toHaveLength(0);
  });
});

describe("TaskPromise.cancel", () => {
  test("queued タスクの cancel は関数を実行せず指定した reason で拒否する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const blocker = createDeferred<string>();
    queue.add(() => blocker.promise, { name: "blocker" });
    await flushMicrotasks();
    const queued = createDeferred<string>();
    const fn = vi.fn(() => queued.promise);
    const promise = queue.add(fn, { name: "queued" });
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);
    const reason = new Error("cancel queued");

    // 実行
    promise.cancel(reason);
    await flushMicrotasks();

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBe(reason);
    }
    expect(fn).not.toHaveBeenCalled();
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "queued",
        status: "aborted",
      }),
      reason,
    );
    expect(findTask(queue, "queued")?.status).toBe("aborted");
    expect(queue.getSnapshot().runningCount).toBe(1);

    blocker.resolve("done");
    await flushMicrotasks();
    expect(fn).not.toHaveBeenCalled();
    expect(queue.getSnapshot().runningCount).toBe(0);
  });

  test("running タスクの cancel は即座に既定の TaskAbortedError で拒否する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const deferred = createDeferred<string>();
    let context!: TaskContext;
    const promise = queue.add(
      (taskContext) => {
        context = taskContext;
        return deferred.promise;
      },
      { name: "running" },
    );
    await flushMicrotasks();

    // 実行
    promise.cancel();
    await flushMicrotasks();

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBeInstanceOf(TaskAbortedError);
      expect(context.signal.reason).toBe(promise.reason);
    }
    expect(context.signal.aborted).toBe(true);
    expect(findTask(queue, "running")?.status).toBe("aborted");
    expect(queue.getSnapshot().runningCount).toBe(1);

    deferred.resolve("late");
    await flushMicrotasks();
    expect(promise.status).toBe("rejected");
    expect(queue.getSnapshot().runningCount).toBe(0);
  });

  test("完了済み・拒否済みタスクの cancel は状態を変えない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const fulfilledPromise = queue.add(() => "value", { name: "fulfilled" });
    const failure = new Error("failure");
    const rejectedPromise = queue.add(
      () => {
        throw failure;
      },
      { name: "rejected" },
    );
    await flushMicrotasks();
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);

    // 実行
    fulfilledPromise.cancel("too late");
    rejectedPromise.cancel("too late");
    await flushMicrotasks();

    // 検証
    expect(fulfilledPromise.status).toBe("fulfilled");
    if (fulfilledPromise.status === "fulfilled") {
      expect(fulfilledPromise.value).toBe("value");
    }
    expect(rejectedPromise.status).toBe("rejected");
    if (rejectedPromise.status === "rejected") {
      expect(rejectedPromise.reason).toBe(failure);
    }
    expect(aborted).not.toHaveBeenCalled();
  });

  test("ignore されたタスクと事前中断されたタスクの cancel は安全な no-op である", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const running = createDeferred<string>();
    const runningPromise = queue.add(() => running.promise, { name: "same" });
    await flushMicrotasks();
    const ignoredPromise = queue.add(
      vi.fn(() => "ignored"),
      {
        name: "same",
        conflictPolicy: "ignore",
      },
    );
    const controller = new AbortController();
    const preAbortedReason = new Error("pre-aborted");
    controller.abort(preAbortedReason);
    const preAbortedPromise = queue.add(
      vi.fn(() => "pre-aborted"),
      {
        name: "pre-aborted",
        signal: controller.signal,
      },
    );
    const ignoredReason = ignoredPromise.status === "rejected" ? ignoredPromise.reason : undefined;

    // 実行
    expect(() => ignoredPromise.cancel("override")).not.toThrow();
    expect(() => preAbortedPromise.cancel("override")).not.toThrow();

    // 検証
    expect(ignoredPromise.status).toBe("rejected");
    if (ignoredPromise.status === "rejected") {
      expect(ignoredPromise.reason).toBe(ignoredReason);
      expect(ignoredPromise.reason).toBeInstanceOf(TaskIgnoredError);
    }
    expect(preAbortedPromise.status).toBe("rejected");
    if (preAbortedPromise.status === "rejected") {
      expect(preAbortedPromise.reason).toBe(preAbortedReason);
    }
    expect(runningPromise.status).toBe("pending");

    running.resolve("first");
    await flushMicrotasks();
  });
});

describe("イベントの payload", () => {
  test("fulfilled は値、rejected はエラー、aborted は reason を渡す", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const fulfilled = vi.fn();
    const rejected = vi.fn();
    const aborted = vi.fn();
    const settledPayloads: TaskSnapshot[] = [];
    const startedIds = new Map<string, string>();
    queue.on("task:fulfilled", fulfilled);
    queue.on("task:rejected", rejected);
    queue.on("task:aborted", aborted);
    queue.on("task:start", (task) => {
      if (task.name !== undefined) {
        startedIds.set(task.name, task.id);
      }
    });
    queue.on("task:settled", (task) => {
      settledPayloads.push(task);
    });
    const successDeferred = createDeferred<string>();
    queue.add(() => successDeferred.promise, { name: "success" });
    const failure = new Error("failure");
    const failureDeferred = createDeferred<string>();
    queue.add(() => failureDeferred.promise, { name: "failure" });
    const abortDeferred = createDeferred<string>();
    queue.add(() => abortDeferred.promise, { name: "abort" });
    await flushMicrotasks();
    const abortReason = { code: "abort" };

    // 実行
    successDeferred.resolve("success value");
    await flushMicrotasks();
    failureDeferred.reject(failure);
    await flushMicrotasks();
    queue.abort("abort", abortReason);
    await flushMicrotasks();

    // 検証
    expect(fulfilled).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "success",
        status: "fulfilled",
      }),
      "success value",
    );
    expect(rejected).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "failure",
        status: "rejected",
      }),
      failure,
    );
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "abort",
        status: "aborted",
      }),
      abortReason,
    );
    expect(settledPayloads.map((task) => task.name)).toEqual(["success", "failure", "abort"]);
    expect(settledPayloads.map((task) => task.status)).toEqual([
      "fulfilled",
      "rejected",
      "aborted",
    ]);
    expect(new Set(settledPayloads.map((task) => task.id)).size).toBe(3);
    for (const task of settledPayloads) {
      expect(task.id).toBe(startedIds.get(task.name ?? ""));
      expect(task.finishedAt).toEqual(expect.any(Number));
    }
  });
});

describe("abort の matcher 境界", () => {
  test("述語関数には TaskSnapshot が渡される", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const low = createDeferred<string>();
    const high = createDeferred<string>();
    queue.add(() => low.promise, {
      name: "low",
      priority: 1,
    });
    queue.add(() => high.promise, {
      name: "high",
      priority: 9,
    });
    await flushMicrotasks();
    const seen: TaskSnapshot[] = [];

    // 実行
    const count = queue.abort((task) => {
      seen.push(task);
      return task.priority === 9;
    });

    // 検証
    expect(count).toBe(1);
    expect(seen).toHaveLength(2);
    expect(seen.map((task) => task.name)).toEqual(expect.arrayContaining(["high", "low"]));
    for (const task of seen) {
      expect(typeof task.id).toBe("string");
      expect(typeof task.createdAt).toBe("number");
      expect(typeof task.priority).toBe("number");
      expect(task.status).toBe("running");
      expect(task.startedAt).toEqual(expect.any(Number));
    }
    expect(findTask(queue, "high")?.status).toBe("aborted");

    low.resolve("value");
    await flushMicrotasks();
  });

  test("正規表現は name だけを対象にし、name のないタスクには一致しない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const unnamed = createDeferred<string>();
    const matching = createDeferred<string>();
    const notMatching = createDeferred<string>();
    const unnamedPromise = queue.add(() => unnamed.promise);
    const matchingPromise = queue.add(() => matching.promise, { name: "abc" });
    const notMatchingPromise = queue.add(() => notMatching.promise, { name: "xyz" });
    await flushMicrotasks();

    // 実行
    const count = queue.abort(/b/);

    // 検証
    expect(count).toBe(1);
    expect(unnamedPromise.status).toBe("pending");
    expect(matchingPromise.status).toBe("rejected");
    expect(notMatchingPromise.status).toBe("pending");

    unnamed.resolve("value");
    notMatching.resolve("value");
  });

  test("文字列 matcher は部分一致しない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const exact = createDeferred<string>();
    const longer = createDeferred<string>();
    const exactPromise = queue.add(() => exact.promise, { name: "foo" });
    const longerPromise = queue.add(() => longer.promise, { name: "foobar" });
    await flushMicrotasks();

    // 実行
    const count = queue.abort("foo");

    // 検証
    expect(count).toBe(1);
    expect(exactPromise.status).toBe("rejected");
    expect(longerPromise.status).toBe("pending");
    expect(findTask(queue, "foobar")?.status).toBe("running");

    longer.resolve("value");
  });

  test("一致するタスクがない abort は 0 を返し、二度目も 0 を返す", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const deferred = createDeferred<string>();
    queue.add(() => deferred.promise, { name: "foo" });
    await flushMicrotasks();

    // 実行
    const missingCount = queue.abort("bar");
    const firstCount = queue.abort("foo");
    const secondCount = queue.abort("foo");

    // 検証
    expect(missingCount).toBe(0);
    expect(firstCount).toBe(1);
    expect(secondCount).toBe(0);
  });
});

describe("エラークラス", () => {
  test("スタンドアロンで生成でき、名前とメッセージを保持する", () => {
    // 準備
    const baseMessage = "base error";
    const abortMessage = "custom abort";
    const timeoutMs = 150;
    const taskName = "job";

    // 実行
    const base = new NinjaQueueError(baseMessage);
    const aborted = new TaskAbortedError(abortMessage);
    const defaultAborted = new TaskAbortedError();
    const timeout = new TaskTimeoutError(timeoutMs);
    const ignored = new TaskIgnoredError(taskName);

    // 検証
    expect(base.name).toBe("NinjaQueueError");
    expect(base.message).toBe(baseMessage);
    expect(aborted.name).toBe("TaskAbortedError");
    expect(aborted.message).toBe(abortMessage);
    expect(defaultAborted.message).toBe("Task was aborted");
    expect(timeout.name).toBe("TaskTimeoutError");
    expect(timeout.message).toBe("Task timed out after 150ms");
    expect(timeout.timeoutMs).toBe(150);
    expect(ignored.name).toBe("TaskIgnoredError");
    expect(ignored.taskName).toBe("job");
    expect(ignored.message).toBe('Task "job" was ignored due to conflictPolicy: "ignore"');
  });

  test("各エラーは NinjaQueueError と Error を継承する", () => {
    // 準備
    const errors = [
      new NinjaQueueError("base"),
      new TaskAbortedError(),
      new TaskTimeoutError(10),
      new TaskIgnoredError("job"),
    ];

    // 実行
    const results = errors.map((error) => ({
      error,
      isError: error instanceof Error,
      isNinjaQueueError: error instanceof NinjaQueueError,
    }));

    // 検証
    for (const result of results) {
      expect(result.isNinjaQueueError).toBe(true);
      expect(result.isError).toBe(true);
      expect(typeof result.error.stack).toBe("string");
    }
  });
});

describe("idle イベント", () => {
  test("running タスクを中断しても、関数が決着するまで idle は発火しない", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const deferred = createDeferred<string>();
    const idle = vi.fn();
    queue.on("idle", idle);
    queue.add(() => deferred.promise, { name: "running" });
    await flushMicrotasks();

    // 実行
    queue.abort("running");
    await flushMicrotasks();

    // 検証
    expect(findTask(queue, "running")?.status).toBe("aborted");
    expect(queue.getSnapshot().isIdle).toBe(false);
    expect(idle).not.toHaveBeenCalled();

    deferred.resolve("late");
    await flushMicrotasks();
    expect(queue.getSnapshot().isIdle).toBe(true);
    expect(idle).toHaveBeenCalledTimes(1);
  });

  test("queued タスクを中断してドレインすると idle が発火する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const running = createDeferred<string>();
    const queued = createDeferred<string>();
    const idle = vi.fn();
    queue.on("idle", idle);
    queue.add(() => running.promise, { name: "running" });
    await flushMicrotasks();
    queue.add(() => queued.promise, { name: "queued" });
    await flushMicrotasks();

    // 実行
    queue.abort("queued");
    await flushMicrotasks();

    // 検証
    expect(queue.getSnapshot().isIdle).toBe(false);
    expect(idle).not.toHaveBeenCalled();

    running.resolve("done");
    await flushMicrotasks();
    expect(queue.getSnapshot().isIdle).toBe(true);
    expect(idle).toHaveBeenCalledTimes(1);
  });
});
