import { vi, test, describe, afterEach } from "vite-plus/test";

import { NinjaQueue, TaskAbortedError, TaskTimeoutError } from "../src/index.js";
import type { TaskContext, TaskSnapshot } from "../src/index.js";
import { settle, findTask, createDeferred, flushMicrotasks } from "./helpers.js";
import type { Deferred } from "./helpers.js";

describe("外部 AbortSignal による中断", () => {
  test("登録時点で abort 済みの signal は関数を実行せずイベントも発火せず signal.reason で拒否する", ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const controller = new AbortController();
    const reason = new Error("already aborted");
    controller.abort(reason);
    const fn = vi.fn(() => "never");
    const events: string[] = [];
    queue.on("task:queued", () => events.push("queued"));
    queue.on("task:start", () => events.push("start"));
    queue.on("task:aborted", () => events.push("aborted"));
    queue.on("task:settled", () => events.push("settled"));

    // 実行
    const promise = queue.add(fn, {
      name: "pre-aborted",
      signal: controller.signal,
    });

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBe(reason);
    }
    expect(fn).not.toHaveBeenCalled();
    expect(events).toStrictEqual([]);
    expect(queue.getSnapshot().tasks).toStrictEqual([]);
    expect(queue.getSnapshot().runningCount).toBe(0);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("queued 中のタスクを外部 signal で中断すると関数は一度も実行されない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const blocker = createDeferred<string>();
    const first = queue.add(() => blocker.promise, { name: "blocker" });
    await flushMicrotasks();
    const controller = new AbortController();
    const fn = vi.fn(() => "never");
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);

    // 実行
    const promise = queue.add(fn, {
      name: "queued",
      signal: controller.signal,
    });
    const reason = new Error("stop queued");
    controller.abort(reason);
    await flushMicrotasks();

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBe(reason);
    }
    expect(fn).not.toHaveBeenCalled();
    expect(aborted).toHaveBeenCalledTimes(1);
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "queued",
        status: "aborted",
      }),
      reason,
    );
    expect(findTask(queue, "queued")?.status).toBe("aborted");
    expect(queue.getSnapshot().queuedCount).toBe(0);
    expect(queue.getSnapshot().runningCount).toBe(1);

    blocker.resolve("done");
    await flushMicrotasks();
    expect(fn).not.toHaveBeenCalled();
    expect(first.status).toBe("fulfilled");
    expect(queue.getSnapshot().runningCount).toBe(0);
  });

  test("add より先に登録した外部 signal の abort リスナー内で resume を呼んでもタスクは起動せず枠を占有しない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      autoStart: false,
      maxHistory: 10,
    });
    const controller = new AbortController();
    const reason = new Error("abort before resume");
    const startListener = vi.fn();
    queue.on("task:start", startListener);
    controller.signal.addEventListener("abort", () => {
      queue.resume();
    });
    const fn = vi.fn(() => "never");
    const promise = queue.add(fn, {
      name: "paused-task",
      signal: controller.signal,
    });

    // 実行
    controller.abort(reason);
    await flushMicrotasks();

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBe(reason);
    }
    expect(fn).not.toHaveBeenCalled();
    expect(startListener).not.toHaveBeenCalled();
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      isPaused: false,
      queuedCount: 0,
      runningCount: 0,
    });
    expect(findTask(queue, "paused-task")?.status).toBe("aborted");
  });

  test("add より先に登録した外部 signal の abort リスナー内で setConcurrency を呼んでもタスクは起動せず枠を占有しない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const blocker = createDeferred<string>();
    const blockerPromise = queue.add(() => blocker.promise, { name: "blocker" });
    await flushMicrotasks();

    const controller = new AbortController();
    const reason = new Error("abort before setConcurrency");
    const startedNames: (string | undefined)[] = [];
    queue.on("task:start", (task) => {
      startedNames.push(task.name);
    });
    controller.signal.addEventListener("abort", () => {
      queue.setConcurrency(2);
    });
    const fn = vi.fn(() => "never");
    const waitingPromise = queue.add(fn, {
      name: "waiting-task",
      signal: controller.signal,
    });

    // 実行
    controller.abort(reason);
    await flushMicrotasks();

    // 検証
    expect(waitingPromise.status).toBe("rejected");
    if (waitingPromise.status === "rejected") {
      expect(waitingPromise.reason).toBe(reason);
    }
    expect(fn).not.toHaveBeenCalled();
    expect(startedNames).toStrictEqual([]);
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: false,
      concurrency: 2,
      queuedCount: 0,
      runningCount: 1,
    });

    blocker.resolve("done");
    await expect(blockerPromise).resolves.toBe("done");
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      queuedCount: 0,
      runningCount: 0,
    });
  });

  test("running 中のタスクを外部 signal で中断すると即座に拒否し、遅延した決着は無視する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const deferred = createDeferred<string>();
    let context!: TaskContext;
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);
    const controller = new AbortController();
    const promise = queue.add(
      (taskContext) => {
        context = taskContext;
        return deferred.promise;
      },
      {
        name: "running",
        signal: controller.signal,
      },
    );
    await flushMicrotasks();

    // 実行
    const reason = new Error("stop running");
    controller.abort(reason);
    await flushMicrotasks();

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBe(reason);
    }
    expect(context.signal.aborted).toBe(true);
    expect(context.signal.reason).toBe(reason);
    expect(findTask(queue, "running")?.status).toBe("aborted");
    expect(queue.getSnapshot().runningCount).toBe(1);

    deferred.resolve("late value");
    await flushMicrotasks();
    expect(promise.status).toBe("rejected");
    expect(findTask(queue, "running")?.status).toBe("aborted");
    expect(queue.getSnapshot().runningCount).toBe(0);
    expect(aborted).toHaveBeenCalledTimes(1);
  });

  test("running 中のタスクが自然完了すると外部 signal から隔離されリスナーも解除される", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, "addEventListener");
    const removeSpy = vi.spyOn(controller.signal, "removeEventListener");
    const deferred = createDeferred<string>();
    let context!: TaskContext;
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);

    try {
      const promise = queue.add(
        (taskContext) => {
          context = taskContext;
          return deferred.promise;
        },
        {
          name: "natural",
          signal: controller.signal,
        },
      );
      await flushMicrotasks();
      const registeredListener = addSpy.mock.calls[0]?.[1];

      // 実行
      deferred.resolve("done");
      await flushMicrotasks();
      controller.abort("late abort");
      await flushMicrotasks();

      // 検証
      expect(promise.status).toBe("fulfilled");
      expect(registeredListener).toBeDefined();
      expect(removeSpy).toHaveBeenCalledWith("abort", registeredListener);
      expect(controller.signal.aborted).toBe(true);
      expect(context.signal.aborted).toBe(false);
      expect(findTask(queue, "natural")?.status).toBe("fulfilled");
      expect(aborted).not.toHaveBeenCalled();
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  test("中断後に下層関数が reject しても中断理由が維持される", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const deferred = createDeferred<string>();
    const promise = queue.add(() => deferred.promise, { name: "late-reject" });
    await flushMicrotasks();
    const reason = new Error("abort wins");

    // 実行
    queue.abort("late-reject", reason);
    deferred.reject(new Error("late failure"));
    await flushMicrotasks();

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBe(reason);
    }
    expect(findTask(queue, "late-reject")?.status).toBe("aborted");
    expect(queue.getSnapshot().runningCount).toBe(0);
  });
});

