import { vi, test, expect, describe, afterEach } from "vite-plus/test";

import {
  NinjaQueue,
  NinjaQueueError,
  TaskAbortedError,
  TaskIgnoredError,
  TaskTimeoutError,
} from "../src/index.js";

type Queue = NinjaQueue;
type Snapshot = ReturnType<Queue["getSnapshot"]>;
type Task = Snapshot["tasks"][number];

type Deferred<T> = {
  reject: (reason?: unknown) => void;
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
};

type Settled<T> = { value: T; status: "fulfilled" } | { reason: unknown; status: "rejected" };

type RecordedTaskEvent = {
  task: Task;
  event: string;
};

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {
    reject,
    promise,
    resolve,
  };
}

async function settle<T>(thenable: PromiseLike<T>): Promise<Settled<T>> {
  try {
    return {
      value: await thenable,
      status: "fulfilled",
    };
  } catch (error) {
    return {
      reason: error,
      status: "rejected",
    };
  }
}

async function flushMicrotasks(times = 20): Promise<void> {
  for (let index = 0; index < times; index++) {
    await Promise.resolve();
  }
}

function nextIdle(queue: Queue): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = queue.on("idle", () => {
      unsubscribe();
      resolve();
    });
  });
}

function nextStart(queue: Queue, name: string): Promise<Task> {
  return new Promise((resolve) => {
    const unsubscribe = queue.on("task:start", (task) => {
      if (task.name === name) {
        unsubscribe();
        resolve(task);
      }
    });
  });
}

afterEach(() => {
  vi.useRealTimers();
});

function throwListenerError(): never {
  throw new Error("listener failure");
}

function recordLifecycle(queue: Queue) {
  const events: string[] = [];
  const unsubscribers = [
    queue.on("task:queued", (task) => {
      events.push(`task:queued:${task.status}:${task.name ?? ""}`);
    }),
    queue.on("task:start", (task) => {
      events.push(`task:start:${task.status}:${task.name ?? ""}`);
    }),
    queue.on("task:fulfilled", (task) => {
      events.push(`task:fulfilled:${task.status}:${task.name ?? ""}`);
    }),
    queue.on("task:rejected", (task) => {
      events.push(`task:rejected:${task.status}:${task.name ?? ""}`);
    }),
    queue.on("task:aborted", (task) => {
      events.push(`task:aborted:${task.status}:${task.name ?? ""}`);
    }),
    queue.on("task:settled", (task) => {
      events.push(`task:settled:${task.status}:${task.name ?? ""}`);
    }),
    queue.on("idle", () => {
      events.push("idle");
    }),
  ];

  return {
    stop() {
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    },
    events,
  };
}

describe("公開 API とエラークラス", () => {
  test("エラークラスの継承関係・名前・フィールドが公開されている", () => {
    // 実行
    const base = new NinjaQueueError("base error");
    const aborted = new TaskAbortedError();
    const timeout = new TaskTimeoutError(2500);
    const ignored = new TaskIgnoredError("sync:profile");

    // 検証
    expect(typeof NinjaQueue).toBe("function");
    expect(base).toBeInstanceOf(Error);
    expect(base.name).toBe("NinjaQueueError");
    expect(base.message).toBe("base error");
    expect(aborted).toBeInstanceOf(NinjaQueueError);
    expect(aborted.name).toBe("TaskAbortedError");
    expect(aborted.message).toBe("Task was aborted");
    expect(timeout).toBeInstanceOf(NinjaQueueError);
    expect(timeout.name).toBe("TaskTimeoutError");
    expect(timeout.timeoutMs).toBe(2500);
    expect(timeout.message).toBe("Task timed out after 2500ms");
    expect(ignored).toBeInstanceOf(NinjaQueueError);
    expect(ignored.name).toBe("TaskIgnoredError");
    expect(ignored.taskName).toBe("sync:profile");
    expect(ignored.message).toContain("sync:profile");
  });

  test("エラークラスは ErrorOptions の cause を保持する", () => {
    // 準備
    const cause = new Error("root cause");

    // 実行
    const base = new NinjaQueueError("base", { cause });
    const aborted = new TaskAbortedError("custom abort", { cause });

    // 検証
    expect(base.cause).toBe(cause);
    expect(aborted.cause).toBe(cause);
    expect(aborted.message).toBe("custom abort");
  });
});

