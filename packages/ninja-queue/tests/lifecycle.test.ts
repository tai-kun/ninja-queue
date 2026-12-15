import { vi, test, describe } from "vite-plus/test";

import { NinjaQueue, QueueClosedError, TaskIgnoredError } from "../src/index.js";
import type { TaskContext, TaskSnapshot, QueueSnapshot } from "../src/index.js";
import { settle, nextIdle, nextStart, createDeferred, flushMicrotasks } from "./helpers.js";

type RecordedTaskEvent = {
  task: TaskSnapshot;
  event: string;
};

function throwListenerError(): never {
  throw new Error("listener failure");
}

/**
 * キューの全ライフサイクルイベントを文字列の履歴として記録します。
 * イベント発火順序とスナップショット状態の遷移を検証するために使用します。
 */
function recordLifecycle(queue: NinjaQueue) {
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

describe("add の基本動作", () => {
  test("タスクが正常に完了し、コンテキストとタイムスタンプが記録される", async ({ expect }) => {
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

  test("タスクが同期的に例外を投げると rejected 状態で終了する", async ({ expect }) => {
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

  test("タスク ID は複数のキューインスタンス間でも一意になる", async ({ expect }) => {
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

  test("name を省略した場合はコンテキストとスナップショットで undefined になる", async ({
    expect,
  }) => {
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

  test.for([null, undefined, 123, "fn", {}])(
    "add に非関数 (%s) を渡すと同期的に TypeError を投げる",
    (invalidFn, { expect }) => {
      // 準備
      const queue = new NinjaQueue();
      const controller = new AbortController();
      controller.abort("pre-aborted");

      // 実行
      const callWithoutSignal = (): void => {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- 実行時のバリデーションを検証するため、意図的に非関数を渡します。
        queue.add(invalidFn as never);
      };
      const callWithPreAbortedSignal = (): void => {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- 実行時のバリデーション順序を検証するため、意図的に非関数を渡します。
        queue.add(invalidFn as never, { signal: controller.signal });
      };

      // 検証
      expect(callWithoutSignal).toThrow(TypeError);
      expect(callWithPreAbortedSignal).toThrow(TypeError);
      expect(queue.getSnapshot().tasks).toStrictEqual([]);
    },
  );
});

describe("コンストラクタとオプションの検証", () => {
  test("オプション省略時の既定値が公開される", ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();

    // 実行
    const snapshot = queue.getSnapshot();

    // 検証
    expect(snapshot).toStrictEqual({
      tasks: [],
      isIdle: true,
      isClosed: false,
      isPaused: false,
      concurrency: Infinity,
      queuedCount: 0,
      runningCount: 0,
    });
  });

  test("concurrency に Infinity を指定できる", ({ expect }) => {
    // 準備
    const options = { concurrency: Infinity };

    // 実行
    const queue = new NinjaQueue(options);

    // 検証
    expect(queue.getSnapshot().concurrency).toBe(Infinity);
  });

  test.for([0, -1, 1.5, Number.NaN, Number.NEGATIVE_INFINITY])(
    "concurrency に %s を指定すると RangeError を投げる",
    (concurrency, { expect }) => {
      // 準備
      const options = { concurrency };

      // 実行
      const act = (): NinjaQueue => new NinjaQueue(options);

      // 検証
      expect(act).toThrow(RangeError);
    },
  );

  test.for([-1, 0.5, Number.NaN, Infinity])(
    "maxHistory に %s を指定すると RangeError を投げる",
    (maxHistory, { expect }) => {
      // 準備
      const options = { maxHistory };

      // 実行
      const act = (): NinjaQueue => new NinjaQueue(options);

      // 検証
      expect(act).toThrow(RangeError);
    },
  );

  test.for([-1, Number.NaN, Infinity])(
    "defaultTimeoutMs に %s を指定すると RangeError を投げる",
    (defaultTimeoutMs, { expect }) => {
      // 準備
      const options = { defaultTimeoutMs };

      // 実行
      const act = (): NinjaQueue => new NinjaQueue(options);

      // 検証
      expect(act).toThrow(RangeError);
    },
  );

  test.for(["queue", "skip", "", 1, null, true])(
    "defaultConflictPolicy に %s を指定すると RangeError を投げる",
    (defaultConflictPolicy, { expect }) => {
      // 準備
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- 実行時の検証対象として不正値を渡します。
      const options = { defaultConflictPolicy: defaultConflictPolicy as never };

      // 実行
      const act = (): NinjaQueue => new NinjaQueue(options);

      // 検証
      expect(act).toThrow(RangeError);
    },
  );

  test.for([-1, Number.NaN, Infinity])(
    "add の timeoutMs に %s を指定すると RangeError を投げる",
    (timeoutMs, { expect }) => {
      // 準備
      const queue = new NinjaQueue();

      // 実行
      const act = (): void => {
        queue.add(() => 1, { timeoutMs });
      };

      // 検証
      expect(act).toThrow(RangeError);
    },
  );

  test.for([Number.NaN, Infinity, -Infinity])(
    "add の priority に %s を指定すると RangeError を投げる",
    (priority, { expect }) => {
      // 準備
      const queue = new NinjaQueue();

      // 実行
      const act = (): void => {
        queue.add(() => 1, { priority });
      };

      // 検証
      expect(act).toThrow(RangeError);
    },
  );
});

describe("ライフサイクルイベント", () => {
  test("完了時は queued -> start -> fulfilled -> settled -> idle の順に通知する", async ({
    expect,
  }) => {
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

  test("拒否時は queued -> start -> rejected -> settled -> idle の順に通知する", async ({
    expect,
  }) => {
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

  test("task:settled は終端イベントと対応する payload・ID・finishedAt の後で通知される", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const error = new Error("failed");
    const abortReason = { code: "abort" };
    const events: RecordedTaskEvent[] = [];
    const startedIds = new Map<string, string>();
    const fulfilledPayloads: [TaskSnapshot, unknown][] = [];
    const rejectedPayloads: [TaskSnapshot, unknown][] = [];
    const abortedPayloads: [TaskSnapshot, unknown][] = [];

    queue.on("task:start", (task) => {
      if (task.name !== undefined) {
        startedIds.set(task.name, task.id);
      }
    });
    queue.on("task:fulfilled", (task, value) => {
      fulfilledPayloads.push([task, value]);
      events.push({
        task,
        event: "fulfilled",
      });
    });
    queue.on("task:rejected", (task, reason) => {
      rejectedPayloads.push([task, reason]);
      events.push({
        task,
        event: "rejected",
      });
    });
    queue.on("task:aborted", (task, reason) => {
      abortedPayloads.push([task, reason]);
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
    await queue.add(() => "success value", { name: "ok" });
    await settle(
      queue.add(
        async () => {
          throw error;
        },
        { name: "bad" },
      ),
    );

    const gate = createDeferred();
    const holderStarted = nextStart(queue, "holder");
    const holder = queue.add(() => gate.promise, { name: "holder" });
    await holderStarted;
    const victim = queue.add(() => 2, { name: "victim" });
    const victimOutcome = settle(victim);
    queue.abort("victim", abortReason);

    await victimOutcome;
    gate.resolve();
    await holder;

    // 検証
    expect(fulfilledPayloads.find(([task]) => task.name === "ok")?.[1]).toBe("success value");
    expect(rejectedPayloads.find(([task]) => task.name === "bad")?.[1]).toBe(error);
    expect(abortedPayloads.find(([task]) => task.name === "victim")?.[1]).toBe(abortReason);

    for (const name of ["ok", "bad", "victim"]) {
      const terminal = events.find(
        (entry) => entry.task.name === name && entry.event !== "settled",
      );
      const settled = events.find((entry) => entry.task.name === name && entry.event === "settled");

      expect(terminal).toBeDefined();
      expect(settled).toBeDefined();
      expect(settled?.task.id).toBe(terminal?.task.id);
      expect(settled?.task.status).toBe(terminal?.task.status);
      expect(settled?.task.finishedAt).toBeTypeOf("number");
      if (name !== "victim") {
        expect(settled?.task.id).toBe(startedIds.get(name));
      }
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

  test("task:start 購読者が開始直後のタスクを中断しても関数は実行されない", async ({ expect }) => {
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

  test("task:start で中断されたタスクのタイマーは後からタイムアウトを発生させない", async ({
    expect,
  }) => {
    // 準備
    vi.useFakeTimers();

    try {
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
    } finally {
      vi.useRealTimers();
    }
  });

  test("並列枠が埋まっている間は queued のみ通知し、開始後に start を通知する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
    });
    const gate = createDeferred();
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

  test("イベント解除関数は冪等で、複数の購読者すべてに通知する", async ({ expect }) => {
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

    // 実行
    await queue.add(() => 1);

    // 検証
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

  test("queued タスクを中断して実行中タスクがドレインすると idle が発火する", async ({
    expect,
  }) => {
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

  test("アイドル状態で task:queued リスナー内から即中断しても idle が発火する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    const idle = vi.fn();
    const fn = vi.fn(() => "never");
    queue.on("idle", idle);
    queue.on("task:queued", (task) => {
      if (task.name === "victim") {
        queue.abort("victim", "immediate-abort");
      }
    });

    // 実行
    const outcome = await settle(queue.add(fn, { name: "victim" }));

    // 検証
    expect(outcome).toStrictEqual({
      reason: "immediate-abort",
      status: "rejected",
    });
    expect(fn).not.toHaveBeenCalled();
    expect(idle).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("アイドル状態で subscribe コールバック内から同期例外タスクを追加しても idle が発火する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    const idle = vi.fn();
    const failure = new Error("sync failure in subscribe");
    let triggered = false;
    let injectedPromise: ReturnType<NinjaQueue["add"]> | undefined;

    queue.on("idle", idle);
    queue.subscribe(() => {
      if (!triggered) {
        triggered = true;
        injectedPromise = queue.add(
          () => {
            throw failure;
          },
          { name: "sync-fail" },
        );
      }
    });

    // 実行
    queue.pause();
    await flushMicrotasks();
    queue.resume();
    const outcome = await settle(injectedPromise!);

    // 検証
    expect(triggered).toBe(true);
    expect(outcome).toStrictEqual({
      reason: failure,
      status: "rejected",
    });
    expect(idle).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });
});

describe("subscribe とスナップショット", () => {
  test("状態が変化しない間は同一のスナップショット参照を返す", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const initial = queue.getSnapshot();

    // 実行
    const initialAgain = queue.getSnapshot();
    const gate = createDeferred();
    const started = nextStart(queue, "work");
    const promise = queue.add(() => gate.promise, { name: "work" });
    await started;
    const running = queue.getSnapshot();

    // 検証
    expect(initialAgain).toBe(initial);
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

  test("subscribe は状態変化時のみ通知し、解除後は通知しない", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const snapshots: QueueSnapshot[] = [];
    const unsubscribe = queue.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });

    // 実行
    const initialCount = snapshots.length;
    const firstIdle = nextIdle(queue);
    await queue.add(() => 1, { name: "first" });
    await firstIdle;

    // 検証
    expect(initialCount).toBe(0);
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

  test("購読者の通知中に状態が変わっても全購読者が最新スナップショットで終わる", ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const first: QueueSnapshot[] = [];
    const second: QueueSnapshot[] = [];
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

  test("購読者の通知中にタスクを追加しても最新スナップショットと件数が一致する", ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ autoStart: false });
    const first: QueueSnapshot[] = [];
    const second: QueueSnapshot[] = [];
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

  test("購読者が通知のたびにタスクを追加しても publish は有限回で打ち切る", ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ autoStart: false });
    const snapshots: QueueSnapshot[] = [];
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

  test("購読者が追加するタスク数を固定すれば最終スナップショットが全購読者に一致する", ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ autoStart: false });
    const first: QueueSnapshot[] = [];
    const second: QueueSnapshot[] = [];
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

  test("task:queued 内で中断しても購読者へ同一スナップショットを重複通知しない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    const snapshots: QueueSnapshot[] = [];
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

  test("task:start 内で中断しても購読者へ同一スナップショットを重複通知しない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    const snapshots: QueueSnapshot[] = [];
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

  test("task:fulfilled 内で別タスクを中断しても未変更スナップショットを重複通知しない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 2,
    });
    const gate = createDeferred();
    const snapshots: QueueSnapshot[] = [];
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

  test("pause・resume の重複呼び出しと同値の setConcurrency はスナップショットを変更しない", ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue();
    queue.pause();
    const paused = queue.getSnapshot();

    // 実行
    queue.pause();
    const pausedAgain = queue.getSnapshot();
    queue.resume();
    const resumed = queue.getSnapshot();
    queue.resume();
    const resumedAgain = queue.getSnapshot();
    queue.setConcurrency(resumed.concurrency);
    const afterSameConcurrency = queue.getSnapshot();

    // 検証
    expect(pausedAgain).toBe(paused);
    expect(resumedAgain).toBe(resumed);
    expect(afterSameConcurrency).toBe(resumed);
  });

  test("中断対象のない操作と終端状態への操作はスナップショットを変更しない", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 5 });
    const idle = queue.getSnapshot();

    // 実行
    const abortMissingCount = queue.abort("missing");
    const abortAllCount = queue.abortAll();
    const clearCount = queue.clearQueue();
    const snapshotAfterIdleOps = queue.getSnapshot();

    const promise = queue.add(() => 1, { name: "done" });
    await promise;
    const terminal = queue.getSnapshot();
    promise.cancel("late");
    await flushMicrotasks();
    const snapshotAfterLateCancel = queue.getSnapshot();

    const controller = new AbortController();
    controller.abort(new Error("pre-aborted"));
    const preAborted = queue.add(() => 2, {
      name: "pre",
      signal: controller.signal,
    });
    await settle(preAborted);
    const snapshotAfterPreAborted = queue.getSnapshot();

    // 検証
    expect(abortMissingCount).toBe(0);
    expect(abortAllCount).toBe(0);
    expect(clearCount).toBe(0);
    expect(snapshotAfterIdleOps).toBe(idle);
    expect(snapshotAfterLateCancel).toBe(terminal);
    expect(snapshotAfterPreAborted).toBe(terminal);
  });

  test("conflictPolicy: ignore で登録を見送ってもスナップショットは変化しない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
      defaultConflictPolicy: "ignore",
    });
    const gate = createDeferred();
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

  test("subscribe と on は同じ関数の重複登録を 1 回にまとめる", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    let subscribeCalls = 0;
    let otherSubscribeCalls = 0;
    const listener = (): void => {
      subscribeCalls++;
    };
    const otherListener = (): void => {
      otherSubscribeCalls++;
    };
    const unsubscribe = queue.subscribe(listener);
    queue.subscribe(listener);
    const unsubscribeOther = queue.subscribe(otherListener);

    let eventCalls = 0;
    let otherEventCalls = 0;
    const eventListener = (): void => {
      eventCalls++;
    };
    const otherEventListener = (): void => {
      otherEventCalls++;
    };
    const unsubscribeEvent = queue.on("task:queued", eventListener);
    queue.on("task:queued", eventListener);
    const unsubscribeOtherEvent = queue.on("task:queued", otherEventListener);

    // 実行
    queue.pause();
    expect(subscribeCalls).toBe(1);
    expect(otherSubscribeCalls).toBe(1);

    unsubscribe();
    queue.resume();
    expect(subscribeCalls).toBe(1);
    expect(otherSubscribeCalls).toBe(2);

    await queue.add(() => 1, { name: "one" });
    expect(eventCalls).toBe(1);
    expect(otherEventCalls).toBe(1);

    unsubscribeEvent();
    await queue.add(() => 2, { name: "two" });

    // 検証
    expect(eventCalls).toBe(1);
    expect(otherEventCalls).toBe(2);

    unsubscribeOther();
    unsubscribeOtherEvent();
  });

  test("複数の購読者は同じスナップショット参照を受け取る", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const first: QueueSnapshot[] = [];
    const second: QueueSnapshot[] = [];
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

  test("スナップショットのタスク一覧は登録順のアクティブタスクを保持する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
    });
    const gate = createDeferred();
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

  test("QueueSnapshot・TaskSnapshot・TaskContext はすべて Object.isFrozen で凍結されている", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
    });
    const observedSnapshots: QueueSnapshot[] = [];
    const observedTaskSnapshots: TaskSnapshot[] = [];
    const observedContexts: TaskContext[] = [];

    const offSubscribe = queue.subscribe((snapshot) => {
      observedSnapshots.push(snapshot);
    });
    const offQueued = queue.on("task:queued", (task) => {
      observedTaskSnapshots.push(task);
    });
    const offStart = queue.on("task:start", (task) => {
      observedTaskSnapshots.push(task);
    });
    const offSettled = queue.on("task:settled", (task) => {
      observedTaskSnapshots.push(task);
    });

    const gate = createDeferred();

    // 実行
    const initialSnapshot = queue.getSnapshot();
    const runningPromise = queue.add(
      (context) => {
        observedContexts.push(context);
        return gate.promise;
      },
      { name: "running" },
    );
    await flushMicrotasks();
    const queuedPromise = queue.add(
      (context) => {
        observedContexts.push(context);
        return "done";
      },
      { name: "queued" },
    );
    const activeSnapshot = queue.getSnapshot();

    gate.resolve();
    await Promise.all([runningPromise, queuedPromise]);
    const finalSnapshot = queue.getSnapshot();

    // 検証
    for (const snapshot of [initialSnapshot, activeSnapshot, finalSnapshot, ...observedSnapshots]) {
      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(Object.isFrozen(snapshot.tasks)).toBe(true);
      for (const task of snapshot.tasks) {
        expect(Object.isFrozen(task)).toBe(true);
      }
    }
    for (const task of observedTaskSnapshots) {
      expect(Object.isFrozen(task)).toBe(true);
    }
    expect(observedContexts).toHaveLength(2);
    for (const context of observedContexts) {
      expect(Object.isFrozen(context)).toBe(true);
    }

    offSubscribe();
    offQueued();
    offStart();
    offSettled();
  });
});

describe("maxHistory", () => {
  test("既定値 0 では終端タスクをスナップショットに保持しない", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();

    // 実行
    await queue.add(() => 1, { name: "one" });
    await queue.add(() => 2, { name: "two" });

    // 検証
    expect(queue.getSnapshot().tasks).toStrictEqual([]);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("maxHistory 件の新しい終端タスクだけを保持する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 2 });

    // 実行
    await queue.add(() => 1, { name: "one" });
    await queue.add(() => 2, { name: "two" });
    await queue.add(() => 3, { name: "three" });

    // 検証
    const tasks = queue.getSnapshot().tasks;
    expect(tasks).toHaveLength(2);
    expect(tasks.map((task) => task.name)).toStrictEqual(expect.arrayContaining(["two", "three"]));
    expect(tasks.some((task) => task.name === "one")).toBe(false);
  });

  test("アクティブタスクと履歴の終端タスクを同時に保持し、完了時に履歴を刈り込む", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 2,
      concurrency: 1,
    });
    await queue.add(() => 1, { name: "one" });
    await queue.add(() => 2, { name: "two" });
    await queue.add(() => 3, { name: "three" });

    const gate = createDeferred();
    const runningStarted = nextStart(queue, "running");
    const running = queue.add(() => gate.promise, { name: "running" });
    await runningStarted;
    const waiting = queue.add(() => 4, { name: "waiting" });

    // 実行
    const tasksWithActive = queue.getSnapshot().tasks;

    // 検証
    expect(tasksWithActive).toHaveLength(4);
    expect(tasksWithActive.map((task) => task.name)).toStrictEqual(
      expect.arrayContaining(["running", "three", "two", "waiting"]),
    );
    expect(tasksWithActive.find((task) => task.name === "running")?.status).toBe("running");
    expect(tasksWithActive.find((task) => task.name === "waiting")?.status).toBe("queued");

    gate.resolve();
    await running;
    await waiting;

    const terminalTasks = queue.getSnapshot().tasks;
    expect(terminalTasks).toHaveLength(2);
    expect(terminalTasks.map((task) => task.name)).toStrictEqual(
      expect.arrayContaining(["running", "waiting"]),
    );
  });

  test("完了順が登録順と異なる場合も新しい完了履歴と登録順を保持する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 2,
      concurrency: 3,
    });
    const gates = [createDeferred(), createDeferred(), createDeferred()];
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

  test("maxHistory が 0 でもアクティブタスクは保持する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const gate = createDeferred();
    const runningStarted = nextStart(queue, "running");
    const running = queue.add(() => gate.promise, { name: "running" });
    await runningStarted;

    // 実行
    const waiting = queue.add(() => 2, { name: "waiting" });
    const activeTasks = queue.getSnapshot().tasks;

    // 検証
    expect(activeTasks).toHaveLength(2);
    expect(activeTasks.map((task) => task.name)).toStrictEqual(
      expect.arrayContaining(["running", "waiting"]),
    );

    gate.resolve();
    await running;
    await waiting;
    expect(queue.getSnapshot().tasks).toStrictEqual([]);
  });
});

describe("安全性", () => {
  test("イベント購読者の例外がキューの完了を妨げない", async ({ expect }) => {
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

describe("close と reopen", () => {
  test("close と reopen は冪等に動作し、状態遷移ごとに close イベントと subscribe を通知する", ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue();
    const snapshots: QueueSnapshot[] = [];
    let closeEvents = 0;
    queue.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });
    queue.on("close", () => {
      closeEvents += 1;
    });
    const initialSnapshot = queue.getSnapshot();

    // 実行
    queue.reopen();
    const afterInitialReopen = queue.getSnapshot();
    queue.close();
    const closedSnapshot = queue.getSnapshot();
    queue.close();
    const afterSecondClose = queue.getSnapshot();
    queue.reopen();
    const reopenedSnapshot = queue.getSnapshot();
    queue.reopen();
    const afterSecondReopen = queue.getSnapshot();
    queue.close();
    const reclosedSnapshot = queue.getSnapshot();

    // 検証
    expect(initialSnapshot.isClosed).toBe(false);
    expect(afterInitialReopen).toBe(initialSnapshot);
    expect(closedSnapshot.isClosed).toBe(true);
    expect(afterSecondClose).toBe(closedSnapshot);
    expect(reopenedSnapshot.isClosed).toBe(false);
    expect(afterSecondReopen).toBe(reopenedSnapshot);
    expect(reclosedSnapshot.isClosed).toBe(true);
    expect(closeEvents).toBe(2);
    expect(snapshots).toStrictEqual([closedSnapshot, reopenedSnapshot, reclosedSnapshot]);
  });

  test("close 後の add は QueueClosedError で拒否し、イベント・履歴・スナップショットを変更しない", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ maxHistory: 10 });
    queue.close();
    const closedSnapshot = queue.getSnapshot();
    const recorder = recordLifecycle(queue);
    let closeCalls = 0;
    queue.on("close", () => {
      closeCalls += 1;
    });
    const snapshots: QueueSnapshot[] = [];
    queue.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });
    const fn = vi.fn(() => "never");

    // 実行
    const promise = queue.add(fn, { name: "rejected-on-close" });
    promise.cancel("ignored-cancel");
    await flushMicrotasks();

    // 検証
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBeInstanceOf(QueueClosedError);
      if (promise.reason instanceof QueueClosedError) {
        expect(promise.reason.message).toBe("Queue is closed");
      }
    }
    expect(fn).not.toHaveBeenCalled();
    expect(recorder.events).toStrictEqual([]);
    expect(closeCalls).toBe(0);
    expect(snapshots).toStrictEqual([]);
    expect(queue.getSnapshot()).toBe(closedSnapshot);
    expect(queue.getSnapshot().tasks).toStrictEqual([]);
    recorder.stop();
  });

  test("閉鎖中でも不正な引数は同期的に TypeError / RangeError を投げる", ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    queue.close();

    // 実行
    const invalidFn = (): void => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- 実行時のバリデーションを検証するため、意図的に非関数を渡します。
      queue.add(123 as never);
    };
    const nanPriority = (): void => {
      queue.add(() => 1, { priority: Number.NaN });
    };
    const infPriority = (): void => {
      queue.add(() => 1, { priority: Infinity });
    };
    const negTimeout = (): void => {
      queue.add(() => 1, { timeoutMs: -1 });
    };
    const invalidPolicy = (): void => {
      queue.add(() => 1, {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- 実行時のバリデーションを検証するため、意図的に不正値を渡します。
        conflictPolicy: "invalid" as never,
      });
    };

    // 検証
    expect(invalidFn).toThrow(TypeError);
    expect(nanPriority).toThrow(RangeError);
    expect(infPriority).toThrow(RangeError);
    expect(negTimeout).toThrow(RangeError);
    expect(invalidPolicy).toThrow(RangeError);
  });

  test("閉鎖中に事前中断済み signal で add しても QueueClosedError で拒否する", ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    queue.close();
    const controller = new AbortController();
    controller.abort(new Error("pre-aborted"));
    const fn = vi.fn(() => "never");

    // 実行
    const promise = queue.add(fn, {
      name: "closed-and-aborted",
      signal: controller.signal,
    });

    // 検証
    expect(fn).not.toHaveBeenCalled();
    expect(promise.status).toBe("rejected");
    if (promise.status === "rejected") {
      expect(promise.reason).toBeInstanceOf(QueueClosedError);
    }
  });

  test("close は既存の queued / running タスクを完走させ、waitAll で集計できる", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const runningGate = createDeferred<string>();
    const runningPromise = queue.add(() => runningGate.promise, { name: "running" });
    await flushMicrotasks();
    const queuedPromise = queue.add(() => "queued-done", { name: "queued" });

    // 実行
    queue.close();
    const rejectedDuringClose = queue.add(() => "rejected");
    const waitAllPromise = queue.waitAll();
    runningGate.resolve("running-done");
    const [summary, runningValue, queuedValue] = await Promise.all([
      waitAllPromise,
      runningPromise,
      queuedPromise,
    ]);

    // 検証
    expect(rejectedDuringClose.status).toBe("rejected");
    if (rejectedDuringClose.status === "rejected") {
      expect(rejectedDuringClose.reason).toBeInstanceOf(QueueClosedError);
    }
    expect(runningValue).toBe("running-done");
    expect(queuedValue).toBe("queued-done");
    expect(summary).toStrictEqual({
      total: 2,
      aborted: 0,
      rejected: 0,
      fulfilled: 2,
    });
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      isClosed: true,
      queuedCount: 0,
      runningCount: 0,
    });
  });

  test("空キューで close() と waitAll() を併用すると即座に集計 0 で解決する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue();

    // 実行
    queue.close();
    const waitAllPromise = queue.waitAll();

    // 検証
    expect(waitAllPromise.status).toBe("fulfilled");
    await expect(waitAllPromise).resolves.toStrictEqual({
      total: 0,
      aborted: 0,
      rejected: 0,
      fulfilled: 0,
    });
    expect(queue.getSnapshot().isClosed).toBe(true);
  });

  test("close 後も clearQueue と abortAll で既存タスクを制御できる", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const runningGate = createDeferred<string>();
    const runningPromise = queue.add(() => runningGate.promise, { name: "running" });
    await flushMicrotasks();
    const queuedFn = vi.fn(() => "queued");
    const queuedPromise = queue.add(queuedFn, { name: "queued" });

    // 実行
    queue.close();
    const cleared = queue.clearQueue("clear-after-close");
    runningGate.resolve("running-done");
    await expect(runningPromise).resolves.toBe("running-done");

    // 検証
    expect(cleared).toBe(1);
    expect(queuedFn).not.toHaveBeenCalled();
    expect(queuedPromise.status).toBe("rejected");
    if (queuedPromise.status === "rejected") {
      expect(queuedPromise.reason).toBe("clear-after-close");
    }
    expect(queue.getSnapshot().isClosed).toBe(true);

    queue.reopen();
    const secondRunningGate = createDeferred<string>();
    const secondRunning = queue.add(() => secondRunningGate.promise, { name: "running-2" });
    await flushMicrotasks();
    const secondQueued = queue.add(() => "queued-2", { name: "queued-2" });
    queue.close();
    const abortedCount = queue.abortAll("abort-after-close");
    secondRunningGate.resolve("late");
    await flushMicrotasks();

    expect(abortedCount).toBe(2);
    expect(secondRunning.status).toBe("rejected");
    expect(secondQueued.status).toBe("rejected");
    if (secondRunning.status === "rejected") {
      expect(secondRunning.reason).toBe("abort-after-close");
    }
    if (secondQueued.status === "rejected") {
      expect(secondQueued.reason).toBe("abort-after-close");
    }
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      isClosed: true,
      queuedCount: 0,
      runningCount: 0,
    });
  });

  test("pause と close / reopen は独立して動作し、reopen 後は新規タスクを実行できる", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    queue.pause();
    const existingFn = vi.fn(() => "existing");
    const existingPromise = queue.add(existingFn, { name: "existing" });

    // 実行
    queue.close();
    expect(queue.getSnapshot()).toMatchObject({
      isClosed: true,
      isPaused: true,
      queuedCount: 1,
    });

    queue.reopen();
    expect(queue.getSnapshot()).toMatchObject({
      isClosed: false,
      isPaused: true,
      queuedCount: 1,
    });
    expect(existingFn).not.toHaveBeenCalled();

    queue.close();
    const rejectedWhileClosed = queue.add(() => "rejected");
    queue.resume();
    await expect(existingPromise).resolves.toBe("existing");

    // 検証
    expect(rejectedWhileClosed.status).toBe("rejected");
    if (rejectedWhileClosed.status === "rejected") {
      expect(rejectedWhileClosed.reason).toBeInstanceOf(QueueClosedError);
    }
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      isClosed: true,
      isPaused: false,
    });

    queue.reopen();
    await expect(queue.add(() => "after-reopen", { name: "after-reopen" })).resolves.toBe(
      "after-reopen",
    );
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      isClosed: false,
    });
  });

  test("close リスナー内では isClosed が true であり、add は QueueClosedError で拒否される", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue();
    let closedInsideListener: boolean | undefined;
    let promiseInsideListener: ReturnType<NinjaQueue["add"]> | undefined;
    const fn = vi.fn(() => "never");
    queue.on("close", () => {
      closedInsideListener = queue.getSnapshot().isClosed;
      promiseInsideListener = queue.add(fn);
    });

    // 実行
    queue.close();
    await flushMicrotasks();

    // 検証
    expect(closedInsideListener).toBe(true);
    expect(fn).not.toHaveBeenCalled();
    expect(promiseInsideListener?.status).toBe("rejected");
    if (promiseInsideListener?.status === "rejected") {
      expect(promiseInsideListener.reason).toBeInstanceOf(QueueClosedError);
    }
  });

  test("close リスナー内で reopen を呼ぶと close 完了後の状態が isClosed: false に収束する", ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue();
    const snapshots: QueueSnapshot[] = [];
    queue.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });
    queue.on("close", () => {
      queue.reopen();
    });

    // 実行
    queue.close();

    // 検証
    expect(queue.getSnapshot().isClosed).toBe(false);
    expect(snapshots.at(-1)).toBe(queue.getSnapshot());
    expect(snapshots.at(-1)?.isClosed).toBe(false);
    expect(snapshots).toHaveLength(1);
  });

  test("close リスナーが例外を投げても閉鎖と購読通知が完了する", ({ expect }) => {
    // 準備
    const queue = new NinjaQueue();
    const snapshots: QueueSnapshot[] = [];
    queue.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });
    queue.on("close", throwListenerError);

    // 実行
    queue.close();

    // 検証
    expect(queue.getSnapshot().isClosed).toBe(true);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.isClosed).toBe(true);
  });
});