describe("TaskPromise.cancel", () => {
  test("queued タスクの cancel は関数を実行せず指定した reason で拒否する", async ({ expect }) => {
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
    expect(queue.getSnapshot().queuedCount).toBe(0);
    expect(queue.getSnapshot().runningCount).toBe(1);

    blocker.resolve("done");
    await flushMicrotasks();
    expect(fn).not.toHaveBeenCalled();
    expect(queue.getSnapshot().runningCount).toBe(0);
  });

  test("running タスクの cancel は即座に既定の TaskAbortedError で拒否し、枠は関数の settle まで保持する", async ({
    expect,
  }) => {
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
    expect(queue.getSnapshot().isIdle).toBe(false);

    deferred.resolve("late");
    await flushMicrotasks();
    expect(promise.status).toBe("rejected");
    expect(queue.getSnapshot().runningCount).toBe(0);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("完了済み・拒否済みタスクの cancel は状態とスナップショットを変えない", async ({
    expect,
  }) => {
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
    const before = queue.getSnapshot();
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
    expect(queue.getSnapshot()).toBe(before);
  });

  test("ignore されたタスクと事前中断されたタスクの cancel は安全な no-op である", async ({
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
    const cancelIgnored = (): void => {
      ignoredPromise.cancel("override");
    };
    const cancelPreAborted = (): void => {
      preAbortedPromise.cancel("override");
    };

    // 検証
    expect(cancelIgnored).not.toThrow();
    expect(cancelPreAborted).not.toThrow();
    expect(ignoredPromise.status).toBe("rejected");
    if (ignoredPromise.status === "rejected") {
      expect(ignoredPromise.reason).toBe(ignoredReason);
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

describe("タイムアウト", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("queued タスクのタイムアウトは実行開始から計測される", async ({ expect }) => {
    // 準備
    vi.useFakeTimers();
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const blocker = createDeferred<string>();
    queue.add(() => blocker.promise, { name: "blocker" });
    await vi.advanceTimersByTimeAsync(0);
    const deferred = createDeferred<string>();
    let contextRef!: TaskContext;
    const fn = vi.fn((context: TaskContext) => {
      contextRef = context;
      return deferred.promise;
    });
    const promise = queue.add(fn, {
      name: "queued-timeout",
      timeoutMs: 100,
    });
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);

    // 実行
    await vi.advanceTimersByTimeAsync(500);

    // 検証
    expect(fn).not.toHaveBeenCalled();
    expect(promise.status).toBe("pending");
    expect(aborted).not.toHaveBeenCalled();

    blocker.resolve("done");
    await vi.advanceTimersByTimeAsync(0);
    expect(fn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(99);
    expect(promise.status).toBe("pending");

    await vi.advanceTimersByTimeAsync(1);
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBeInstanceOf(TaskTimeoutError);
      if (promise.reason instanceof TaskTimeoutError) {
        expect(promise.reason.timeoutMs).toBe(100);
      }
    }
    expect(contextRef.signal.aborted).toBe(true);
    expect(contextRef.signal.reason).toBeInstanceOf(TaskTimeoutError);
    expect(aborted).toHaveBeenCalledTimes(1);
  });

  test("タイムアウトは TaskTimeoutError で拒否され timeoutMs を保持する", async ({ expect }) => {
    // 準備
    vi.useFakeTimers();
    const queue = new NinjaQueue({ maxHistory: 10 });
    const deferred = createDeferred<string>();
    let context!: TaskContext;
    const promise = queue.add(
      (taskContext) => {
        context = taskContext;
        return deferred.promise;
      },
      {
        name: "timeout",
        timeoutMs: 250,
      },
    );
    await vi.advanceTimersByTimeAsync(0);

    // 実行
    await vi.advanceTimersByTimeAsync(250);

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBeInstanceOf(TaskTimeoutError);
      const reason = promise.reason;
      if (reason instanceof TaskTimeoutError) {
        expect(reason.name).toBe("TaskTimeoutError");
        expect(reason.timeoutMs).toBe(250);
        expect(reason.message).toBe("Task timed out after 250ms");
      }
      expect(context.signal.reason).toBe(reason);
    }
    expect(context.signal.aborted).toBe(true);
    expect(findTask(queue, "timeout")?.status).toBe("aborted");
  });

  test("defaultTimeoutMs をタスクごとの timeoutMs が上書きする", async ({ expect }) => {
    // 準備
    vi.useFakeTimers();
    const queue = new NinjaQueue({ defaultTimeoutMs: 100 });
    const defaultDeferred = createDeferred<string>();
    const overrideDeferred = createDeferred<string>();
    const defaultPromise = queue.add(() => defaultDeferred.promise, { name: "default" });
    const overridePromise = queue.add(() => overrideDeferred.promise, {
      name: "override",
      timeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(0);

    // 実行
    await vi.advanceTimersByTimeAsync(100);

    // 検証
    expect(defaultPromise.status).toBe("rejected");
    expect(overridePromise.status).toBe("pending");
    if (defaultPromise.status === "rejected") {
      expect(defaultPromise.reason).toBeInstanceOf(TaskTimeoutError);
      if (defaultPromise.reason instanceof TaskTimeoutError) {
        expect(defaultPromise.reason.timeoutMs).toBe(100);
      }
    }

    await vi.advanceTimersByTimeAsync(400);
    expect(overridePromise.status).toBe("rejected");
    if (overridePromise.status === "rejected") {
      expect(overridePromise.reason).toBeInstanceOf(TaskTimeoutError);
      if (overridePromise.reason instanceof TaskTimeoutError) {
        expect(overridePromise.reason.timeoutMs).toBe(500);
      }
    }
  });

  test("タイムアウト前に完了したタスクのタイマーは解除される", async ({ expect }) => {
    // 準備
    vi.useFakeTimers();
    const queue = new NinjaQueue();
    const deferred = createDeferred<string>();
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);
    const promise = queue.add(() => deferred.promise, {
      name: "fast",
      timeoutMs: 100,
    });
    await vi.advanceTimersByTimeAsync(0);

    // 実行
    await vi.advanceTimersByTimeAsync(50);
    deferred.resolve("fast value");
    await vi.advanceTimersByTimeAsync(0);

    // 検証
    expect(promise.status).toBe("fulfilled");
    if (promise.status === "fulfilled") {
      expect(promise.value).toBe("fast value");
    }

    await vi.advanceTimersByTimeAsync(1000);
    expect(promise.status).toBe("fulfilled");
    expect(aborted).not.toHaveBeenCalled();
  });

  test("2**31 を超える timeoutMs でもオーバーフローせず正しい時刻にタイムアウトする", async ({
    expect,
  }) => {
    // 準備
    vi.useFakeTimers();
    const queue = new NinjaQueue({ maxHistory: 10 });
    const hugeDeferred = createDeferred<string>();
    const boundaryDeferred = createDeferred<string>();
    const hugePromise = queue.add(() => hugeDeferred.promise, {
      name: "huge",
      timeoutMs: 2 ** 31,
    });
    const boundaryPromise = queue.add(() => boundaryDeferred.promise, {
      name: "boundary",
      timeoutMs: 2 ** 31 - 1,
    });
    await vi.advanceTimersByTimeAsync(0);

    // 実行
    await vi.advanceTimersByTimeAsync(2 ** 31 - 1);

    // 検証
    expect(boundaryPromise.status).toBe("rejected");
    if (boundaryPromise.status === "rejected") {
      expect(boundaryPromise.reason).toBeInstanceOf(TaskTimeoutError);
      if (boundaryPromise.reason instanceof TaskTimeoutError) {
        expect(boundaryPromise.reason.timeoutMs).toBe(2 ** 31 - 1);
      }
    }
    expect(hugePromise.status).toBe("pending");

    await vi.advanceTimersByTimeAsync(1);
    expect(hugePromise.status).toBe("rejected");
    if (hugePromise.status === "rejected") {
      expect(hugePromise.reason).toBeInstanceOf(TaskTimeoutError);
      if (hugePromise.reason instanceof TaskTimeoutError) {
        expect(hugePromise.reason.timeoutMs).toBe(2 ** 31);
      }
    }
  });

  test("timeoutMs: 2**32 でも 2 区間の再設定で正しい時刻にタイムアウトする", async ({ expect }) => {
    // 準備
    vi.useFakeTimers();
    const queue = new NinjaQueue({ maxHistory: 10 });
    const deferred = createDeferred<string>();
    const promise = queue.add(() => deferred.promise, {
      name: "huge-32",
      timeoutMs: 2 ** 32,
    });
    await vi.advanceTimersByTimeAsync(0);

    // 実行
    await vi.advanceTimersByTimeAsync(2 ** 31 - 1);
    expect(promise.status).toBe("pending");
    await vi.advanceTimersByTimeAsync(2 ** 31 - 1);
    expect(promise.status).toBe("pending");
    await vi.advanceTimersByTimeAsync(2);

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBeInstanceOf(TaskTimeoutError);
      if (promise.reason instanceof TaskTimeoutError) {
        expect(promise.reason.timeoutMs).toBe(2 ** 32);
      }
    }
    deferred.resolve("late");
    await vi.advanceTimersByTimeAsync(0);
  });

  test("再設定待ちのタイムアウトはタスク完了時に解除され、残り区間で中断しない", async ({
    expect,
  }) => {
    // 準備
    vi.useFakeTimers();
    const queue = new NinjaQueue({ maxHistory: 10 });
    const deferred = createDeferred<string>();
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);
    const promise = queue.add(() => deferred.promise, {
      name: "rearm",
      timeoutMs: 2 ** 31,
    });
    await vi.advanceTimersByTimeAsync(0);

    // 実行
    await vi.advanceTimersByTimeAsync(2 ** 31 - 1);
    expect(promise.status).toBe("pending");
    deferred.resolve("fast");
    await vi.advanceTimersByTimeAsync(0);

    // 検証
    expect(promise.status).toBe("fulfilled");
    if (promise.status === "fulfilled") {
      expect(promise.value).toBe("fast");
    }
    await vi.advanceTimersByTimeAsync(10);
    expect(promise.status).toBe("fulfilled");
    expect(aborted).not.toHaveBeenCalled();
    expect(queue.getSnapshot().runningCount).toBe(0);
  });

  test("timeoutMs: 0 のタスクは関数を呼ばずに TaskTimeoutError(0) で中断する", async ({
    expect,
  }) => {
    // 準備
    vi.useFakeTimers();
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const events: { name: string | undefined; type: string; status: string }[] = [];
    queue.on("task:start", (task) => {
      events.push({
        name: task.name,
        type: "start",
        status: task.status,
      });
    });
    queue.on("task:aborted", (task) => {
      events.push({
        name: task.name,
        type: "aborted",
        status: task.status,
      });
    });
    queue.on("task:settled", (task) => {
      events.push({
        name: task.name,
        type: "settled",
        status: task.status,
      });
    });
    const zeroFn = vi.fn(() => "zero");

    // 実行
    const zeroPromise = queue.add(zeroFn, {
      name: "zero",
      timeoutMs: 0,
    });
    const nextFn = vi.fn(() => "next");
    const nextPromise = queue.add(nextFn, { name: "next" });
    await vi.advanceTimersByTimeAsync(0);

    // 検証
    expect(zeroFn).not.toHaveBeenCalled();
    expect(zeroPromise.status).toBe("rejected");
    if (zeroPromise.status === "rejected") {
      expect(zeroPromise.reason).toBeInstanceOf(TaskTimeoutError);
      if (zeroPromise.reason instanceof TaskTimeoutError) {
        expect(zeroPromise.reason.timeoutMs).toBe(0);
      }
    }
    expect(events.slice(0, 3)).toStrictEqual([
      {
        name: "zero",
        type: "start",
        status: "running",
      },
      {
        name: "zero",
        type: "aborted",
        status: "aborted",
      },
      {
        name: "zero",
        type: "settled",
        status: "aborted",
      },
    ]);
    expect(nextFn).toHaveBeenCalledTimes(1);
    expect(nextPromise.status).toBe("fulfilled");
    expect(queue.getSnapshot().runningCount).toBe(0);
  });
});

describe("queue.abort / abortAll / clearQueue", () => {
  test("文字列は完全一致した名前のタスクだけを中断する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const exact = createDeferred<string>();
    const longer = createDeferred<string>();
    const other = createDeferred<string>();
    const exactPromise = queue.add(() => exact.promise, { name: "foo" });
    const longerPromise = queue.add(() => longer.promise, { name: "foobar" });
    const otherPromise = queue.add(() => other.promise, { name: "bar" });
    await flushMicrotasks();

    // 実行
    const count = queue.abort("foo");

    // 検証
    expect(count).toBe(1);
    expect(exactPromise.status).toBe("rejected");
    if (exactPromise.status === "rejected") {
      expect(exactPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    expect(longerPromise.status).toBe("pending");
    expect(otherPromise.status).toBe("pending");
    expect(findTask(queue, "foo")?.status).toBe("aborted");
    expect(findTask(queue, "foobar")?.status).toBe("running");

    exact.resolve("late");
    longer.resolve("value");
    other.resolve("value");
  });

  test("RegExp は名前に一致したタスクだけを中断し、名前のないタスクは対象外にする", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const jobA = createDeferred<string>();
    const jobB = createDeferred<string>();
    const unnamed = createDeferred<string>();
    const jobAPromise = queue.add(() => jobA.promise, { name: "job:a" });
    const jobBPromise = queue.add(() => jobB.promise, { name: "job:b" });
    const unnamedPromise = queue.add(() => unnamed.promise);
    await flushMicrotasks();

    // 実行
    const count = queue.abort(/^job:/);

    // 検証
    expect(count).toBe(2);
    expect(jobAPromise.status).toBe("rejected");
    expect(jobBPromise.status).toBe("rejected");
    expect(unnamedPromise.status).toBe("pending");

    unnamed.resolve("value");
  });

  test("述語関数は TaskSnapshot を受け取り、一致したアクティブタスクだけを中断する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const low = createDeferred<string>();
    const high = createDeferred<string>();
    const lowPromise = queue.add(() => low.promise, {
      name: "low",
      priority: 0,
    });
    const highPromise = queue.add(() => high.promise, {
      name: "high",
      priority: 7,
    });
    await flushMicrotasks();
    const seen: TaskSnapshot[] = [];

    // 実行
    const count = queue.abort((task) => {
      seen.push(task);
      return task.priority === 7;
    });

    // 検証
    expect(count).toBe(1);
    expect(seen).toHaveLength(2);
    expect(seen.map((task) => task.name)).toStrictEqual(expect.arrayContaining(["high", "low"]));
    for (const task of seen) {
      expect(task.id).toBeTypeOf("string");
      expect(task.createdAt).toBeTypeOf("number");
      expect(task.priority).toBeTypeOf("number");
      expect(task.status).toBe("running");
      expect(task.startedAt).toStrictEqual(expect.any(Number));
    }
    expect(lowPromise.status).toBe("pending");
    expect(highPromise.status).toBe("rejected");
    expect(findTask(queue, "low")?.status).toBe("running");
    expect(findTask(queue, "high")?.status).toBe("aborted");

    low.resolve("value");
  });

  test("abort の述語走査中に後続タスクが既に中断された場合、その終端済みタスクには述語を呼ばない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    queue.add(() => first.promise, { name: "first" });
    queue.add(() => second.promise, { name: "second" });
    await flushMicrotasks();

    queue.on("task:aborted", (task) => {
      if (task.name === "first") {
        queue.abort("second", "cascaded");
      }
    });
    const evaluatedNames: (string | undefined)[] = [];

    // 実行
    const count = queue.abort((task) => {
      evaluatedNames.push(task.name);
      return task.name === "first";
    });

    // 検証
    expect(count).toBe(1);
    expect(evaluatedNames).toStrictEqual(["first"]);
    expect(findTask(queue, "first")?.status).toBe("aborted");
    expect(findTask(queue, "second")?.status).toBe("aborted");

    first.resolve("late");
    second.resolve("late");
    await flushMicrotasks();
  });

  test.for([123, {}, null, undefined, true, []])(
    "abort と wait に不正な matcher (%s) を渡すと TypeError を投げる",
    (invalidMatcher, { expect }) => {
      // 準備
      const queue = new NinjaQueue();

      // 実行
      const callAbort = (): void => {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- 実行時のバリデーションを検証するため、意図的に不正値を渡します。
        queue.abort(invalidMatcher as never);
      };
      const callWait = (): void => {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- 実行時のバリデーションを検証するため、意図的に不正値を渡します。
        queue.wait(invalidMatcher as never);
      };

      // 検証
      expect(callAbort).toThrow(TypeError);
      expect(callWait).toThrow(TypeError);
    },
  );

  test("abort は一致しない対象で 0 を返し、新たに中断対象となったタスクだけを数える", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    queue.add(() => first.promise, { name: "same" });
    queue.add(() => second.promise, { name: "same" });
    await flushMicrotasks();

    // 実行
    const missingCount = queue.abort("missing");
    const firstCount = queue.abort("same");
    const secondCount = queue.abort("same");

    // 検証
    expect(missingCount).toBe(0);
    expect(firstCount).toBe(2);
    expect(secondCount).toBe(0);
  });

  test("終端状態のタスクは abort の件数に含めない", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const promise = queue.add(() => "done", { name: "settled" });
    await flushMicrotasks();
    expect(promise.status).toBe("fulfilled");
    expect(findTask(queue, "settled")?.status).toBe("fulfilled");

    // 実行
    const count = queue.abort("settled");

    // 検証
    expect(count).toBe(0);
    expect(promise.status).toBe("fulfilled");
  });

  test("reason 省略時は TaskAbortedError、指定時はその reason で拒否する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const defaultDeferred = createDeferred<string>();
    const customDeferred = createDeferred<string>();
    const defaultPromise = queue.add(() => defaultDeferred.promise, { name: "default" });
    const customPromise = queue.add(() => customDeferred.promise, { name: "custom" });
    await flushMicrotasks();
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);

    // 実行
    const defaultCount = queue.abort("default");
    const customReason = { cause: "manual" };
    const customCount = queue.abort("custom", customReason);

    // 検証
    expect(defaultCount).toBe(1);
    expect(customCount).toBe(1);
    expect(defaultPromise.status).toBe("rejected");
    if (defaultPromise.status === "rejected") {
      expect(defaultPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    expect(customPromise.status).toBe("rejected");
    if (customPromise.status === "rejected") {
      expect(customPromise.reason).toBe(customReason);
    }
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "custom",
        status: "aborted",
      }),
      customReason,
    );
  });

  test("abortAll は queued と running の両方を中断する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const running = createDeferred<string>();
    const queuedA = createDeferred<string>();
    const queuedB = createDeferred<string>();
    const runningPromise = queue.add(() => running.promise, { name: "running" });
    const queuedAFn = vi.fn(() => queuedA.promise);
    const queuedBFn = vi.fn(() => queuedB.promise);
    const queuedAPromise = queue.add(queuedAFn, { name: "queued-a" });
    const queuedBPromise = queue.add(queuedBFn, { name: "queued-b" });
    await flushMicrotasks();

    // 実行
    const count = queue.abortAll();

    // 検証
    expect(count).toBe(3);
    expect(runningPromise.status).toBe("rejected");
    expect(queuedAPromise.status).toBe("rejected");
    expect(queuedBPromise.status).toBe("rejected");
    expect(queuedAFn).not.toHaveBeenCalled();
    expect(queuedBFn).not.toHaveBeenCalled();
    expect(queue.abortAll()).toBe(0);
    expect(queue.getSnapshot().runningCount).toBe(1);

    running.resolve("late");
    await flushMicrotasks();
    expect(queue.getSnapshot().runningCount).toBe(0);
  });

  test("clearQueue は queued だけを中断し、既定・指定理由を伝播して running は継続する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const running = createDeferred<string>();
    const runningPromise = queue.add(() => running.promise, { name: "running" });
    await flushMicrotasks();

    const defaultFn = vi.fn(() => "default");
    const defaultPromise = queue.add(defaultFn, { name: "queued-default" });

    // 実行
    const defaultCount = queue.clearQueue();

    // 検証
    expect(defaultCount).toBe(1);
    expect(defaultFn).not.toHaveBeenCalled();
    expect(defaultPromise.status).toBe("rejected");
    if (defaultPromise.status === "rejected") {
      expect(defaultPromise.reason).toBeInstanceOf(TaskAbortedError);
    }

    const customAFn = vi.fn(() => "a");
    const customBFn = vi.fn(() => "b");
    const customAPromise = queue.add(customAFn, { name: "queued-a" });
    const customBPromise = queue.add(customBFn, { name: "queued-b" });
    const customReason = new Error("clear only queued");

    const customCount = queue.clearQueue(customReason);
    expect(customCount).toBe(2);
    expect(customAPromise.status).toBe("rejected");
    expect(customBPromise.status).toBe("rejected");
    if (customAPromise.status === "rejected") {
      expect(customAPromise.reason).toBe(customReason);
    }
    if (customBPromise.status === "rejected") {
      expect(customBPromise.reason).toBe(customReason);
    }
    expect(customAFn).not.toHaveBeenCalled();
    expect(customBFn).not.toHaveBeenCalled();
    expect(runningPromise.status).toBe("pending");
    expect(findTask(queue, "running")?.status).toBe("running");
    expect(queue.getSnapshot().queuedCount).toBe(0);
    expect(queue.clearQueue()).toBe(0);

    running.resolve("done");
    await expect(runningPromise).resolves.toBe("done");
    expect(queue.getSnapshot().runningCount).toBe(0);
  });
});