describe("add の基本動作", () => {
  test("タスクが正常に完了し、コンテキストとタイムスタンプが記録される", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    let context: { id: string; name?: string; signal: AbortSignal } | undefined;
    let fulfilledValue: unknown;

    queue.on("task:fulfilled", (_task, value) => {
      fulfilledValue = value;
    });

    // 実行
    const promise = queue.add(
      (taskContext) => {
        context = taskContext;
        return 42;
      },
      { name: "work" },
    );
    const outcome = await settle(promise);

    // 検証
    expect(typeof promise.cancel).toBe("function");
    expect(outcome).toStrictEqual({
      value: 42,
      status: "fulfilled",
    });
    expect(fulfilledValue).toBe(42);
    expect(context?.name).toBe("work");
    expect(context?.id).toBeTypeOf("string");
    expect(context?.signal).toBeInstanceOf(AbortSignal);

    const task = queue.getSnapshot().tasks[0];
    expect(task).toBeDefined();
    expect(task?.id).toBe(context?.id);
    expect(task?.name).toBe("work");
    expect(task?.status).toBe("fulfilled");
    expect(task?.priority).toBe(0);
    expect(task?.createdAt).toBeTypeOf("number");
    expect(task?.startedAt).toBeTypeOf("number");
    expect(task?.finishedAt).toBeTypeOf("number");
    expect(task?.startedAt).toBeGreaterThanOrEqual(task?.createdAt ?? 0);
    expect(task?.finishedAt).toBeGreaterThanOrEqual(task?.startedAt ?? 0);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("タスクが同期的に例外を投げると rejected 状態で終了する", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    const error = new Error("boom");
    let rejectedReason: unknown;

    queue.on("task:rejected", (_task, reason) => {
      rejectedReason = reason;
    });

    // 実行
    const outcome = await settle(
      queue.add(
        () => {
          throw error;
        },
        { name: "fail" },
      ),
    );

    // 検証
    expect(outcome).toStrictEqual({
      reason: error,
      status: "rejected",
    });
    expect(rejectedReason).toBe(error);
    const task = queue.getSnapshot().tasks[0];
    expect(task?.status).toBe("rejected");
    expect(task?.finishedAt).toBeTypeOf("number");
  });

  test("タスク ID は複数のキューインスタンス間でも一意になる", async () => {
    // 準備
    const firstQueue = new NinjaQueue();
    const secondQueue = new NinjaQueue();
    const ids: string[] = [];

    // 実行
    const tasks = [
      firstQueue.add((context) => {
        ids.push(context.id);
      }),
      firstQueue.add((context) => {
        ids.push(context.id);
      }),
      secondQueue.add((context) => {
        ids.push(context.id);
      }),
      secondQueue.add((context) => {
        ids.push(context.id);
      }),
    ];
    await Promise.all(tasks);

    // 検証
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
  });

  test("name を省略した場合はコンテキストとスナップショットで undefined になる", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    let receivedName: string | undefined = "not-called";

    // 実行
    await queue.add((context) => {
      receivedName = context.name;
    });

    // 検証
    expect(receivedName).toBeUndefined();
    expect(queue.getSnapshot().tasks[0]?.name).toBeUndefined();
  });
});

describe("コンストラクタとオプションの検証", () => {
  test("オプション省略時の既定値が公開される", () => {
    // 実行
    const snapshot = new NinjaQueue().getSnapshot();

    // 検証
    expect(snapshot.concurrency).toBe(Infinity);
    expect(snapshot.isPaused).toBe(false);
    expect(snapshot.isIdle).toBe(true);
    expect(snapshot.queuedCount).toBe(0);
    expect(snapshot.runningCount).toBe(0);
    expect(snapshot.tasks).toStrictEqual([]);
  });

  test("concurrency に Infinity を指定できる", () => {
    // 実行
    const queue = new NinjaQueue({ concurrency: Infinity });

    // 検証
    expect(queue.getSnapshot().concurrency).toBe(Infinity);
  });

  for (const concurrency of [0, -1, 1.5, Number.NaN, Number.NEGATIVE_INFINITY]) {
    test(`concurrency に ${String(concurrency)} を指定すると RangeError を投げる`, () => {
      // 実行と検証
      expect(() => new NinjaQueue({ concurrency })).toThrow(RangeError);
    });
  }

  for (const maxHistory of [-1, 0.5, Number.NaN, Infinity]) {
    test(`maxHistory に ${String(maxHistory)} を指定すると RangeError を投げる`, () => {
      // 実行と検証
      expect(() => new NinjaQueue({ maxHistory })).toThrow(RangeError);
    });
  }

  for (const defaultTimeoutMs of [-1, Number.NaN, Infinity]) {
    test(`defaultTimeoutMs に ${String(defaultTimeoutMs)} を指定すると RangeError を投げる`, () => {
      // 実行と検証
      expect(() => new NinjaQueue({ defaultTimeoutMs })).toThrow(RangeError);
    });
  }

  for (const defaultConflictPolicy of ["queue", "skip", "", 1, null, true]) {
    test(`defaultConflictPolicy に ${String(defaultConflictPolicy)} を指定すると RangeError を投げる`, () => {
      // 実行と検証
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- 実行時の検証対象として不正値を渡します。
      const options = { defaultConflictPolicy: defaultConflictPolicy as never };

      expect(() => new NinjaQueue(options)).toThrow(RangeError);
    });
  }

  for (const timeoutMs of [-1, Number.NaN, Infinity]) {
    test(`add の timeoutMs に ${String(timeoutMs)} を指定すると RangeError を投げる`, () => {
      // 準備
      const queue = new NinjaQueue();

      // 実行と検証
      expect(() => queue.add(() => 1, { timeoutMs })).toThrow(RangeError);
    });
  }
});

