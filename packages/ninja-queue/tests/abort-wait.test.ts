import { vi, test, expect, describe, afterEach } from "vite-plus/test";

import { NinjaQueue, TaskAbortedError, TaskTimeoutError } from "../src/index.js";
import type { TaskContext } from "../src/index.js";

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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("外部 AbortSignal による中断", () => {
  test("登録時点で abort 済みの signal は関数を実行せず signal.reason で拒否する", () => {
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
    expect(events).toEqual([]);
    expect(queue.getSnapshot().tasks).toHaveLength(0);
    expect(queue.getSnapshot().runningCount).toBe(0);
  });

  test("queued 中のタスクを外部 signal で中断すると関数は一度も実行されない", async () => {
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

  test("running 中のタスクを外部 signal で中断すると即座に拒否し、遅延した決着は無視する", async () => {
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

  test("running 中のタスクが自然完了すると外部 signal のリスナーが解除される", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, "addEventListener");
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    const deferred = createDeferred<string>();
    let context!: TaskContext;
    const aborted = vi.fn();
    queue.on("task:aborted", aborted);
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

    // 実行
    deferred.resolve("done");
    await flushMicrotasks();
    controller.abort("late abort");
    await flushMicrotasks();

    // 検証
    expect(promise.status).toBe("fulfilled");
    expect(addListener.mock.calls.length).toBe(1);
    expect(removeListener.mock.calls.length).toBe(1);
    expect(controller.signal.aborted).toBe(true);
    expect(context.signal.aborted).toBe(false);
    expect(findTask(queue, "natural")?.status).toBe("fulfilled");
    expect(aborted).not.toHaveBeenCalled();
  });

  test("中断後に下層関数が reject しても中断理由が維持される", async () => {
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

  test("running 中のタスクを外部 signal で中断したときもリスナーが解除される", async () => {
    // 準備
    const queue = new NinjaQueue();
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, "addEventListener");
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    const deferred = createDeferred<string>();
    const promise = queue.add(() => deferred.promise, { signal: controller.signal });
    await flushMicrotasks();

    // 実行
    controller.abort(new Error("stop"));
    await flushMicrotasks();

    // 検証
    expect(promise.status).toBe("rejected");
    expect(addListener.mock.calls.length).toBe(1);
    expect(removeListener.mock.calls.length).toBe(1);
  });
});

describe("タイムアウト", () => {
  test("queued タスクのタイムアウトは実行開始から計測される", async () => {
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

  test("タイムアウトは TaskTimeoutError で拒否され timeoutMs を保持する", async () => {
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

  test("defaultTimeoutMs をタスクごとの timeoutMs が上書きする", async () => {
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

  test("タイムアウト前に完了したタスクのタイマーは解除される", async () => {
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

  test("2**31 を超える timeoutMs でもオーバーフローせず正しい時刻にタイムアウトする", async () => {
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

  test("timeoutMs: 2**32 でも 2 区間の再設定で正しい時刻にタイムアウトする", async () => {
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

  test("再設定待ちのタイムアウトはタスク完了時に解除され、残り区間で中断しない", async () => {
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

  test("timeoutMs: 0 のタスクは関数を呼ばずに TaskTimeoutError(0) で中断する", async () => {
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
    expect(events.slice(0, 3)).toEqual([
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

describe("queue.abort(matcher)", () => {
  test("文字列は完全一致した名前のタスクだけを中断する", async () => {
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

  test("RegExp は名前に一致したタスクだけを中断し、名前のないタスクは対象外にする", async () => {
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

  test("述語関数は TaskSnapshot を受け取り、一致したアクティブタスクだけを中断する", async () => {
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
    const seen: string[] = [];

    // 実行
    const count = queue.abort((task) => {
      seen.push(task.name ?? "");
      expect(typeof task.id).toBe("string");
      expect(typeof task.createdAt).toBe("number");
      expect(task.status).toBe("running");
      return task.priority === 7;
    });

    // 検証
    expect(count).toBe(1);
    expect(seen.sort((left, right) => left.localeCompare(right))).toEqual(["high", "low"]);
    expect(lowPromise.status).toBe("pending");
    expect(highPromise.status).toBe("rejected");
    expect(findTask(queue, "low")?.status).toBe("running");
    expect(findTask(queue, "high")?.status).toBe("aborted");

    low.resolve("value");
  });

  test("abort は新たに中断対象となったタスクだけを数える", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    queue.add(() => first.promise, { name: "same" });
    queue.add(() => second.promise, { name: "same" });
    await flushMicrotasks();

    // 実行
    const firstCount = queue.abort("same");
    const secondCount = queue.abort("same");

    // 検証
    expect(firstCount).toBe(2);
    expect(secondCount).toBe(0);
  });

  test("終端状態のタスクは abort の件数に含めない", async () => {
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

  test("reason 省略時は TaskAbortedError、指定時はその reason で拒否する", async () => {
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

  test("abortAll は queued と running の両方を中断する", async () => {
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

  test("clearQueue は queued だけを中断し、running は継続する", async () => {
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
    const reason = new Error("clear only queued");
    const count = queue.clearQueue(reason);

    // 検証
    expect(count).toBe(2);
    expect(queuedAPromise.status).toBe("rejected");
    expect(queuedBPromise.status).toBe("rejected");
    if (queuedAPromise.status === "rejected") {
      expect(queuedAPromise.reason).toBe(reason);
    }
    if (queuedBPromise.status === "rejected") {
      expect(queuedBPromise.reason).toBe(reason);
    }
    expect(queuedAFn).not.toHaveBeenCalled();
    expect(queuedBFn).not.toHaveBeenCalled();
    expect(runningPromise.status).toBe("pending");
    expect(findTask(queue, "running")?.status).toBe("running");
    expect(queue.getSnapshot().queuedCount).toBe(0);
    expect(queue.clearQueue()).toBe(0);

    const abortedCount = queue.abortAll();
    expect(abortedCount).toBe(1);
    expect(runningPromise.status).toBe("rejected");
    if (runningPromise.status === "rejected") {
      expect(runningPromise.reason).toBeInstanceOf(TaskAbortedError);
    }

    running.resolve("late");
    await flushMicrotasks();
  });
});

describe("明示的な null の中断理由", () => {
  test("abort と abortAll は null を保持し、undefined は既定の TaskAbortedError にする", async () => {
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
    expect(queue.abort("null-abort", null)).toBe(1);
    expect(queue.abort("undefined-abort", undefined)).toBe(1);
    expect(queue.abortAll(null)).toBe(2);
    const defaultAllPromise = queue.add(() => defaultAllDeferred.promise, {
      name: "default-all",
    });
    expect(queue.abortAll()).toBe(1);

    // 検証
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

  test("clearQueue は null を保持し、undefined は既定の TaskAbortedError にする", async () => {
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
    expect(queue.clearQueue(null)).toBe(1);

    // 検証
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

  test("cancel は null を保持し、undefined は既定の TaskAbortedError にする", async () => {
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

  test("事前中断で AbortController.abort(null) された reason は null のまま保持される", () => {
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
    expect(queue.getSnapshot().tasks).toHaveLength(0);
  });
});

describe("wait", () => {
  test("文字列に一致するタスクの終端を待機し集計を返す", async () => {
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
      expect(waitPromise.value).toEqual({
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

  test("正規表現に一致するタスクだけを待機する", async () => {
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
      expect(waitPromise.value).toEqual({
        total: 2,
        aborted: 0,
        rejected: 0,
        fulfilled: 2,
      });
    }
  });

  test("述語関数に一致するタスクだけを待機する", async () => {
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
      expect(waitPromise.value).toEqual({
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

  test("一致するタスクが 0 件なら同期的に集計 0 で解決する", () => {
    // 準備
    const queue = new NinjaQueue();

    // 実行
    const waitPromise = queue.wait("missing");

    // 検証
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toEqual({
        total: 0,
        aborted: 0,
        rejected: 0,
        fulfilled: 0,
      });
    }
  });

  test("rejected や aborted も集計し、wait 自体は拒否しない", async () => {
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
      expect(waitPromise.value).toEqual({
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

  test("待機中に追加されたタスクは includeFuture なしでは追跡しない", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const first = createDeferred<string>();
    queue.add(() => first.promise, { name: "job:first" });
    await flushMicrotasks();
    const waitPromise = queue.wait(/^job:/);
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
      expect(waitPromise.value).toEqual({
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

  test("includeFuture は後から追加されたタスクも追跡し、既存タスクの完了後もドレインする", async () => {
    // 準備
    const queue = new NinjaQueue();
    const waitPromise = queue.wait(/^job:/, { includeFuture: true });
    expect(waitPromise.status).toBe("pending");
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    queue.add(() => first.promise, { name: "job:first" });
    queue.add(() => second.promise, { name: "job:second" });
    await flushMicrotasks();

    // 実行
    first.resolve("first");
    await flushMicrotasks();
    expect(waitPromise.status).toBe("pending");

    const late = createDeferred<string>();
    queue.add(() => late.promise, { name: "job:late" });
    await flushMicrotasks();
    expect(waitPromise.status).toBe("pending");

    second.resolve("second");
    late.resolve("late");
    await flushMicrotasks();

    // 検証
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toEqual({
        total: 3,
        aborted: 0,
        rejected: 0,
        fulfilled: 3,
      });
    }
  });

  test("複数の wait を同時に実行できる", async () => {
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
      expect(waitAll.value).toEqual({
        total: 2,
        aborted: 0,
        rejected: 0,
        fulfilled: 2,
      });
    }
  });

  test("waitAll は wait(() => true) と同等の集計を返す", async () => {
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
      expect(waitAll.value).toEqual(waitEverything.value);
      expect(waitAll.value).toEqual({
        total: 2,
        aborted: 1,
        rejected: 0,
        fulfilled: 1,
      });
    }
  });

  test("waitAll はタスクが 0 件なら同期的に 0 件で解決する", () => {
    // 準備
    const queue = new NinjaQueue();

    // 実行
    const waitAll = queue.waitAll();

    // 検証
    expect(waitAll.status).toBe("fulfilled");
    if (waitAll.status === "fulfilled") {
      expect(waitAll.value).toEqual({
        total: 0,
        aborted: 0,
        rejected: 0,
        fulfilled: 0,
      });
    }
  });

  test("wait は待機対象外のタスクの完了を待たない", async () => {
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

  test("wait の述語が実行中に追加したタスクは呼び出し時スナップショットに含まれない", async () => {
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
      expect(waitPromise.value).toEqual({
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

  test("wait の述語が中断したタスクがあっても元のタスクをすべて走査する", async () => {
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
    expect(seen).toEqual(expect.arrayContaining(["0", "1", "2"]));
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toEqual({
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

  test("includeFuture では走査中に追加された一致タスクも追跡する", async () => {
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
    const waitPromise = queue.wait(
      (task) => {
        if (task.name === "A" && !addedDuringScan) {
          addedDuringScan = true;
          queue.add(() => second.promise, { name: "B" });
        }
        return task.name === "A" || task.name === "B";
      },
      { includeFuture: true },
    );

    // 検証
    expect(addedDuringScan).toBe(true);
    expect(waitPromise.status).toBe("pending");

    first.resolve("A");
    await flushMicrotasks();
    expect(waitPromise.status).toBe("pending");

    second.resolve("B");
    await flushMicrotasks();
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toEqual({
        total: 2,
        aborted: 0,
        rejected: 0,
        fulfilled: 2,
      });
    }
  });

  test("waitAll は includeFuture で空のキューから追加されたタスクまでドレインする", async () => {
    // 準備
    const queue = new NinjaQueue();

    // 実行
    const waitAll = queue.waitAll({ includeFuture: true });
    expect(waitAll.status).toBe("pending");

    // 検証
    const deferred = createDeferred<string>();
    queue.add(() => deferred.promise, { name: "later" });
    await flushMicrotasks();
    expect(waitAll.status).toBe("pending");

    deferred.resolve("done");
    await flushMicrotasks();
    expect(waitAll.status).toBe("fulfilled");
    if (waitAll.status === "fulfilled") {
      expect(waitAll.value).toEqual({
        total: 1,
        aborted: 0,
        rejected: 0,
        fulfilled: 1,
      });
    }
  });

  test("includeFuture の matcher が一致タスクを追加し続けても上限内で wait が返る", async () => {
    // 準備
    const queue = new NinjaQueue({
      autoStart: false,
      maxHistory: 10,
    });
    queue.add(() => "seed", { name: "feedback" });
    const controller = new AbortController();
    const safetyCap = 600;
    let created = 0;

    // 実行
    let thrown: unknown;
    let waitPromise: ReturnType<NinjaQueue["wait"]> | undefined;
    try {
      waitPromise = queue.wait(
        (task) => {
          if (task.name !== "feedback") {
            return false;
          }
          if (created < safetyCap) {
            created += 1;
            queue.add(() => "generated", { name: "feedback" });
          }
          return true;
        },
        {
          signal: controller.signal,
          includeFuture: true,
        },
      );
    } catch (error) {
      thrown = error;
    }

    // 検証
    expect(thrown).toBeUndefined();
    expect(waitPromise).toBeDefined();
    expect(created).toBeGreaterThan(0);
    expect(created).toBeLessThan(500);
    expect(queue.getSnapshot().queuedCount).toBeLessThan(500);
    expect(waitPromise?.status).toBe("pending");

    controller.abort("stop");
    await flushMicrotasks();
    expect(waitPromise?.status).toBe("rejected");
    if (waitPromise?.status === "rejected") {
      expect(waitPromise.reason).toBe("stop");
    }

    queue.clearQueue("cleanup");
    await flushMicrotasks();
    expect(queue.getSnapshot().queuedCount).toBe(0);
  });
});

describe("wait の AbortSignal", () => {
  test("abort 済みの signal を渡すと signal.reason で即座に拒否する", async () => {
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

  test("待機中に signal が abort されると wait だけが拒否され、タスクは継続する", async () => {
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

  test("wait の signal リスナーは待機完了時に解除される", async () => {
    // 準備
    const queue = new NinjaQueue();
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, "addEventListener");
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    const deferred = createDeferred<string>();
    queue.add(() => deferred.promise, { name: "task" });
    await flushMicrotasks();
    const waitPromise = queue.wait("task", { signal: controller.signal });

    // 実行
    deferred.resolve("done");
    await flushMicrotasks();

    // 検証
    expect(waitPromise.status).toBe("fulfilled");
    expect(addListener.mock.calls.length).toBe(1);
    expect(removeListener.mock.calls.length).toBe(1);

    controller.abort("late abort");
    await flushMicrotasks();
    expect(waitPromise.status).toBe("fulfilled");
  });

  test("matcher 内で wait の signal を abort すると即座に拒否し、リスナーも解除される", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const held = createDeferred<string>();
    queue.add(() => held.promise, { name: "held" });
    await flushMicrotasks();
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, "addEventListener");
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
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
    expect(addListener.mock.calls.length).toBe(1);
    expect(removeListener.mock.calls.length).toBe(1);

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

  test("一致 0 件でも matcher 内で signal を abort すると待機は拒否される", async () => {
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

  test("matcher 内で wait の signal を abort すると最初の候補で走査を止める", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const deferreds = ["0", "1", "2"].map((name) => {
      const deferred = createDeferred<string>();
      queue.add(() => deferred.promise, { name });
      return deferred;
    });
    await flushMicrotasks();
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, "addEventListener");
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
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
    expect(addListener.mock.calls.length).toBe(1);
    expect(removeListener.mock.calls.length).toBe(1);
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

  test("hasActiveMatch 中に signal を abort しても後続の matcher 呼び出しや状態変更を起こさない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const tracked = createDeferred<string>();
    const other = createDeferred<string>();
    queue.add(() => tracked.promise, { name: "tracked" });
    queue.add(() => other.promise, { name: "other" });
    await flushMicrotasks();
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, "addEventListener");
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    let armed = false;
    let invocations = 0;
    const waitPromise = queue.wait(
      (task) => {
        if (armed) {
          invocations += 1;
          controller.abort("stop");
        }
        return task.name === "tracked";
      },
      {
        signal: controller.signal,
        includeFuture: true,
      },
    );
    expect(waitPromise.status).toBe("pending");
    expect(invocations).toBe(0);
    armed = true;

    // 実行
    tracked.resolve("done");
    await flushMicrotasks();

    // 検証
    expect(waitPromise.status).toBe("rejected");
    if (waitPromise.status === "rejected") {
      expect(waitPromise.reason).toBe("stop");
    }
    expect(invocations).toBe(1);
    expect(addListener.mock.calls.length).toBe(1);
    expect(removeListener.mock.calls.length).toBe(1);
    expect(findTask(queue, "tracked")?.status).toBe("fulfilled");
    expect(findTask(queue, "other")?.status).toBe("running");

    other.resolve("done");
    await flushMicrotasks();
    expect(invocations).toBe(1);
    expect(waitPromise.status).toBe("rejected");
  });
});

describe("RegExp の lastIndex", () => {
  test("global 正規表現を繰り返し使っても lastIndex を汚染せず一致する", async () => {
    // 準備
    const queue = new NinjaQueue();
    const regex = /^job:/g;
    const first = createDeferred<string>();
    queue.add(() => first.promise, { name: "job:first" });
    await flushMicrotasks();

    // 実行
    const firstWait = queue.wait(regex);
    first.resolve("first");
    await flushMicrotasks();

    // 検証
    expect(firstWait.status).toBe("fulfilled");
    if (firstWait.status === "fulfilled") {
      expect(firstWait.value.total).toBe(1);
    }
    expect(regex.lastIndex).toBe(0);

    const second = createDeferred<string>();
    queue.add(() => second.promise, { name: "job:second" });
    await flushMicrotasks();
    const secondWait = queue.wait(regex);
    second.resolve("second");
    await flushMicrotasks();
    expect(secondWait.status).toBe("fulfilled");
    if (secondWait.status === "fulfilled") {
      expect(secondWait.value.total).toBe(1);
    }
    expect(regex.lastIndex).toBe(0);
  });

  test("sticky 正規表現でも lastIndex を汚染せず一致する", async () => {
    // 準備
    const queue = new NinjaQueue();
    const regex = /^job:/y;
    const deferred = createDeferred<string>();
    queue.add(() => deferred.promise, { name: "job:sticky" });
    await flushMicrotasks();

    // 実行
    const waitPromise = queue.wait(regex);
    deferred.resolve("done");
    await flushMicrotasks();

    // 検証
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value.total).toBe(1);
    }
    expect(regex.lastIndex).toBe(0);
  });

  test("abort で global 正規表現を使っても lastIndex を汚染しない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const regex = /^job:/g;
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    queue.add(() => first.promise, { name: "job:first" });
    queue.add(() => second.promise, { name: "job:second" });
    await flushMicrotasks();

    // 実行
    const firstCount = queue.abort(regex);

    // 検証
    expect(firstCount).toBe(2);
    expect(regex.lastIndex).toBe(0);

    const third = createDeferred<string>();
    queue.add(() => third.promise, { name: "job:third" });
    await flushMicrotasks();
    expect(queue.abort(regex)).toBe(1);
    expect(regex.lastIndex).toBe(0);
  });
});

describe("複合 AbortSignal", () => {
  test("外部 signal・タイムアウト・queue.abort・cancel の理由が context.signal に反映される", async () => {
    // 準備
    vi.useFakeTimers();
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
  });
});

describe("running 中断時のスロット保持", () => {
  test("中断済み running タスクの wait はスロット解放前に解決し、後続は解放後に開始する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const running = createDeferred<string>();
    const queued = createDeferred<string>();
    const runningPromise = queue.add(() => running.promise, { name: "running" });
    await flushMicrotasks();
    const queuedFn = vi.fn(() => queued.promise);
    queue.add(queuedFn, { name: "queued" });
    await flushMicrotasks();
    const waitPromise = queue.wait("running");

    // 実行
    queue.abort("running");
    await flushMicrotasks();

    // 検証
    expect(runningPromise.status).toBe("rejected");
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toEqual({
        total: 1,
        aborted: 1,
        rejected: 0,
        fulfilled: 0,
      });
    }
    expect(findTask(queue, "running")?.status).toBe("aborted");
    expect(queue.getSnapshot().runningCount).toBe(1);
    expect(queuedFn).not.toHaveBeenCalled();

    running.resolve("late");
    await flushMicrotasks();
    expect(queue.getSnapshot().runningCount).toBe(1);
    expect(queuedFn).toHaveBeenCalledTimes(1);

    queued.resolve("done");
    await flushMicrotasks();
    expect(queue.getSnapshot().runningCount).toBe(0);
  });
});

describe("reentrant な一括中断", () => {
  test("task:fulfilled リスナーからの clearQueue は queued タスクを実行しない", async () => {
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
    expect(started).toEqual([]);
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

  test("task:settled リスナーからの clearQueue も queued タスクを実行しない", async () => {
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
    expect(started).toEqual([]);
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

  test("task:fulfilled リスナーからの abort は queued タスクを実行しない", async () => {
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
    expect(started).toEqual([]);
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

  test("task:fulfilled リスナーからの abortAll は queued タスクを実行しない", async () => {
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
    expect(started).toEqual([]);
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
  test("wait の述語が投げた例外は同期的に伝播する", async () => {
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

  test("abort の述語が投げた例外は同期的に伝播する", async () => {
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

describe("背景 matcher の例外ポリシー", () => {
  test("includeFuture 待機中の追加で述語が投げても add は失敗せず、そのタスクを集計しない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const ok = createDeferred<string>();
    queue.add(() => ok.promise, { name: "ok" });
    await flushMicrotasks();
    const failure = new Error("background matcher failure");
    const waitPromise = queue.wait(
      (task) => {
        if (task.name === "boom") {
          throw failure;
        }
        return task.name === "ok" || task.name === "ok2";
      },
      { includeFuture: true },
    );
    expect(waitPromise.status).toBe("pending");
    const boom = createDeferred<string>();
    const boomPromise = queue.add(() => boom.promise, { name: "boom" });
    await flushMicrotasks();

    // 実行
    const ok2 = createDeferred<string>();
    queue.add(() => ok2.promise, { name: "ok2" });
    await flushMicrotasks();
    ok.resolve("ok");
    ok2.resolve("ok2");
    await flushMicrotasks();

    // 検証
    expect(boomPromise.status).toBe("pending");
    expect(findTask(queue, "boom")?.status).toBe("running");
    expect(waitPromise.status).toBe("fulfilled");
    if (waitPromise.status === "fulfilled") {
      expect(waitPromise.value).toEqual({
        total: 2,
        aborted: 0,
        rejected: 0,
        fulfilled: 2,
      });
    }

    boom.resolve("boom");
    await flushMicrotasks();
    expect(boomPromise.status).toBe("fulfilled");
  });
});