describe("明示的な null の中断理由", () => {
  test("abort と abortAll は null を保持し、undefined は既定の TaskAbortedError にする", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const nullDeferred = createDeferred<string>();
    const undefinedDeferred = createDeferred<string>();
    const allDeferredA = createDeferred<string>();
    const allDeferredB = createDeferred<string>();
    const nullPromise = queue.add(() => nullDeferred.promise, { name: "null-abort" });
    const undefinedPromise = queue.add(() => undefinedDeferred.promise, {
      name: "undefined-abort",
    });
    const allPromiseA = queue.add(() => allDeferredA.promise, { name: "all-a" });
    const allPromiseB = queue.add(() => allDeferredB.promise, { name: "all-b" });
    await flushMicrotasks();
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);
    const defaultAllDeferred = createDeferred<string>();

    // 実行
    const nullAbortCount = queue.abort("null-abort", null);
    const undefinedAbortCount = queue.abort("undefined-abort", undefined);
    const allNullCount = queue.abortAll(null);
    const defaultAllPromise = queue.add(() => defaultAllDeferred.promise, {
      name: "default-all",
    });
    const allDefaultCount = queue.abortAll();

    // 検証
    expect(nullAbortCount).toBe(1);
    expect(undefinedAbortCount).toBe(1);
    expect(allNullCount).toBe(2);
    expect(allDefaultCount).toBe(1);
    expect(nullPromise.status).toBe("rejected");
    if (nullPromise.status === "rejected") {
      expect(nullPromise.reason).toBeNull();
    }
    expect(undefinedPromise.status).toBe("rejected");
    if (undefinedPromise.status === "rejected") {
      expect(undefinedPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    for (const promise of [allPromiseA, allPromiseB]) {
      expect(promise.status).toBe("rejected");
      if (promise.status === "rejected") {
        expect(promise.reason).toBeNull();
      }
    }
    expect(defaultAllPromise.status).toBe("rejected");
    if (defaultAllPromise.status === "rejected") {
      expect(defaultAllPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "null-abort",
        status: "aborted",
      }),
      null,
    );
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "all-a",
        status: "aborted",
      }),
      null,
    );
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "default-all",
        status: "aborted",
      }),
      expect.any(TaskAbortedError),
    );

    nullDeferred.resolve("late");
    undefinedDeferred.resolve("late");
    allDeferredA.resolve("late");
    allDeferredB.resolve("late");
    defaultAllDeferred.resolve("late");
    await flushMicrotasks();
  });

  test("clearQueue は null を保持し、undefined は既定の TaskAbortedError にする", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const blocker = createDeferred<string>();
    queue.add(() => blocker.promise, { name: "blocker" });
    await flushMicrotasks();
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);
    const nullDeferred = createDeferred<string>();
    const nullPromise = queue.add(() => nullDeferred.promise, { name: "null-queued" });

    // 実行
    const nullClearCount = queue.clearQueue(null);

    // 検証
    expect(nullClearCount).toBe(1);
    expect(nullPromise.status).toBe("rejected");
    if (nullPromise.status === "rejected") {
      expect(nullPromise.reason).toBeNull();
    }
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "null-queued",
        status: "aborted",
      }),
      null,
    );

    const undefinedDeferred = createDeferred<string>();
    const undefinedPromise = queue.add(() => undefinedDeferred.promise, {
      name: "undefined-queued",
    });
    expect(queue.clearQueue(undefined)).toBe(1);
    expect(undefinedPromise.status).toBe("rejected");
    if (undefinedPromise.status === "rejected") {
      expect(undefinedPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "undefined-queued",
        status: "aborted",
      }),
      expect.any(TaskAbortedError),
    );

    blocker.resolve("done");
    await flushMicrotasks();
  });

  test("cancel は null を保持し、undefined は既定の TaskAbortedError にする", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const nullDeferred = createDeferred<string>();
    const undefinedDeferred = createDeferred<string>();
    let nullContext!: TaskContext;
    let undefinedContext!: TaskContext;
    const nullPromise = queue.add(
      (context) => {
        nullContext = context;
        return nullDeferred.promise;
      },
      { name: "null-cancel" },
    );
    const undefinedPromise = queue.add(
      (context) => {
        undefinedContext = context;
        return undefinedDeferred.promise;
      },
      { name: "undefined-cancel" },
    );
    await flushMicrotasks();
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);

    // 実行
    nullPromise.cancel(null);
    undefinedPromise.cancel(undefined);

    // 検証
    expect(nullPromise.status).toBe("rejected");
    if (nullPromise.status === "rejected") {
      expect(nullPromise.reason).toBeNull();
    }
    expect(nullContext.signal.aborted).toBe(true);
    expect(nullContext.signal.reason).toBeNull();
    expect(undefinedPromise.status).toBe("rejected");
    if (undefinedPromise.status === "rejected") {
      expect(undefinedPromise.reason).toBeInstanceOf(TaskAbortedError);
    }
    expect(undefinedContext.signal.reason).toBeInstanceOf(TaskAbortedError);
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "null-cancel",
        status: "aborted",
      }),
      null,
    );
    expect(aborted).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "undefined-cancel",
        status: "aborted",
      }),
      expect.any(TaskAbortedError),
    );

    nullDeferred.resolve("late");
    undefinedDeferred.resolve("late");
    await flushMicrotasks();
  });

  test("事前中断で AbortController.abort(null) された reason は null のまま保持される", ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const controller = new AbortController();
    controller.abort(null);
    const fn = vi.fn(() => "never");

    // 実行
    const promise = queue.add(fn, {
      name: "pre-null",
      signal: controller.signal,
    });

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBeNull();
    }
    expect(fn).not.toHaveBeenCalled();
    expect(queue.getSnapshot().tasks).toStrictEqual([]);
  });
});