describe("ライフサイクルイベント", () => {
  test("完了時は queued -> start -> fulfilled -> settled -> idle の順に通知する", async () => {
    // 準備
    const queue = new NinjaQueue();
    const recorder = recordLifecycle(queue);
    const idle = nextIdle(queue);

    // 実行
    const outcome = await settle(queue.add(() => "value", { name: "work" }));
    await idle;

    // 検証
    expect(outcome).toStrictEqual({
      value: "value",
      status: "fulfilled",
    });
    expect(recorder.events).toStrictEqual([
      "task:queued:queued:work",
      "task:start:running:work",
      "task:fulfilled:fulfilled:work",
      "task:settled:fulfilled:work",
      "idle",
    ]);
    recorder.stop();
  });

  test("拒否時は queued -> start -> rejected -> settled -> idle の順に通知する", async () => {
    // 準備
    const queue = new NinjaQueue();
    const error = new Error("failure");
    const recorder = recordLifecycle(queue);
    const idle = nextIdle(queue);

    // 実行
    const outcome = await settle(
      queue.add(
        async () => {
          throw error;
        },
        { name: "fail" },
      ),
    );
    await idle;

    // 検証
    expect(outcome).toStrictEqual({
      reason: error,
      status: "rejected",
    });
    expect(recorder.events).toStrictEqual([
      "task:queued:queued:fail",
      "task:start:running:fail",
      "task:rejected:rejected:fail",
      "task:settled:rejected:fail",
      "idle",
    ]);
    recorder.stop();
  });

  test("task:settled は終端イベントの後に対応するスナップショットで通知する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const error = new Error("failed");
    const events: RecordedTaskEvent[] = [];
    queue.on("task:fulfilled", (task) => {
      events.push({
        task,
        event: "fulfilled",
      });
    });
    queue.on("task:rejected", (task) => {
      events.push({
        task,
        event: "rejected",
      });
    });
    queue.on("task:aborted", (task) => {
      events.push({
        task,
        event: "aborted",
      });
    });
    queue.on("task:settled", (task) => {
      events.push({
        task,
        event: "settled",
      });
    });

    // 実行
    await queue.add(() => 1, { name: "ok" });
    await settle(
      queue.add(
        async () => {
          throw error;
        },
        { name: "bad" },
      ),
    );

    const gate = deferred();
    const holderStarted = nextStart(queue, "holder");
    const holder = queue.add(() => gate.promise, { name: "holder" });
    await holderStarted;
    const victim = queue.add(() => 2, { name: "victim" });
    const victimOutcome = settle(victim);
    queue.abort("victim", "cancel");

    await victimOutcome;
    gate.resolve();
    await holder;

    // 検証
    for (const name of ["ok", "bad", "victim"]) {
      const terminal = events.find(
        (entry) => entry.task.name === name && entry.event !== "settled",
      );
      const settled = events.find((entry) => entry.task.name === name && entry.event === "settled");

      expect(terminal).toBeDefined();
      expect(settled).toBeDefined();
      expect(settled?.task.id).toBe(terminal?.task.id);
      expect(settled?.task.status).toBe(terminal?.task.status);
      expect(events.indexOf(settled!)).toBeGreaterThan(events.indexOf(terminal!));
    }

    expect(
      events.find((entry) => entry.task.name === "ok" && entry.event !== "settled")?.event,
    ).toBe("fulfilled");
    expect(
      events.find((entry) => entry.task.name === "bad" && entry.event !== "settled")?.event,
    ).toBe("rejected");
    expect(
      events.find((entry) => entry.task.name === "victim" && entry.event !== "settled")?.event,
    ).toBe("aborted");
  });

  test("task:start 購読者が開始直後のタスクを中断しても関数は実行されない", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
    });
    const taskFunction = vi.fn(() => 1);
    const nextFunction = vi.fn(() => 2);
    let aborted = false;
    queue.on("task:start", (task) => {
      if (task.name === "victim" && !aborted) {
        aborted = true;
        queue.abort("victim", "reentrant");
      }
    });

    // 実行
    const victim = queue.add(taskFunction, { name: "victim" });
    const victimOutcome = settle(victim);
    const snapshotAfterAbort = queue.getSnapshot();
    const next = queue.add(nextFunction, { name: "next" });
    const [victimResult, nextResult] = await Promise.all([victimOutcome, settle(next)]);

    // 検証
    expect(aborted).toBe(true);
    expect(taskFunction).not.toHaveBeenCalled();
    expect(victimResult).toStrictEqual({
      reason: "reentrant",
      status: "rejected",
    });
    expect(nextResult).toStrictEqual({
      value: 2,
      status: "fulfilled",
    });
    expect(nextFunction).toHaveBeenCalledTimes(1);
    expect(snapshotAfterAbort.runningCount).toBe(0);
    expect(snapshotAfterAbort.tasks.find((task) => task.name === "victim")?.status).toBe("aborted");
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      queuedCount: 0,
      runningCount: 0,
    });
    expect(queue.getSnapshot().tasks.find((task) => task.name === "victim")?.status).toBe(
      "aborted",
    );
  });

  test("task:start で中断されたタスクのタイマーは後からタイムアウトを発生させない", async () => {
    // 準備
    vi.useFakeTimers();
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
    });
    const taskFunction = vi.fn(() => 1);
    const nextFunction = vi.fn(() => 2);
    let abortedCalls = 0;
    queue.on("task:aborted", (task) => {
      if (task.name === "victim") {
        abortedCalls++;
      }
    });
    queue.on("task:start", (task) => {
      if (task.name === "victim") {
        queue.abort("victim", "start-abort");
      }
    });

    // 実行
    const victim = queue.add(taskFunction, {
      name: "victim",
      timeoutMs: 1000,
    });
    const victimOutcome = settle(victim);
    const next = queue.add(nextFunction, { name: "next" });
    const [victimResult, nextResult] = await Promise.all([victimOutcome, settle(next)]);
    const settledSnapshot = queue.getSnapshot();
    await vi.advanceTimersByTimeAsync(1500);

    // 検証
    expect(taskFunction).not.toHaveBeenCalled();
    expect(victimResult).toStrictEqual({
      reason: "start-abort",
      status: "rejected",
    });
    expect(nextFunction).toHaveBeenCalledTimes(1);
    expect(nextResult).toStrictEqual({
      value: 2,
      status: "fulfilled",
    });
    expect(settledSnapshot).toMatchObject({
      isIdle: true,
      queuedCount: 0,
      runningCount: 0,
    });
    expect(queue.getSnapshot()).toBe(settledSnapshot);
    expect(abortedCalls).toBe(1);
  });

  test("並列枠が埋まっている間は queued のみ通知し、開始後に start を通知する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
    });
    const gate = deferred();
    const blockerStarted = nextStart(queue, "blocker");
    const blocker = queue.add(() => gate.promise, { name: "blocker" });
    await blockerStarted;

    const recorder = recordLifecycle(queue);
    const delayed = queue.add(() => "done", { name: "delayed" });

    // 実行
    await flushMicrotasks();

    // 検証
    expect(recorder.events).toStrictEqual(["task:queued:queued:delayed"]);
    const queuedTask = queue.getSnapshot().tasks.find((task) => task.name === "delayed");
    expect(queuedTask?.status).toBe("queued");
    expect(queuedTask?.startedAt).toBeUndefined();
    expect(queuedTask?.createdAt).toBeTypeOf("number");

    const delayedStarted = nextStart(queue, "delayed");
    gate.resolve();
    const startedTask = await delayedStarted;
    expect(startedTask.startedAt).toBeTypeOf("number");
    expect(startedTask.startedAt).toBeGreaterThanOrEqual(startedTask.createdAt);
    await settle(delayed);
    await blocker;

    expect(recorder.events.filter((event) => event.endsWith(":delayed"))).toStrictEqual([
      "task:queued:queued:delayed",
      "task:start:running:delayed",
      "task:fulfilled:fulfilled:delayed",
      "task:settled:fulfilled:delayed",
    ]);
    recorder.stop();
  });

  test("イベント解除関数は冪等で、複数の購読者すべてに通知する", async () => {
    // 準備
    const queue = new NinjaQueue();
    let firstCalls = 0;
    let secondCalls = 0;
    const unsubscribeFirst = queue.on("task:queued", () => {
      firstCalls++;
    });
    const unsubscribeSecond = queue.on("task:queued", () => {
      secondCalls++;
    });

    // 実行と検証
    await queue.add(() => 1);
    expect(firstCalls).toBe(1);
    expect(secondCalls).toBe(1);

    unsubscribeFirst();
    unsubscribeFirst();
    await queue.add(() => 2);
    expect(firstCalls).toBe(1);
    expect(secondCalls).toBe(2);

    unsubscribeSecond();
    unsubscribeSecond();
    await queue.add(() => 3);
    expect(firstCalls).toBe(1);
    expect(secondCalls).toBe(2);
  });

  test("登録時点で中断済みの signal ではタスクを実行せずイベントも通知しない", async () => {
    // 準備
    const queue = new NinjaQueue();
    const controller = new AbortController();
    const reason = new Error("already aborted");
    controller.abort(reason);
    const taskFunction = vi.fn(() => 1);
    const recorder = recordLifecycle(queue);

    // 実行
    const outcome = await settle(
      queue.add(taskFunction, {
        name: "pre",
        signal: controller.signal,
      }),
    );
    await flushMicrotasks();

    // 検証
    expect(outcome).toStrictEqual({
      reason,
      status: "rejected",
    });
    expect(taskFunction).not.toHaveBeenCalled();
    expect(recorder.events).toStrictEqual([]);
    expect(queue.getSnapshot().isIdle).toBe(true);
    recorder.stop();
  });
});

