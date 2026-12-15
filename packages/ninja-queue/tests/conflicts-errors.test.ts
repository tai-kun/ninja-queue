import { I18nErrorBase } from "i18n-error-base";
import { setGlobalConfig } from "valibot";
import { vi, test, describe, beforeEach } from "vite-plus/test";

import {
  NinjaQueue,
  NinjaQueueError,
  setErrorMessage,
  QueueClosedError,
  TaskAbortedError,
  TaskIgnoredError,
  TaskTimeoutError,
} from "../src/index.js";
import type { TaskContext, TaskPromise } from "../src/index.js";
import { findTask, createDeferred, flushMicrotasks } from "./helpers.js";
import type { Deferred } from "./helpers.js";

beforeEach(() => {
  setGlobalConfig({ lang: "en" });
});

describe("conflictPolicy: allow", () => {
  test("既定値は allow で同名タスクを中断せず並行実行する", async ({ expect }) => {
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

  test("defaultConflictPolicy の ignore がタスク単位の指定なしで適用される", async ({ expect }) => {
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

  test("defaultConflictPolicy が ignore でもタスク単位の allow 指定が優先される", async ({
    expect,
  }) => {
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

  test("name が undefined なら conflictPolicy は常に allow として扱われる", async ({ expect }) => {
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
  test("既存の同名アクティブタスクがある場合は TaskIgnoredError で拒否し、登録しない", async ({
    expect,
  }) => {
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
    expect(events).toStrictEqual([]);
    expect(queue.getSnapshot().tasks.filter((task) => task.name === "same")).toHaveLength(1);
    expect(firstPromise.status).toBe("pending");

    first.resolve("first");
    await flushMicrotasks();
  });

  test("既存の同名タスクが終端状態なら ignore でも新規登録される", async ({ expect }) => {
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

  test("実行中タスクの context.signal abort リスナー内では公開状態が aborted で同名タスクを ignore で追加できる", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const first = createDeferred<string>();
    let context!: TaskContext;
    const firstPromise = queue.add(
      (taskContext) => {
        context = taskContext;
        return first.promise;
      },
      { name: "same" },
    );
    await flushMicrotasks();

    const second = createDeferred<string>();
    const secondFn = vi.fn(() => second.promise);
    let snapshotStatusInListener: string | undefined;
    let promiseStatusInListener: string | undefined;
    let secondPromise: TaskPromise<string> | undefined;

    context.signal.addEventListener(
      "abort",
      () => {
        snapshotStatusInListener = findTask(queue, "same")?.status;
        promiseStatusInListener = firstPromise.status;
        secondPromise = queue.add(secondFn, {
          name: "same",
          conflictPolicy: "ignore",
        });
      },
      { once: true },
    );

    // 実行
    queue.abort("same", "abort-running");

    // 検証
    expect(snapshotStatusInListener).toBe("aborted");
    expect(promiseStatusInListener).toBe("rejected");
    expect(secondPromise).toBeDefined();
    expect(secondPromise?.status).toBe("pending");
    expect(secondFn).not.toHaveBeenCalled();

    first.resolve("late");
    await flushMicrotasks();
    expect(secondFn).toHaveBeenCalledTimes(1);

    second.resolve("second");
    await expect(secondPromise).resolves.toBe("second");
  });
});

describe("conflictPolicy: replace", () => {
  test("同名の queued/running タスクを中断し、新しいタスクはスロット解放後に実行する", async ({
    expect,
  }) => {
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

  test("defaultConflictPolicy の replace が適用される", async ({ expect }) => {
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

  test("replace 中の abort イベントで同名タスクが追加されても古い同名タスクを残さない", async ({
    expect,
  }) => {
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

  test("replace は abort リスナーが追加する複数世代の同名タスクをすべて中断する", async ({
    expect,
  }) => {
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

  test("replace は abort リスナーが無制限に同名タスクを追加しても有限回で戻る", async ({
    expect,
  }) => {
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

  test("replace 中の context.signal abort リスナーが追加した同名タスクも中断する", async ({
    expect,
  }) => {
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

  test("完了リスナーで free したスロットからの replace は queued の同名タスクを実行しない", async ({
    expect,
  }) => {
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

  test("replace 中の context.signal abort リスナーで新規タスクの外部 signal が中断された場合はキューへ登録せず即拒否する", async ({
    expect,
  }) => {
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
      { name: "same" },
    );
    await flushMicrotasks();

    const replacementController = new AbortController();
    const abortReason = new Error("aborted during context signal listener");
    context.signal.addEventListener(
      "abort",
      () => {
        replacementController.abort(abortReason);
      },
      { once: true },
    );
    const queuedListener = vi.fn();
    queue.on("task:queued", queuedListener);
    const replacementFn = vi.fn(() => "never");

    // 実行
    const replacementPromise = queue.add(replacementFn, {
      name: "same",
      signal: replacementController.signal,
      conflictPolicy: "replace",
    });
    await flushMicrotasks();

    // 検証
    expect(replacementPromise.status).toBe("rejected");
    if (replacementPromise.status === "rejected") {
      expect(replacementPromise.reason).toBe(abortReason);
    }
    expect(replacementFn).not.toHaveBeenCalled();
    expect(queuedListener).not.toHaveBeenCalled();
    expect(queue.getSnapshot().queuedCount).toBe(0);
    expect(
      queue
        .getSnapshot()
        .tasks.filter((task) => task.status === "queued" || task.status === "running"),
    ).toStrictEqual([]);

    original.resolve("late");
    await flushMicrotasks();
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("replace 中の task:aborted リスナーで新規タスクの外部 signal が中断された場合はキューへ登録せず即拒否する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const original = createDeferred<string>();
    queue.add(() => original.promise, { name: "same" });
    await flushMicrotasks();

    const replacementController = new AbortController();
    const abortReason = new Error("aborted during task:aborted listener");
    queue.on("task:aborted", (task) => {
      if (task.name === "same") {
        replacementController.abort(abortReason);
      }
    });
    const queuedListener = vi.fn();
    queue.on("task:queued", queuedListener);
    const replacementFn = vi.fn(() => "never");

    // 実行
    const replacementPromise = queue.add(replacementFn, {
      name: "same",
      signal: replacementController.signal,
      conflictPolicy: "replace",
    });
    await flushMicrotasks();

    // 検証
    expect(replacementPromise.status).toBe("rejected");
    if (replacementPromise.status === "rejected") {
      expect(replacementPromise.reason).toBe(abortReason);
    }
    expect(replacementFn).not.toHaveBeenCalled();
    expect(queuedListener).not.toHaveBeenCalled();
    expect(queue.getSnapshot().queuedCount).toBe(0);

    original.resolve("late");
    await flushMicrotasks();
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("replace 中の context.signal abort リスナーで queue.close() が呼ばれた場合は新規タスクを登録せず QueueClosedError で拒否する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const original = createDeferred<string>();
    let context!: TaskContext;
    const originalPromise = queue.add(
      (taskContext) => {
        context = taskContext;
        return original.promise;
      },
      { name: "same" },
    );
    await flushMicrotasks();

    context.signal.addEventListener(
      "abort",
      () => {
        queue.close();
      },
      { once: true },
    );
    const queuedListener = vi.fn();
    queue.on("task:queued", queuedListener);
    const replacementFn = vi.fn(() => "never");

    // 実行
    const replacementPromise = queue.add(replacementFn, {
      name: "same",
      conflictPolicy: "replace",
    });
    await flushMicrotasks();

    // 検証
    expect(originalPromise.status).toBe("rejected");
    expect(replacementPromise.status).toBe("rejected");
    if (replacementPromise.status === "rejected") {
      expect(replacementPromise.reason).toBeInstanceOf(QueueClosedError);
    }
    expect(replacementFn).not.toHaveBeenCalled();
    expect(queuedListener).not.toHaveBeenCalled();
    expect(queue.getSnapshot().isClosed).toBe(true);
    expect(queue.getSnapshot().queuedCount).toBe(0);
    expect(
      queue
        .getSnapshot()
        .tasks.filter((task) => task.status === "queued" || task.status === "running"),
    ).toStrictEqual([]);

    original.resolve("late");
    await flushMicrotasks();
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("replace 中の task:aborted リスナーで queue.close() が呼ばれた場合は新規タスクを登録せず QueueClosedError で拒否する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const original = createDeferred<string>();
    const originalPromise = queue.add(() => original.promise, { name: "same" });
    await flushMicrotasks();

    queue.on("task:aborted", (task) => {
      if (task.name === "same") {
        queue.close();
      }
    });
    const queuedListener = vi.fn();
    queue.on("task:queued", queuedListener);
    const replacementFn = vi.fn(() => "never");

    // 実行
    const replacementPromise = queue.add(replacementFn, {
      name: "same",
      conflictPolicy: "replace",
    });
    await flushMicrotasks();

    // 検証
    expect(originalPromise.status).toBe("rejected");
    expect(replacementPromise.status).toBe("rejected");
    if (replacementPromise.status === "rejected") {
      expect(replacementPromise.reason).toBeInstanceOf(QueueClosedError);
    }
    expect(replacementFn).not.toHaveBeenCalled();
    expect(queuedListener).not.toHaveBeenCalled();
    expect(queue.getSnapshot().isClosed).toBe(true);
    expect(queue.getSnapshot().queuedCount).toBe(0);

    original.resolve("late");
    await flushMicrotasks();
    expect(queue.getSnapshot().isIdle).toBe(true);
  });
});

describe("conflictPolicy と事前中断の順序", () => {
  test("事前中断された add は replace でも既存の同名タスクを中断せず登録もしない", async ({
    expect,
  }) => {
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
    expect(events).toStrictEqual([]);

    running.resolve("first");
    await flushMicrotasks();
  });

  test("事前中断された add は ignore でも signal.reason で拒否する", async ({ expect }) => {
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

  test("事前中断でも不正な timeoutMs は同期的に RangeError を投げる", ({ expect }) => {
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

  test("事前中断でも不正な conflictPolicy は同期的に RangeError を投げる", ({ expect }) => {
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

  test.for([Number.NaN, Infinity, -Infinity])(
    "事前中断でも不正な priority (%s) は同期的に RangeError を投げる",
    (priority, { expect }) => {
      // 準備
      const queue = new NinjaQueue();
      const controller = new AbortController();
      controller.abort("pre-aborted");
      const fn = vi.fn(() => "should not run");

      // 実行
      const act = (): void => {
        queue.add(fn, {
          signal: controller.signal,
          priority,
        });
      };

      // 検証
      expect(act).toThrow(RangeError);
      expect(fn).not.toHaveBeenCalled();
      expect(queue.getSnapshot().tasks).toHaveLength(0);
    },
  );
});

describe("エラークラス", () => {
  test("スタンドアロンで生成でき、名前とメッセージを保持する", ({ expect }) => {
    // 準備
    const timeoutMs = 150;
    const taskName = "job";

    // 実行
    const aborted = new TaskAbortedError();
    const timeout = new TaskTimeoutError({ timeoutMs });
    const ignored = new TaskIgnoredError({ taskName });
    const closed = new QueueClosedError();

    // 検証
    expect(NinjaQueueError.prototype.name).toBe("NinjaQueueError");
    expect(aborted.name).toBe("TaskAbortedError");
    expect(aborted.message).toBe("Task was aborted");
    expect(timeout.name).toBe("TaskTimeoutError");
    expect(timeout.message).toBe("Task timed out after 150ms");
    expect(timeout.timeoutMs).toBe(150);
    expect(timeout.meta).toStrictEqual({ timeoutMs });
    expect(ignored.name).toBe("TaskIgnoredError");
    expect(ignored.taskName).toBe("job");
    expect(ignored.message).toBe('Task "job" was ignored due to conflictPolicy: "ignore"');
    expect(ignored.meta).toStrictEqual({ taskName });
    expect(closed.name).toBe("QueueClosedError");
    expect(closed.message).toBe("Queue is closed");
  });

  test("各エラーは NinjaQueueError と Error を継承する", ({ expect }) => {
    // 準備
    const errors = [
      new TaskAbortedError(),
      new TaskTimeoutError({ timeoutMs: 10 }),
      new TaskIgnoredError({ taskName: "job" }),
      new QueueClosedError(),
    ];

    // 実行
    const results = errors.map((error) => ({
      error,
      isError: error instanceof Error,
      isNinjaQueueError: error instanceof NinjaQueueError,
    }));

    // 検証
    for (const result of results) {
      expect(result.error).toBeInstanceOf(I18nErrorBase);
      expect(result.isNinjaQueueError).toBe(true);
      expect(result.isError).toBe(true);
      expect(typeof result.error.stack).toBe("string");
    }
  });

  test("すべてのエラークラスは ErrorOptions の cause を保持する", ({ expect }) => {
    // 準備
    const cause = new Error("root cause");

    // 実行
    const aborted = new TaskAbortedError({ cause });
    const timeout = new TaskTimeoutError({
      cause,
      timeoutMs: 250,
    });
    const ignored = new TaskIgnoredError({
      cause,
      taskName: "sync:profile",
    });
    const closed = new QueueClosedError({ cause });

    // 検証
    expect(aborted.cause).toBe(cause);
    expect(aborted.message).toBe("Task was aborted");
    expect(timeout.cause).toBe(cause);
    expect(timeout.timeoutMs).toBe(250);
    expect(timeout.meta).toStrictEqual({ timeoutMs: 250 });
    expect(ignored.cause).toBe(cause);
    expect(ignored.taskName).toBe("sync:profile");
    expect(ignored.meta).toStrictEqual({ taskName: "sync:profile" });
    expect(closed.cause).toBe(cause);
    expect(closed.message).toBe("Queue is closed");
  });

  test("lang が ja の場合は日本語メッセージを返す", ({ expect }) => {
    // 準備
    setGlobalConfig({ lang: "ja" });

    // 実行
    const aborted = new TaskAbortedError();
    const timeout = new TaskTimeoutError({ timeoutMs: 150 });
    const ignored = new TaskIgnoredError({ taskName: "job" });
    const closed = new QueueClosedError();

    // 検証
    expect(aborted.message).toBe("タスクは中断されました");
    expect(timeout.message).toBe("タスクは 150ms 後にタイムアウトしました");
    expect(timeout.meta).toStrictEqual({ timeoutMs: 150 });
    expect(ignored.message).toBe('タスク "job" は conflictPolicy: "ignore" により無視されました');
    expect(ignored.meta).toStrictEqual({ taskName: "job" });
    expect(closed.message).toBe("キューは閉鎖されています");
  });

  test("setErrorMessage が公開エクスポートされている", ({ expect }) => {
    // 検証
    expect(typeof setErrorMessage).toBe("function");
  });
});