describe("wait", () => {
  test("文字列に一致するタスクの終端を待機し集計を返す", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const matched = createDeferred<string>();
    const unmatched = createDeferred<string>();
    queue.add(() => matched.promise, { name: "a" });
    queue.add(() => unmatched.promise, { name: "b" });
    await flushMicrotasks();

    // 実行
    const waitPromise = queue.wait("a");
    expect(waitPromise.status).toBe("pending");
    matched.resolve("done");
    await flushMicrotasks();

    // 検証
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toStrictEqual({
        total: 1,
        aborted: 0,
        rejected: 0,
        fulfilled: 1,
      });
    }
    expect(queue.getSnapshot().runningCount).toBe(1);

    unmatched.resolve("done");
    await flushMicrotasks();
  });

  test("正規表現に一致するタスクだけを待機する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const jobA = createDeferred<string>();
    const jobB = createDeferred<string>();
    const other = createDeferred<string>();
    queue.add(() => jobA.promise, { name: "job:a" });
    queue.add(() => jobB.promise, { name: "job:b" });
    queue.add(() => other.promise, { name: "other" });
    await flushMicrotasks();
    const waitPromise = queue.wait(/^job:/);

    // 実行
    jobA.resolve("a");
    other.resolve("other");
    await flushMicrotasks();

    // 検証
    expect(waitPromise.status).toBe("pending");
    jobB.resolve("b");
    await flushMicrotasks();
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toStrictEqual({
        total: 2,
        aborted: 0,
        rejected: 0,
        fulfilled: 2,
      });
    }
  });

  test("述語関数に一致するタスクだけを待機する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const matched = createDeferred<string>();
    const unmatched = createDeferred<string>();
    queue.add(() => matched.promise, {
      name: "matched",
      priority: 5,
    });
    queue.add(() => unmatched.promise, {
      name: "unmatched",
      priority: 1,
    });
    await flushMicrotasks();
    const seen: string[] = [];

    // 実行
    const waitPromise = queue.wait((task) => {
      seen.push(task.name ?? "");
      return task.priority === 5;
    });
    matched.resolve("done");
    await flushMicrotasks();

    // 検証
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toStrictEqual({
        total: 1,
        aborted: 0,
        rejected: 0,
        fulfilled: 1,
      });
    }
    expect(seen).toContain("matched");

    unmatched.resolve("done");
    await flushMicrotasks();
  });

  test("一致するタスクが 0 件なら同期的に集計 0 で解決する", ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();

    // 実行
    const waitPromise = queue.wait("missing");

    // 検証
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toStrictEqual({
        total: 0,
        aborted: 0,
        rejected: 0,
        fulfilled: 0,
      });
    }
  });

  test("rejected や aborted も集計し、wait 自体は拒否しない", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const fulfilled = createDeferred<string>();
    const rejected = createDeferred<string>();
    const aborted = createDeferred<string>();
    const fulfilledPromise = queue.add(() => fulfilled.promise, { name: "job:fulfilled" });
    const rejectedPromise = queue.add(() => rejected.promise, { name: "job:rejected" });
    const abortedPromise = queue.add(() => aborted.promise, { name: "job:aborted" });
    await flushMicrotasks();
    const waitPromise = queue.wait(/^job:/);

    // 実行
    fulfilled.resolve("value");
    rejected.reject(new Error("boom"));
    queue.abort("job:aborted", new Error("stop"));
    await flushMicrotasks();

    // 検証
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toStrictEqual({
        total: 3,
        aborted: 1,
        rejected: 1,
        fulfilled: 1,
      });
    }
    expect(fulfilledPromise.status).toBe("fulfilled");
    expect(rejectedPromise.status).toBe("rejected");
    expect(abortedPromise.status).toBe("rejected");
  });

  test("待機中に追加されたタスクは追跡しない", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const first = createDeferred<string>();
    queue.add(() => first.promise, { name: "job:first" });
    await flushMicrotasks();
    const waitPromise = queue.wait(/^job:/);
    const waitAllPromise = queue.waitAll();
    const late = createDeferred<string>();
    const lateFn = vi.fn(() => late.promise);
    queue.add(lateFn, { name: "job:late" });
    await flushMicrotasks();

    // 実行
    first.resolve("first");
    await flushMicrotasks();

    // 検証
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toStrictEqual({
        total: 1,
        aborted: 0,
        rejected: 0,
        fulfilled: 1,
      });
    }
    expect(waitAllPromise.status).toBe("fulfilled");
    if (waitAllPromise.status === "fulfilled") {
      expect(waitAllPromise.value).toStrictEqual({
        total: 1,
        aborted: 0,
        rejected: 0,
        fulfilled: 1,
      });
    }
    expect(queue.getSnapshot().runningCount).toBe(1);

    late.resolve("late");
    await flushMicrotasks();
    expect(lateFn).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().runningCount).toBe(0);
  });

  test("複数の wait を同時に実行できる", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const a = createDeferred<string>();
    const b = createDeferred<string>();
    queue.add(() => a.promise, { name: "a" });
    queue.add(() => b.promise, { name: "b" });
    await flushMicrotasks();
    const waitA = queue.wait("a");
    const waitB = queue.wait("b");
    const waitAll = queue.waitAll();

    // 実行
    a.resolve("a");
    await flushMicrotasks();

    // 検証
    expect(waitA.status).toBe("fulfilled");
    if (waitA.status === "fulfilled") {
      expect(waitA.value.total).toBe(1);
    }
    expect(waitB.status).toBe("pending");
    expect(waitAll.status).toBe("pending");

    b.resolve("b");
    await flushMicrotasks();
    expect(waitB.status).toBe("fulfilled");
    if (waitB.status === "fulfilled") {
      expect(waitB.value.total).toBe(1);
    }
    expect(waitAll.status).toBe("fulfilled");
    if (waitAll.status === "fulfilled") {
      expect(waitAll.value).toStrictEqual({
        total: 2,
        aborted: 0,
        rejected: 0,
        fulfilled: 2,
      });
    }
  });

  test("waitAll は wait(() => true) と同等の集計を返す", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const fulfilled = createDeferred<string>();
    const aborted = createDeferred<string>();
    queue.add(() => fulfilled.promise, { name: "fulfilled" });
    queue.add(() => aborted.promise, { name: "aborted" });
    await flushMicrotasks();
    const waitAll = queue.waitAll();
    const waitEverything = queue.wait(() => true);

    // 実行
    fulfilled.resolve("value");
    queue.abort("aborted", "reason");
    await flushMicrotasks();

    // 検証
    expect(waitAll.status).toBe("fulfilled");
    expect(waitEverything.status).toBe("fulfilled");
    if (waitAll.status === "fulfilled" && waitEverything.status === "fulfilled") {
      expect(waitAll.value).toStrictEqual(waitEverything.value);
      expect(waitAll.value).toStrictEqual({
        total: 2,
        aborted: 1,
        rejected: 0,
        fulfilled: 1,
      });
    }
  });

  test("waitAll はタスクが 0 件なら同期的に 0 件で解決する", ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();

    // 実行
    const waitAll = queue.waitAll();

    // 検証
    expect(waitAll.status).toBe("fulfilled");
    if (waitAll.status === "fulfilled") {
      expect(waitAll.value).toStrictEqual({
        total: 0,
        aborted: 0,
        rejected: 0,
        fulfilled: 0,
      });
    }
  });

  test("wait は待機対象外のタスクの完了を待たない", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const target = createDeferred<string>();
    const pending = createDeferred<string>();
    queue.add(() => target.promise, { name: "target" });
    queue.add(() => pending.promise, { name: "pending" });
    await flushMicrotasks();

    // 実行
    const waitPromise = queue.wait("target");
    target.resolve("done");
    await flushMicrotasks();

    // 検証
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value.total).toBe(1);
    }
    expect(findTask(queue, "pending")?.status).toBe("running");

    pending.resolve("done");
    await flushMicrotasks();
  });

  test("wait の述語が実行中に追加したタスクは呼び出し時スナップショットに含まれない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const first = createDeferred<string>();
    queue.add(() => first.promise, { name: "A" });
    await flushMicrotasks();
    const second = createDeferred<string>();
    let addedDuringScan = false;

    // 実行
    const waitPromise = queue.wait((task) => {
      if (task.name === "A" && !addedDuringScan) {
        addedDuringScan = true;
        queue.add(() => second.promise, { name: "B" });
      }
      return task.name === "A" || task.name === "B";
    });

    // 検証
    expect(addedDuringScan).toBe(true);
    expect(findTask(queue, "B")?.status).toBe("queued");

    first.resolve("A");
    await flushMicrotasks();
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toStrictEqual({
        total: 1,
        aborted: 0,
        rejected: 0,
        fulfilled: 1,
      });
    }
    expect(findTask(queue, "B")?.status).toBe("running");

    second.resolve("B");
    await flushMicrotasks();
  });

  test("wait の述語が中断したタスクがあっても元のタスクをすべて走査する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const deferreds = new Map<string, Deferred<string>>();
    for (const name of ["0", "1", "2"]) {
      const deferred = createDeferred<string>();
      deferreds.set(name, deferred);
      queue.add(() => deferred.promise, { name });
    }
    await flushMicrotasks();
    const seen: string[] = [];

    // 実行
    const waitPromise = queue.wait((task) => {
      if (task.name !== undefined) {
        seen.push(task.name);
        queue.abort(task.name);
      }
      return true;
    });
    await flushMicrotasks();

    // 検証
    expect(seen).toHaveLength(3);
    expect(seen).toStrictEqual(expect.arrayContaining(["0", "1", "2"]));
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toStrictEqual({
        total: 3,
        aborted: 3,
        rejected: 0,
        fulfilled: 0,
      });
    }
    for (const name of ["0", "1", "2"]) {
      expect(findTask(queue, name)?.status).toBe("aborted");
      deferreds.get(name)?.resolve("late");
    }
    await flushMicrotasks();
  });

  test("wait の述語が待機中タスクを clearQueue で中断してもハングせず解決する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      autoStart: false,
      maxHistory: 10,
    });
    const fn = vi.fn(() => "never");
    queue.add(fn, { name: "a" });
    queue.add(fn, { name: "b" });
    let cleared = false;

    // 実行
    const waitPromise = queue.wait(() => {
      if (!cleared) {
        cleared = true;
        queue.clearQueue("cleared-in-predicate");
      }
      return true;
    });

    // 検証
    expect(fn).not.toHaveBeenCalled();
    await expect(waitPromise).resolves.toStrictEqual({
      total: 2,
      aborted: 2,
      rejected: 0,
      fulfilled: 0,
    });
    expect(queue.getSnapshot().queuedCount).toBe(0);
  });

  test("waitAll は登録済みの完了・失敗・中断タスクが混在しても正確な集計で解決する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      autoStart: false,
      concurrency: 5,
    });
    const totalCount = 30;
    const failure = new Error("task failure");
    const controllers: AbortController[] = [];

    for (let index = 0; index < totalCount; index++) {
      if (index % 3 === 0) {
        void queue.add(async () => {
          await Promise.resolve();
          return index;
        });
      } else if (index % 3 === 1) {
        void queue.add(async () => {
          await Promise.resolve();
          throw failure;
        });
      } else {
        const controller = new AbortController();
        controllers.push(controller);
        void queue.add(
          async () => {
            await Promise.resolve();
            return index;
          },
          { signal: controller.signal },
        );
      }
    }

    // 実行
    const waitPromise = queue.waitAll();
    for (const controller of controllers) {
      controller.abort("cancelled");
    }
    queue.resume();
    const summary = await waitPromise;

    // 検証
    expect(summary).toStrictEqual({
      total: 30,
      aborted: 10,
      rejected: 10,
      fulfilled: 10,
    });
    expect(queue.getSnapshot().isIdle).toBe(true);
  });
});