describe("subscribe とスナップショット", () => {
  test("状態が変化しない間は同一のスナップショット参照を返す", async () => {
    // 準備
    const queue = new NinjaQueue();
    const initial = queue.getSnapshot();

    // 実行と検証
    expect(queue.getSnapshot()).toBe(initial);

    const gate = deferred();
    const started = nextStart(queue, "work");
    const promise = queue.add(() => gate.promise, { name: "work" });
    await started;

    const running = queue.getSnapshot();
    expect(running).not.toBe(initial);
    expect(queue.getSnapshot()).toBe(running);
    expect(running.runningCount).toBe(1);

    gate.resolve();
    await promise;

    const settled = queue.getSnapshot();
    expect(settled).not.toBe(running);
    expect(queue.getSnapshot()).toBe(settled);
    expect(settled.isIdle).toBe(true);
  });

  test("subscribe は状態変化時のみ通知し、解除後は通知しない", async () => {
    // 準備
    const queue = new NinjaQueue();
    const snapshots: Snapshot[] = [];
    const unsubscribe = queue.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });

    // 実行と検証
    expect(snapshots).toStrictEqual([]);

    const firstIdle = nextIdle(queue);
    await queue.add(() => 1, { name: "first" });
    await firstIdle;

    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.at(-1)?.isIdle).toBe(true);

    const settledCount = snapshots.length;
    queue.pause();
    expect(snapshots).toHaveLength(settledCount + 1);
    queue.pause();
    expect(snapshots).toHaveLength(settledCount + 1);
    queue.resume();
    expect(snapshots).toHaveLength(settledCount + 2);
    queue.resume();
    expect(snapshots).toHaveLength(settledCount + 2);
    queue.setConcurrency(queue.getSnapshot().concurrency);
    expect(snapshots).toHaveLength(settledCount + 2);

    const countBeforeUnsubscribe = snapshots.length;
    unsubscribe();
    unsubscribe();

    const secondIdle = nextIdle(queue);
    await queue.add(() => 2, { name: "second" });
    await secondIdle;

    expect(snapshots).toHaveLength(countBeforeUnsubscribe);
  });

  test("購読者の通知中に状態が変わっても全購読者が最新スナップショットで終わる", () => {
    // 準備
    const queue = new NinjaQueue();
    const first: Snapshot[] = [];
    const second: Snapshot[] = [];
    let mutated = false;
    queue.subscribe((snapshot) => {
      first.push(snapshot);
      if (!mutated) {
        mutated = true;
        queue.pause();
      }
    });
    queue.subscribe((snapshot) => {
      second.push(snapshot);
    });

    // 実行
    queue.setConcurrency(2);

    // 検証
    expect(mutated).toBe(true);
    expect(queue.getSnapshot().isPaused).toBe(true);
    expect(first.at(-1)).toBe(queue.getSnapshot());
    expect(second.at(-1)).toBe(queue.getSnapshot());
    expect(second.at(-1)?.isPaused).toBe(true);
  });

  test("購読者の通知中にタスクを追加しても最新スナップショットと件数が一致する", () => {
    // 準備
    const queue = new NinjaQueue({ autoStart: false });
    const first: Snapshot[] = [];
    const second: Snapshot[] = [];
    let injected = false;
    queue.subscribe((snapshot) => {
      first.push(snapshot);
      if (!injected) {
        injected = true;
        queue.add(() => 1, { name: "injected" });
      }
    });
    queue.subscribe((snapshot) => {
      second.push(snapshot);
    });

    // 実行
    queue.setConcurrency(2);
    const snapshot = queue.getSnapshot();

    // 検証
    expect(injected).toBe(true);
    expect(snapshot.queuedCount).toBe(1);
    expect(snapshot.runningCount).toBe(0);
    expect(snapshot.tasks.map((task) => task.name)).toStrictEqual(["injected"]);
    expect(first.at(-1)).toBe(snapshot);
    expect(second.at(-1)).toBe(snapshot);
  });

  test("購読者が通知のたびにタスクを追加しても publish は有限回で打ち切る", () => {
    // 準備
    const queue = new NinjaQueue({ autoStart: false });
    const snapshots: Snapshot[] = [];
    let calls = 0;
    const unsubscribe = queue.subscribe((snapshot) => {
      calls++;
      snapshots.push(snapshot);
      queue.add(() => 0);
    });

    // 実行
    queue.setConcurrency(2);
    const snapshot = queue.getSnapshot();

    // 検証
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(1000);
    expect(snapshot.queuedCount).toBeGreaterThan(0);
    expect(snapshot.queuedCount).toBeLessThan(1000);
    expect(snapshot.queuedCount).toBe(
      snapshot.tasks.filter((task) => task.status === "queued").length,
    );
    unsubscribe();
    expect(queue.clearQueue()).toBe(snapshot.queuedCount);
  });

  test("購読者が追加するタスク数を固定すれば最終スナップショットが全購読者に一致する", () => {
    // 準備
    const queue = new NinjaQueue({ autoStart: false });
    const first: Snapshot[] = [];
    const second: Snapshot[] = [];
    let added = 0;
    queue.subscribe((snapshot) => {
      first.push(snapshot);
      if (added < 3) {
        added++;
        queue.add(() => added, { name: `injected-${added}` });
      }
    });
    queue.subscribe((snapshot) => {
      second.push(snapshot);
    });

    // 実行
    queue.setConcurrency(2);
    const snapshot = queue.getSnapshot();

    // 検証
    expect(added).toBe(3);
    expect(new Set(first).size).toBe(first.length);
    expect(new Set(second).size).toBe(second.length);
    expect(first.at(-1)).toBe(snapshot);
    expect(second.at(-1)).toBe(snapshot);
    expect(snapshot.queuedCount).toBe(3);
    expect(snapshot.runningCount).toBe(0);
    expect(snapshot.tasks.map((task) => task.name)).toStrictEqual([
      "injected-1",
      "injected-2",
      "injected-3",
    ]);
  });

  test("task:queued 内で中断しても購読者へ同一スナップショットを重複通知しない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    const snapshots: Snapshot[] = [];
    queue.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });
    queue.on("task:queued", (task) => {
      if (task.name === "victim") {
        queue.abort("victim", "queued-abort");
      }
    });

    // 実行
    const outcome = await settle(queue.add(() => 1, { name: "victim" }));

    // 検証
    expect(outcome).toStrictEqual({
      reason: "queued-abort",
      status: "rejected",
    });
    expect(new Set(snapshots).size).toBe(snapshots.length);
    expect(snapshots.at(-1)).toBe(queue.getSnapshot());
    expect(queue.getSnapshot().tasks.find((task) => task.name === "victim")?.status).toBe(
      "aborted",
    );
  });

  test("task:start 内で中断しても購読者へ同一スナップショットを重複通知しない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    const snapshots: Snapshot[] = [];
    const taskFunction = vi.fn(() => 1);
    queue.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });
    queue.on("task:start", (task) => {
      if (task.name === "victim") {
        queue.abort("victim", "start-abort");
      }
    });

    // 実行
    const victim = queue.add(taskFunction, { name: "victim" });
    const victimOutcome = settle(victim);
    const next = queue.add(() => 2, { name: "next" });
    const [victimResult, nextResult] = await Promise.all([victimOutcome, settle(next)]);

    // 検証
    expect(taskFunction).not.toHaveBeenCalled();
    expect(victimResult).toStrictEqual({
      reason: "start-abort",
      status: "rejected",
    });
    expect(nextResult).toStrictEqual({
      value: 2,
      status: "fulfilled",
    });
    expect(new Set(snapshots).size).toBe(snapshots.length);
    expect(snapshots.at(-1)).toBe(queue.getSnapshot());
    expect(queue.getSnapshot().runningCount).toBe(0);
    expect(queue.getSnapshot().tasks.find((task) => task.name === "victim")?.status).toBe(
      "aborted",
    );
  });

  test("task:fulfilled 内で別タスクを中断しても未変更スナップショットを重複通知しない", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 2,
    });
    const gate = deferred();
    const snapshots: Snapshot[] = [];
    const secondFunction = vi.fn(async () => {
      await gate.promise;
      return "b";
    });
    queue.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });
    queue.on("task:fulfilled", (task) => {
      if (task.name === "a") {
        queue.abort("b", "nested-abort");
      }
    });

    // 実行
    const second = queue.add(secondFunction, { name: "b" });
    const secondOutcome = settle(second);
    const firstOutcome = await settle(queue.add(() => "a", { name: "a" }));
    const secondResult = await secondOutcome;

    gate.resolve();
    await flushMicrotasks();
    const finalSnapshot = queue.getSnapshot();

    // 検証
    expect(firstOutcome).toStrictEqual({
      value: "a",
      status: "fulfilled",
    });
    expect(secondResult).toStrictEqual({
      reason: "nested-abort",
      status: "rejected",
    });
    expect(secondFunction).toHaveBeenCalledTimes(1);
    expect(new Set(snapshots).size).toBe(snapshots.length);
    expect(snapshots.at(-1)).toBe(finalSnapshot);
    expect(finalSnapshot).toMatchObject({
      isIdle: true,
      queuedCount: 0,
      runningCount: 0,
    });
    expect(finalSnapshot.tasks.find((task) => task.name === "b")?.status).toBe("aborted");
  });

  test("pause・resume の重複呼び出しと同値の setConcurrency はスナップショットを変更しない", () => {
    // 準備
    const queue = new NinjaQueue();
    queue.pause();
    const paused = queue.getSnapshot();

    // 実行と検証
    queue.pause();
    expect(queue.getSnapshot()).toBe(paused);

    queue.resume();
    const resumed = queue.getSnapshot();
    queue.resume();
    expect(queue.getSnapshot()).toBe(resumed);

    queue.setConcurrency(resumed.concurrency);
    expect(queue.getSnapshot()).toBe(resumed);
  });

  test("中断対象のない操作と終端状態への操作はスナップショットを変更しない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    const idle = queue.getSnapshot();

    // 実行と検証
    expect(queue.abort("missing")).toBe(0);
    expect(queue.abortAll()).toBe(0);
    expect(queue.clearQueue()).toBe(0);
    expect(queue.getSnapshot()).toBe(idle);

    const promise = queue.add(() => 1, { name: "done" });
    await promise;
    const terminal = queue.getSnapshot();
    promise.cancel("late");
    await flushMicrotasks();
    expect(queue.getSnapshot()).toBe(terminal);

    const controller = new AbortController();
    controller.abort(new Error("pre-aborted"));
    const preAborted = queue.add(() => 2, {
      name: "pre",
      signal: controller.signal,
    });
    await settle(preAborted);
    expect(queue.getSnapshot()).toBe(terminal);
  });

  test("conflictPolicy: ignore で登録を見送ってもスナップショットは変化しない", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
      defaultConflictPolicy: "ignore",
    });
    const gate = deferred();
    const runningStarted = nextStart(queue, "same");
    const running = queue.add(() => gate.promise, { name: "same" });
    await runningStarted;
    const before = queue.getSnapshot();

    // 実行
    const ignored = queue.add(() => 2, { name: "same" });
    const outcome = await settle(ignored);

    // 検証
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") {
      expect(outcome.reason).toBeInstanceOf(TaskIgnoredError);
    }
    expect(queue.getSnapshot()).toBe(before);

    gate.resolve();
    await running;
  });

  test("subscribe と on は同じ関数の重複登録を 1 回にまとめる", async () => {
    // 準備
    const queue = new NinjaQueue();
    let subscribeCalls = 0;
    let otherSubscribeCalls = 0;
    const listener = () => {
      subscribeCalls++;
    };
    const otherListener = () => {
      otherSubscribeCalls++;
    };
    const unsubscribe = queue.subscribe(listener);
    queue.subscribe(listener);
    const unsubscribeOther = queue.subscribe(otherListener);

    // 実行と検証
    queue.pause();
    expect(subscribeCalls).toBe(1);
    expect(otherSubscribeCalls).toBe(1);

    unsubscribe();
    queue.resume();
    expect(subscribeCalls).toBe(1);
    expect(otherSubscribeCalls).toBe(2);

    let eventCalls = 0;
    let otherEventCalls = 0;
    const eventListener = () => {
      eventCalls++;
    };
    const otherEventListener = () => {
      otherEventCalls++;
    };
    const unsubscribeEvent = queue.on("task:queued", eventListener);
    queue.on("task:queued", eventListener);
    const unsubscribeOtherEvent = queue.on("task:queued", otherEventListener);

    await queue.add(() => 1, { name: "one" });
    expect(eventCalls).toBe(1);
    expect(otherEventCalls).toBe(1);

    unsubscribeEvent();
    await queue.add(() => 2, { name: "two" });
    expect(eventCalls).toBe(1);
    expect(otherEventCalls).toBe(2);

    unsubscribeOther();
    unsubscribeOtherEvent();
  });

  test("複数の購読者は同じスナップショット参照を受け取る", async () => {
    // 準備
    const queue = new NinjaQueue();
    const first: Snapshot[] = [];
    const second: Snapshot[] = [];
    const unsubscribeFirst = queue.subscribe((snapshot) => {
      first.push(snapshot);
    });
    const unsubscribeSecond = queue.subscribe((snapshot) => {
      second.push(snapshot);
    });

    // 実行
    const idle = nextIdle(queue);
    await queue.add(() => 1);
    await idle;

    // 検証
    expect(first.length).toBeGreaterThan(0);
    expect(second).toHaveLength(first.length);
    expect(first[0]).toBe(second[0]);
    expect(first.at(-1)).toBe(second.at(-1));

    unsubscribeFirst();
    unsubscribeFirst();

    const nextIdleEvent = nextIdle(queue);
    await queue.add(() => 2);
    await nextIdleEvent;

    expect(first.length).toBeLessThan(second.length);
    unsubscribeSecond();
  });

  test("スナップショットのタスク一覧は登録順のアクティブタスクを保持する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
    });
    const gate = deferred();
    const blockerStarted = nextStart(queue, "first");
    const first = queue.add(() => gate.promise, { name: "first" });
    await blockerStarted;

    // 実行
    const second = queue.add(() => 2, { name: "second" });
    const third = queue.add(() => 3, { name: "third" });
    const queuedNames = queue
      .getSnapshot()
      .tasks.filter((task) => task.status === "queued")
      .map((task) => task.name);

    // 検証
    expect(queuedNames).toStrictEqual(["second", "third"]);

    gate.resolve();
    await first;
    await second;
    await third;
  });
});

describe("maxHistory", () => {
  test("既定値 0 では終端タスクをスナップショットに保持しない", async () => {
    // 準備
    const queue = new NinjaQueue();

    // 実行
    await queue.add(() => 1, { name: "one" });
    await queue.add(() => 2, { name: "two" });

    // 検証
    expect(queue.getSnapshot().tasks).toStrictEqual([]);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("maxHistory 件の新しい終端タスクだけを保持する", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 2 });

    // 実行
    await queue.add(() => 1, { name: "one" });
    await queue.add(() => 2, { name: "two" });
    await queue.add(() => 3, { name: "three" });

    // 検証
    const tasks = queue.getSnapshot().tasks;
    expect(tasks).toHaveLength(2);
    expect(tasks.map((task) => task.name)).toEqual(expect.arrayContaining(["two", "three"]));
    expect(tasks.some((task) => task.name === "one")).toBe(false);
  });

  test("アクティブタスクと履歴の終端タスクを同時に保持し、完了時に履歴を刈り込む", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 2,
      concurrency: 1,
    });
    await queue.add(() => 1, { name: "one" });
    await queue.add(() => 2, { name: "two" });
    await queue.add(() => 3, { name: "three" });

    const gate = deferred();
    const runningStarted = nextStart(queue, "running");
    const running = queue.add(() => gate.promise, { name: "running" });
    await runningStarted;
    const waiting = queue.add(() => 4, { name: "waiting" });

    // 実行
    const tasksWithActive = queue.getSnapshot().tasks;

    // 検証
    expect(tasksWithActive).toHaveLength(4);
    expect(tasksWithActive.map((task) => task.name)).toEqual(
      expect.arrayContaining(["running", "three", "two", "waiting"]),
    );
    expect(tasksWithActive.find((task) => task.name === "running")?.status).toBe("running");
    expect(tasksWithActive.find((task) => task.name === "waiting")?.status).toBe("queued");

    gate.resolve();
    await running;
    await waiting;

    const terminalTasks = queue.getSnapshot().tasks;
    expect(terminalTasks).toHaveLength(2);
    expect(terminalTasks.map((task) => task.name)).toEqual(
      expect.arrayContaining(["running", "waiting"]),
    );
  });

  test("完了順が登録順と異なる場合も新しい完了履歴と登録順を保持する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 2,
      concurrency: 3,
    });
    const gates = [deferred(), deferred(), deferred()];
    const names = ["a", "b", "c"];
    const tasks = gates.map((gate, index) =>
      queue.add(() => gate.promise, { name: names[index]! }),
    );
    await flushMicrotasks();

    // 実行
    gates[2]!.resolve();
    await tasks[2]!;
    gates[1]!.resolve();
    await tasks[1]!;
    gates[0]!.resolve();
    await tasks[0]!;

    // 検証
    const tasksInSnapshot = queue.getSnapshot().tasks;
    expect(tasksInSnapshot.map((task) => task.name)).toStrictEqual(["a", "b"]);
    expect(tasksInSnapshot.map((task) => task.status)).toStrictEqual(["fulfilled", "fulfilled"]);
  });

  test("maxHistory が 0 でもアクティブタスクは保持する", async () => {
    // 準備
    const queue = new NinjaQueue();
    const gate = deferred();
    const runningStarted = nextStart(queue, "running");
    const running = queue.add(() => gate.promise, { name: "running" });
    await runningStarted;

    // 実行
    const waiting = queue.add(() => 2, { name: "waiting" });
    const activeTasks = queue.getSnapshot().tasks;

    // 検証
    expect(activeTasks).toHaveLength(2);
    expect(activeTasks.map((task) => task.name)).toEqual(
      expect.arrayContaining(["running", "waiting"]),
    );

    gate.resolve();
    await running;
    await waiting;
    expect(queue.getSnapshot().tasks).toStrictEqual([]);
  });
});