describe("wait の AbortSignal", () => {
  test("abort 済みの signal を渡すと signal.reason で即座に拒否する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const controller = new AbortController();
    const reason = new Error("wait already aborted");
    controller.abort(reason);
    const taskDeferred = createDeferred<string>();
    const taskPromise = queue.add(() => taskDeferred.promise, { name: "task" });
    await flushMicrotasks();

    // 実行
    const waitPromise = queue.wait("task", { signal: controller.signal });

    // 検証
    expect(waitPromise.status).toBe("rejected");
    if (waitPromise.status === "rejected") {
      expect(waitPromise.reason).toBe(reason);
    }
    expect(taskPromise.status).toBe("pending");

    taskDeferred.resolve("done");
    await flushMicrotasks();
  });

  test("待機中に signal が abort されると wait だけが拒否され、タスクは継続する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const controller = new AbortController();
    const deferred = createDeferred<string>();
    const taskPromise = queue.add(() => deferred.promise, { name: "task" });
    await flushMicrotasks();
    const waitPromise = queue.wait("task", { signal: controller.signal });
    const reason = new Error("stop waiting");

    // 実行
    controller.abort(reason);

    // 検証
    expect(waitPromise.status).toBe("rejected");
    if (waitPromise.status === "rejected") {
      expect(waitPromise.reason).toBe(reason);
    }
    expect(taskPromise.status).toBe("pending");
    expect(findTask(queue, "task")?.status).toBe("running");

    deferred.resolve("done");
    await flushMicrotasks();
    expect(taskPromise.status).toBe("fulfilled");
    expect(findTask(queue, "task")?.status).toBe("fulfilled");
  });

  test("wait の完了後は signal から隔離されリスナーも解除される", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, "addEventListener");
    const removeSpy = vi.spyOn(controller.signal, "removeEventListener");
    const deferred = createDeferred<string>();

    try {
      queue.add(() => deferred.promise, { name: "task" });
      await flushMicrotasks();
      const waitPromise = queue.wait("task", { signal: controller.signal });
      const registeredListener = addSpy.mock.calls[0]?.[1];

      // 実行
      deferred.resolve("done");
      await flushMicrotasks();
      controller.abort("late abort");
      await flushMicrotasks();

      // 検証
      expect(waitPromise.status).toBe("fulfilled");
      expect(registeredListener).toBeDefined();
      expect(removeSpy).toHaveBeenCalledWith("abort", registeredListener);
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  test("matcher 内で wait の signal を abort すると即座に拒否し、タスクの継続に影響しない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const held = createDeferred<string>();
    queue.add(() => held.promise, { name: "held" });
    await flushMicrotasks();
    const controller = new AbortController();
    const later = createDeferred<string>();

    // 実行
    const waitPromise = queue.wait(
      (task) => {
        controller.abort("stop");
        return task.name === "held";
      },
      { signal: controller.signal },
    );

    // 検証
    expect(waitPromise.status).toBe("rejected");
    if (waitPromise.status === "rejected") {
      expect(waitPromise.reason).toBe("stop");
    }

    const laterPromise = queue.add(() => later.promise, { name: "later" });
    await flushMicrotasks();
    later.resolve("later");
    held.resolve("held");
    await flushMicrotasks();
    expect(waitPromise.status).toBe("rejected");
    if (waitPromise.status === "rejected") {
      expect(waitPromise.reason).toBe("stop");
    }
    expect(laterPromise.status).toBe("fulfilled");
  });

  test("一致 0 件でも matcher 内で signal を abort すると待機は拒否される", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const held = createDeferred<string>();
    const taskPromise = queue.add(() => held.promise, { name: "held" });
    await flushMicrotasks();
    const controller = new AbortController();

    // 実行
    const waitPromise = queue.wait(
      (task) => {
        controller.abort("stop");
        return task.name === "other";
      },
      { signal: controller.signal },
    );

    // 検証
    expect(waitPromise.status).toBe("rejected");
    if (waitPromise.status === "rejected") {
      expect(waitPromise.reason).toBe("stop");
    }
    expect(taskPromise.status).toBe("pending");
    expect(findTask(queue, "held")?.status).toBe("running");

    held.resolve("done");
    await flushMicrotasks();
    expect(waitPromise.status).toBe("rejected");
    if (waitPromise.status === "rejected") {
      expect(waitPromise.reason).toBe("stop");
    }
    expect(taskPromise.status).toBe("fulfilled");
  });

  test("matcher 内で wait の signal を abort すると最初の候補で走査を止める", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const deferreds = ["0", "1", "2"].map((name) => {
      const deferred = createDeferred<string>();
      queue.add(() => deferred.promise, { name });
      return deferred;
    });
    await flushMicrotasks();
    const controller = new AbortController();
    let invocations = 0;

    // 実行
    const waitPromise = queue.wait(
      () => {
        invocations += 1;
        if (invocations === 1) {
          controller.abort("stop");
        }
        return true;
      },
      { signal: controller.signal },
    );

    // 検証
    expect(waitPromise.status).toBe("rejected");
    if (waitPromise.status === "rejected") {
      expect(waitPromise.reason).toBe("stop");
    }
    expect(invocations).toBe(1);
    for (const name of ["0", "1", "2"]) {
      expect(findTask(queue, name)?.status).toBe("running");
    }

    for (const deferred of deferreds) {
      deferred.resolve("done");
    }
    await flushMicrotasks();
    expect(invocations).toBe(1);
    expect(waitPromise.status).toBe("rejected");
  });
});