describe("状態カウントとキュー制御", () => {
  test("runningCount・queuedCount・isIdle・pause/resume が現在の状態を反映する", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    const gate = deferred();
    const runningStarted = nextStart(queue, "running");
    const running = queue.add(() => gate.promise, { name: "running" });
    await runningStarted;
    const queued = queue.add(() => 1, { name: "queued" });

    // 実行と検証
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: false,
      isPaused: false,
      queuedCount: 1,
      runningCount: 1,
    });

    queue.pause();
    expect(queue.getSnapshot().isPaused).toBe(true);

    const blockedFunction = vi.fn(() => 2);
    const blocked = queue.add(blockedFunction, { name: "blocked" });
    await flushMicrotasks();
    expect(blockedFunction).not.toHaveBeenCalled();
    expect(queue.getSnapshot().queuedCount).toBe(2);

    gate.resolve();
    await running;
    await flushMicrotasks();
    expect(blockedFunction).not.toHaveBeenCalled();
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: false,
      isPaused: true,
      queuedCount: 2,
      runningCount: 0,
    });

    queue.resume();
    expect(queue.getSnapshot().isPaused).toBe(false);
    await Promise.all([queued, blocked]);
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      isPaused: false,
      queuedCount: 0,
      runningCount: 0,
    });
  });

  test("autoStart: false では resume までタスクを開始しない", async () => {
    // 準備
    const queue = new NinjaQueue({ autoStart: false });
    const taskFunction = vi.fn(() => "ok");

    // 実行
    const promise = queue.add(taskFunction, { name: "work" });
    await flushMicrotasks();

    // 検証
    expect(taskFunction).not.toHaveBeenCalled();
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: false,
      queuedCount: 1,
      runningCount: 0,
    });

    queue.resume();
    const outcome = await settle(promise);
    expect(outcome).toStrictEqual({
      value: "ok",
      status: "fulfilled",
    });
    expect(taskFunction).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });
});

describe("返却 Promise のキャンセル", () => {
  test("queued タスクを cancel すると関数を実行せず中断理由で拒否する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const gate = deferred();
    const blockerStarted = nextStart(queue, "blocker");
    const blocker = queue.add(() => gate.promise, { name: "blocker" });
    await blockerStarted;

    const taskFunction = vi.fn(() => "never");
    const promise = queue.add(taskFunction, { name: "cancelled" });
    const outcome = settle(promise);
    let abortedReason: unknown;
    queue.on("task:aborted", (task, reason) => {
      if (task.name === "cancelled") {
        abortedReason = reason;
      }
    });

    // 実行
    promise.cancel("stop");
    const result = await outcome;

    // 検証
    expect(result).toStrictEqual({
      reason: "stop",
      status: "rejected",
    });
    expect(taskFunction).not.toHaveBeenCalled();
    expect(abortedReason).toBe("stop");
    const snapshot = queue.getSnapshot();
    expect(snapshot.queuedCount).toBe(0);
    expect(snapshot.tasks.find((task) => task.name === "cancelled")?.status).toBe("aborted");

    gate.resolve();
    await blocker;
    await flushMicrotasks();
    expect(taskFunction).not.toHaveBeenCalled();
  });

  test("running タスクを cancel すると即座に拒否し、枠は関数の settle まで保持する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const gate = deferred();
    const runningStarted = nextStart(queue, "running");
    const promise = queue.add(() => gate.promise, { name: "running" });
    await runningStarted;
    const outcome = settle(promise);

    // 実行
    promise.cancel("stop");
    const result = await outcome;

    // 検証
    expect(result).toStrictEqual({
      reason: "stop",
      status: "rejected",
    });
    let snapshot = queue.getSnapshot();
    expect(snapshot.tasks.find((task) => task.name === "running")?.status).toBe("aborted");
    expect(snapshot.runningCount).toBe(1);
    expect(snapshot.isIdle).toBe(false);

    gate.resolve();
    await flushMicrotasks();

    snapshot = queue.getSnapshot();
    expect(snapshot.tasks.find((task) => task.name === "running")?.status).toBe("aborted");
    expect(snapshot.runningCount).toBe(0);
    expect(snapshot.isIdle).toBe(true);
  });

  test("終端状態に到達した後の cancel は何もしない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    let abortedCalls = 0;
    queue.on("task:aborted", () => {
      abortedCalls++;
    });
    const promise = queue.add(() => 5, { name: "done" });
    expect(await promise).toBe(5);
    const before = queue.getSnapshot();

    // 実行
    promise.cancel("late");
    await flushMicrotasks();

    // 検証
    expect(abortedCalls).toBe(0);
    expect(queue.getSnapshot()).toBe(before);
    expect(queue.getSnapshot().tasks[0]?.status).toBe("fulfilled");
  });
});