describe("RegExp の lastIndex", () => {
  test.for([
    ["global", /job:/g],
    ["sticky", /^job:/y],
  ] as const)(
    "%s フラグ付き RegExp は複数のタスクと再利用でも lastIndex を汚染せずステートレスに一致する",
    async ([_label, regex], { expect }) => {
      // 準備
      const queue = new NinjaQueue({ maxHistory: 10 });
      regex.lastIndex = 3;
      const firstA = createDeferred<string>();
      const firstB = createDeferred<string>();
      queue.add(() => firstA.promise, { name: "job:first" });
      queue.add(() => firstB.promise, { name: "job:second" });
      await flushMicrotasks();

      // 実行
      const firstWait = queue.wait(regex);
      firstA.resolve("a");
      firstB.resolve("b");
      await flushMicrotasks();

      // 検証
      expect(firstWait.status).toBe("fulfilled");
      if (firstWait.status === "fulfilled") {
        expect(firstWait.value.total).toBe(2);
      }
      expect(regex.lastIndex).toBe(3);

      const third = createDeferred<string>();
      const fourth = createDeferred<string>();
      queue.add(() => third.promise, { name: "job:third" });
      queue.add(() => fourth.promise, { name: "job:fourth" });
      await flushMicrotasks();
      const abortCount = queue.abort(regex);
      expect(abortCount).toBe(2);
      expect(regex.lastIndex).toBe(3);
    },
  );
});

describe("複合 AbortSignal", () => {
  test("外部 signal・タイムアウト・queue.abort・cancel の理由が context.signal に反映される", async ({
    expect,
  }) => {
    // 準備
    vi.useFakeTimers();

    try {
      const queue = new NinjaQueue();
      const contexts = new Map<string, TaskContext>();
      const external = new AbortController();
      const externalDeferred = createDeferred<string>();
      queue.add(
        (context) => {
          contexts.set("external", context);
          return externalDeferred.promise;
        },
        {
          name: "external",
          signal: external.signal,
        },
      );
      const timeoutDeferred = createDeferred<string>();
      queue.add(
        (context) => {
          contexts.set("timeout", context);
          return timeoutDeferred.promise;
        },
        {
          name: "timeout",
          timeoutMs: 25,
        },
      );
      const queueDeferred = createDeferred<string>();
      queue.add(
        (context) => {
          contexts.set("queue", context);
          return queueDeferred.promise;
        },
        { name: "queue" },
      );
      const cancelDeferred = createDeferred<string>();
      const cancelPromise = queue.add(
        (context) => {
          contexts.set("cancel", context);
          return cancelDeferred.promise;
        },
        { name: "cancel" },
      );
      await vi.advanceTimersByTimeAsync(0);

      // 実行
      const externalReason = new Error("external");
      external.abort(externalReason);
      queue.abort("queue", "queue reason");
      cancelPromise.cancel("cancel reason");
      await vi.advanceTimersByTimeAsync(25);

      // 検証
      expect(contexts.size).toBe(4);
      expect(contexts.get("external")?.signal.aborted).toBe(true);
      expect(contexts.get("external")?.signal.reason).toBe(externalReason);
      expect(contexts.get("timeout")?.signal.aborted).toBe(true);
      expect(contexts.get("timeout")?.signal.reason).toBeInstanceOf(TaskTimeoutError);
      expect(contexts.get("queue")?.signal.aborted).toBe(true);
      expect(contexts.get("queue")?.signal.reason).toBe("queue reason");
      expect(contexts.get("cancel")?.signal.aborted).toBe(true);
      expect(contexts.get("cancel")?.signal.reason).toBe("cancel reason");
      expect(cancelPromise.status).toBe("rejected");
      if (cancelPromise.status === "rejected") {
        expect(cancelPromise.reason).toBe("cancel reason");
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("running 中断時のスロット保持", () => {
  test("maxHistory 0 でも中断済み running の wait は即解決しつつ、関数決着まで後続と idle を保留する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    const running = createDeferred<string>();
    const queued = createDeferred<string>();
    const runningPromise = queue.add(() => running.promise, { name: "running" });
    await flushMicrotasks();
    const queuedFn = vi.fn(() => queued.promise);
    const queuedPromise = queue.add(queuedFn, { name: "queued" });
    await flushMicrotasks();
    const waitPromise = queue.wait("running");
    const idle = vi.fn();
    queue.on("idle", idle);

    // 実行
    const runningOutcome = settle(runningPromise);
    queue.abort("running", "held-slot");
    const runningResult = await runningOutcome;
    await flushMicrotasks();

    // 検証
    expect(runningResult).toStrictEqual({
      reason: "held-slot",
      status: "rejected",
    });
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toStrictEqual({
        total: 1,
        aborted: 1,
        rejected: 0,
        fulfilled: 0,
      });
    }
    expect(queuedFn).not.toHaveBeenCalled();
    expect(idle).not.toHaveBeenCalled();
    let snapshot = queue.getSnapshot();
    expect(snapshot.tasks.map((task) => task.name)).toStrictEqual(["queued"]);
    expect(snapshot.tasks[0]?.status).toBe("queued");
    expect(snapshot.runningCount).toBe(1);
    expect(snapshot.isIdle).toBe(false);

    running.resolve("late");
    await flushMicrotasks();
    expect(queuedFn).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().runningCount).toBe(1);
    expect(idle).not.toHaveBeenCalled();

    queued.resolve("done");
    await expect(queuedPromise).resolves.toBe("done");
    snapshot = queue.getSnapshot();
    expect(snapshot).toMatchObject({
      isIdle: true,
      queuedCount: 0,
      runningCount: 0,
    });
    expect(snapshot.tasks).toStrictEqual([]);
    expect(idle).toHaveBeenCalledTimes(1);
  });
});

describe("reentrant な一括中断", () => {
  test("task:fulfilled リスナーからの clearQueue は queued タスクを実行しない", async ({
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
    const aPromise = queue.add(() => a.promise, { name: "A" });
    const bPromise = queue.add(() => b.promise, { name: "B" });
    const cFn = vi.fn(() => c.promise);
    const dFn = vi.fn(() => d.promise);
    const cPromise = queue.add(cFn, { name: "C" });
    const dPromise = queue.add(dFn, { name: "D" });
    await flushMicrotasks();
    const started: (string | undefined)[] = [];
    queue.on("task:start", (task) => {
      started.push(task.name);
    });
    let clearCount: number | undefined;
    const off = queue.on("task:fulfilled", (task) => {
      if (task.name === "A" && clearCount === undefined) {
        clearCount = queue.clearQueue("reentrant-clear");
      }
    });

    // 実行
    a.resolve("A");
    await flushMicrotasks();

    // 検証
    expect(clearCount).toBe(2);
    expect(started).toStrictEqual([]);
    expect(cFn).not.toHaveBeenCalled();
    expect(dFn).not.toHaveBeenCalled();
    expect(cPromise.status).toBe("rejected");
    if (cPromise.status === "rejected") {
      expect(cPromise.reason).toBe("reentrant-clear");
    }
    expect(dPromise.status).toBe("rejected");
    if (dPromise.status === "rejected") {
      expect(dPromise.reason).toBe("reentrant-clear");
    }
    expect(findTask(queue, "C")?.status).toBe("aborted");
    expect(findTask(queue, "D")?.status).toBe("aborted");
    expect(bPromise.status).toBe("pending");
    expect(findTask(queue, "B")?.status).toBe("running");
    expect(queue.getSnapshot().queuedCount).toBe(0);
    expect(queue.getSnapshot().runningCount).toBe(1);

    off();
    b.resolve("B");
    c.resolve("late");
    d.resolve("late");
    await flushMicrotasks();
    expect(aPromise.status).toBe("fulfilled");
    expect(bPromise.status).toBe("fulfilled");
  });

  test("task:settled リスナーからの clearQueue も queued タスクを実行しない", async ({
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
    const aPromise = queue.add(() => a.promise, { name: "A" });
    const bPromise = queue.add(() => b.promise, { name: "B" });
    const cFn = vi.fn(() => c.promise);
    const dFn = vi.fn(() => d.promise);
    const cPromise = queue.add(cFn, { name: "C" });
    const dPromise = queue.add(dFn, { name: "D" });
    await flushMicrotasks();
    const started: (string | undefined)[] = [];
    queue.on("task:start", (task) => {
      started.push(task.name);
    });
    let clearCount: number | undefined;
    const off = queue.on("task:settled", (task) => {
      if (task.name === "A" && clearCount === undefined) {
        clearCount = queue.clearQueue("settled-clear");
      }
    });

    // 実行
    a.resolve("A");
    await flushMicrotasks();

    // 検証
    expect(clearCount).toBe(2);
    expect(started).toStrictEqual([]);
    expect(cFn).not.toHaveBeenCalled();
    expect(dFn).not.toHaveBeenCalled();
    expect(cPromise.status).toBe("rejected");
    if (cPromise.status === "rejected") {
      expect(cPromise.reason).toBe("settled-clear");
    }
    expect(dPromise.status).toBe("rejected");
    if (dPromise.status === "rejected") {
      expect(dPromise.reason).toBe("settled-clear");
    }
    expect(findTask(queue, "C")?.status).toBe("aborted");
    expect(findTask(queue, "D")?.status).toBe("aborted");
    expect(bPromise.status).toBe("pending");
    expect(findTask(queue, "B")?.status).toBe("running");
    expect(queue.getSnapshot().queuedCount).toBe(0);
    expect(queue.getSnapshot().runningCount).toBe(1);

    off();
    b.resolve("B");
    c.resolve("late");
    d.resolve("late");
    await flushMicrotasks();
    expect(aPromise.status).toBe("fulfilled");
    expect(bPromise.status).toBe("fulfilled");
  });

  test("task:fulfilled リスナーからの abort は queued タスクを実行しない", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 2,
    });
    const a = createDeferred<string>();
    const b = createDeferred<string>();
    const c = createDeferred<string>();
    const d = createDeferred<string>();
    const aPromise = queue.add(() => a.promise, { name: "A" });
    const bPromise = queue.add(() => b.promise, { name: "B" });
    const cFn = vi.fn(() => c.promise);
    const dFn = vi.fn(() => d.promise);
    const cPromise = queue.add(cFn, { name: "target" });
    const dPromise = queue.add(dFn, { name: "target" });
    await flushMicrotasks();
    const started: (string | undefined)[] = [];
    queue.on("task:start", (task) => {
      started.push(task.name);
    });
    const reason = new Error("reentrant-abort");
    let abortCount: number | undefined;
    const off = queue.on("task:fulfilled", (task) => {
      if (task.name === "A" && abortCount === undefined) {
        abortCount = queue.abort("target", reason);
      }
    });

    // 実行
    a.resolve("A");
    await flushMicrotasks();

    // 検証
    expect(abortCount).toBe(2);
    expect(started).toStrictEqual([]);
    expect(cFn).not.toHaveBeenCalled();
    expect(dFn).not.toHaveBeenCalled();
    expect(cPromise.status).toBe("rejected");
    if (cPromise.status === "rejected") {
      expect(cPromise.reason).toBe(reason);
    }
    expect(dPromise.status).toBe("rejected");
    if (dPromise.status === "rejected") {
      expect(dPromise.reason).toBe(reason);
    }
    expect(findTask(queue, "target")?.status).toBe("aborted");
    expect(bPromise.status).toBe("pending");
    expect(findTask(queue, "B")?.status).toBe("running");
    expect(queue.getSnapshot().queuedCount).toBe(0);

    off();
    b.resolve("B");
    c.resolve("late");
    d.resolve("late");
    await flushMicrotasks();
    expect(aPromise.status).toBe("fulfilled");
    expect(bPromise.status).toBe("fulfilled");
  });

  test("task:fulfilled リスナーからの abortAll は queued タスクを実行しない", async ({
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
    const aPromise = queue.add(() => a.promise, { name: "A" });
    const bFn = vi.fn(() => b.promise);
    const bPromise = queue.add(bFn, { name: "B" });
    const cFn = vi.fn(() => c.promise);
    const dFn = vi.fn(() => d.promise);
    const cPromise = queue.add(cFn, { name: "C" });
    const dPromise = queue.add(dFn, { name: "D" });
    await flushMicrotasks();
    const started: (string | undefined)[] = [];
    queue.on("task:start", (task) => {
      started.push(task.name);
    });
    const reason = new Error("reentrant-abort-all");
    let abortCount: number | undefined;
    const off = queue.on("task:fulfilled", (task) => {
      if (task.name === "A" && abortCount === undefined) {
        abortCount = queue.abortAll(reason);
      }
    });

    // 実行
    a.resolve("A");
    await flushMicrotasks();

    // 検証
    expect(abortCount).toBe(3);
    expect(started).toStrictEqual([]);
    expect(bFn).toHaveBeenCalledTimes(1);
    expect(cFn).not.toHaveBeenCalled();
    expect(dFn).not.toHaveBeenCalled();
    expect(bPromise.status).toBe("rejected");
    if (bPromise.status === "rejected") {
      expect(bPromise.reason).toBe(reason);
    }
    expect(cPromise.status).toBe("rejected");
    if (cPromise.status === "rejected") {
      expect(cPromise.reason).toBe(reason);
    }
    expect(dPromise.status).toBe("rejected");
    if (dPromise.status === "rejected") {
      expect(dPromise.reason).toBe(reason);
    }
    expect(findTask(queue, "C")?.status).toBe("aborted");
    expect(findTask(queue, "D")?.status).toBe("aborted");
    expect(queue.getSnapshot().queuedCount).toBe(0);
    expect(queue.getSnapshot().runningCount).toBe(1);

    off();
    b.resolve("late");
    c.resolve("late");
    d.resolve("late");
    await flushMicrotasks();
    expect(aPromise.status).toBe("fulfilled");
  });
});

describe("matcher の例外ポリシー", () => {
  test("wait の述語が投げた例外は同期的に伝播する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const held = createDeferred<string>();
    const taskPromise = queue.add(() => held.promise, { name: "held" });
    await flushMicrotasks();
    const failure = new Error("wait matcher failure");

    // 実行
    let thrown: unknown;
    try {
      queue.wait(() => {
        throw failure;
      });
    } catch (error) {
      thrown = error;
    }

    // 検証
    expect(thrown).toBe(failure);
    expect(taskPromise.status).toBe("pending");
    expect(findTask(queue, "held")?.status).toBe("running");

    held.resolve("done");
    await flushMicrotasks();
  });

  test("abort の述語が投げた例外は同期的に伝播する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const held = createDeferred<string>();
    const taskPromise = queue.add(() => held.promise, { name: "held" });
    await flushMicrotasks();
    const failure = new Error("abort matcher failure");

    // 実行
    let thrown: unknown;
    try {
      queue.abort(() => {
        throw failure;
      });
    } catch (error) {
      thrown = error;
    }

    // 検証
    expect(thrown).toBe(failure);
    expect(taskPromise.status).toBe("pending");
    expect(findTask(queue, "held")?.status).toBe("running");

    held.resolve("done");
    await flushMicrotasks();
  });
});