describe("中断後の並列枠保持", () => {
  test("maxHistory 0 でも中断済み running の保持枠を runningCount と isIdle に反映する", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    const gate = deferred();
    const firstStarted = nextStart(queue, "first");
    const first = queue.add(() => gate.promise, { name: "first" });
    await firstStarted;
    const secondFunction = vi.fn(() => 2);
    const second = queue.add(secondFunction, { name: "second" });
    const firstOutcome = settle(first);

    // 実行
    queue.abort("first", "held-slot");
    const firstResult = await firstOutcome;
    await flushMicrotasks();

    // 検証
    expect(firstResult).toStrictEqual({
      reason: "held-slot",
      status: "rejected",
    });
    let snapshot = queue.getSnapshot();
    expect(snapshot.tasks.map((task) => task.name)).toStrictEqual(["second"]);
    expect(snapshot.tasks[0]?.status).toBe("queued");
    expect(snapshot.runningCount).toBe(1);
    expect(snapshot.isIdle).toBe(false);
    expect(secondFunction).not.toHaveBeenCalled();

    gate.resolve();
    await second;
    snapshot = queue.getSnapshot();

    expect(secondFunction).toHaveBeenCalledTimes(1);
    expect(snapshot).toMatchObject({
      isIdle: true,
      queuedCount: 0,
      runningCount: 0,
    });
    expect(snapshot.tasks).toStrictEqual([]);
  });
});

describe("安全性", () => {
  test("個別に await しない拒否タスクでも unhandledrejection を発生させない", async () => {
    // 準備
    const unhandled: unknown[] = [];
    const onUnhandled = (event: PromiseRejectionEvent): void => {
      unhandled.push(event.reason);
      event.preventDefault();
    };
    const hasWindow = typeof window !== "undefined";
    if (hasWindow) {
      window.addEventListener("unhandledrejection", onUnhandled);
    }
    const queue = new NinjaQueue({ concurrency: 2 });

    try {
      // 実行
      for (let index = 0; index < 4; index++) {
        void queue.add(async () => {
          throw new Error(`failure-${index}`);
        });
      }
      const summary = await queue.waitAll();
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });

      // 検証
      expect(summary).toStrictEqual({
        total: 4,
        aborted: 0,
        rejected: 4,
        fulfilled: 0,
      });
      expect(unhandled).toStrictEqual([]);
      expect(queue.getSnapshot().isIdle).toBe(true);
    } finally {
      if (hasWindow) {
        window.removeEventListener("unhandledrejection", onUnhandled);
      }
    }
  });

  test("イベント購読者の例外がキューの完了を妨げない", async () => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    const unsubscribers = [
      queue.on("task:queued", throwListenerError),
      queue.on("task:start", throwListenerError),
      queue.on("task:fulfilled", throwListenerError),
      queue.on("task:settled", throwListenerError),
      queue.on("idle", throwListenerError),
    ];
    const unsubscribe = queue.subscribe(throwListenerError);
    const idle = nextIdle(queue);

    // 実行
    const outcome = await settle(queue.add(() => 9, { name: "work" }));
    await idle;

    // 検証
    expect(outcome).toStrictEqual({
      value: 9,
      status: "fulfilled",
    });
    expect(queue.getSnapshot().isIdle).toBe(true);
    expect(queue.getSnapshot().tasks[0]?.status).toBe("fulfilled");

    unsubscribe();
    for (const off of unsubscribers) {
      off();
    }
  });
});
