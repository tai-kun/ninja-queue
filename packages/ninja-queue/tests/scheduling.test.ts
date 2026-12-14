import { vi, test, expect, describe } from "vite-plus/test";

import { NinjaQueue, TaskAbortedError } from "../src/index.js";

type Queue = NinjaQueue;
type Snapshot = ReturnType<Queue["getSnapshot"]>;
type Task = Snapshot["tasks"][number];

type Deferred<T> = {
  reject: (reason?: unknown) => void;
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
};

type Settled<T> = { value: T; status: "fulfilled" } | { reason: unknown; status: "rejected" };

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

function nextSettled(queue: Queue, name: string): Promise<Task> {
  return new Promise((resolve) => {
    const unsubscribe = queue.on("task:settled", (task) => {
      if (task.name === name) {
        unsubscribe();
        resolve(task);
      }
    });
  });
}

describe("並列数制御", () => {
  test("concurrency を超えてタスクを開始せず、待機タスクを登録順に開始する", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 2 });
    const gates = Array.from({ length: 5 }, () => deferred());
    const started: number[] = [];
    let active = 0;
    let maxActive = 0;

    // 実行
    const tasks = gates.map((gate, index) =>
      queue.add(
        async () => {
          started.push(index);
          active++;
          maxActive = Math.max(maxActive, active);
          await gate.promise;
          active--;
          return index;
        },
        { name: `task-${index}` },
      ),
    );

    await flushMicrotasks();

    // 検証
    expect(started).toStrictEqual([0, 1]);
    expect(queue.getSnapshot()).toMatchObject({
      queuedCount: 3,
      runningCount: 2,
    });

    const thirdStarted = nextStart(queue, "task-2");
    gates[0]!.resolve();
    await thirdStarted;
    expect(started).toStrictEqual([0, 1, 2]);

    for (const gate of gates) {
      gate.resolve();
    }
    const results = await Promise.all(tasks);

    expect(results).toStrictEqual([0, 1, 2, 3, 4]);
    expect(started).toStrictEqual([0, 1, 2, 3, 4]);
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(maxActive).toBeGreaterThan(1);
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      queuedCount: 0,
      runningCount: 0,
    });
  });

  test("priority が高いタスクから開始し、同じ priority は登録順に開始する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const gate = deferred();
    const blockerStarted = nextStart(queue, "blocker");
    const blocker = queue.add(() => gate.promise, { name: "blocker" });
    await blockerStarted;

    const started: string[] = [];
    const specs: [string, number][] = [
      ["low", -5],
      ["high", 10],
      ["fifth", 5],
      ["sixth", 5],
      ["middle", 0],
      ["negative", -1],
    ];

    // 実行
    const tasks = specs.map(([name, priority]) =>
      queue.add(
        () => {
          started.push(name);
          return name;
        },
        {
          name,
          priority,
        },
      ),
    );

    gate.resolve();
    await blocker;
    await Promise.all(tasks);

    // 検証
    expect(started).toStrictEqual(["high", "fifth", "sixth", "middle", "negative", "low"]);
  });
});

describe("一時停止と再開", () => {
  test("pause は新規タスクの開始を止め、実行中のタスクは継続する", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    const gate = deferred();
    const blockerStarted = nextStart(queue, "blocker");
    const blocker = queue.add(() => gate.promise, { name: "blocker" });
    await blockerStarted;

    queue.pause();
    const taskFunction = vi.fn(() => "queued");
    const queued = queue.add(taskFunction, { name: "queued" });

    // 実行
    await flushMicrotasks();

    // 検証
    expect(queue.getSnapshot()).toMatchObject({
      isPaused: true,
      queuedCount: 1,
      runningCount: 1,
    });
    expect(taskFunction).not.toHaveBeenCalled();

    gate.resolve();
    const blockerOutcome = await settle(blocker);
    await flushMicrotasks();

    expect(blockerOutcome).toStrictEqual({
      value: undefined,
      status: "fulfilled",
    });
    expect(taskFunction).not.toHaveBeenCalled();
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: false,
      isPaused: true,
      queuedCount: 1,
      runningCount: 0,
    });

    queue.resume();
    const queuedOutcome = await settle(queued);
    expect(queuedOutcome).toStrictEqual({
      value: "queued",
      status: "fulfilled",
    });
    expect(taskFunction).toHaveBeenCalledTimes(1);
  });

  test("resume は並列数上限までだけ待機タスクを開始する", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 2 });
    queue.pause();
    const gates = Array.from({ length: 3 }, () => deferred());
    const started: string[] = [];

    const tasks = gates.map((gate, index) =>
      queue.add(
        async () => {
          started.push(`task-${index}`);
          await gate.promise;
          return index;
        },
        { name: `task-${index}` },
      ),
    );
    await flushMicrotasks();

    // 実行
    const firstStarted = nextStart(queue, "task-0");
    const secondStarted = nextStart(queue, "task-1");
    queue.resume();
    await Promise.all([firstStarted, secondStarted]);
    await flushMicrotasks();

    // 検証
    expect(started).toStrictEqual(["task-0", "task-1"]);
    expect(queue.getSnapshot()).toMatchObject({
      queuedCount: 1,
      runningCount: 2,
    });

    for (const gate of gates) {
      gate.resolve();
    }
    await Promise.all(tasks);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });
});

describe("setConcurrency", () => {
  test("pause 中に並列数を増やしても開始せず、resume で新しい上限まで開始する", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    queue.pause();
    const gates = [deferred(), deferred(), deferred()];
    const started: string[] = [];
    const tasks = gates.map((gate, index) =>
      queue.add(
        async () => {
          started.push(`task-${index}`);
          await gate.promise;
          return index;
        },
        { name: `task-${index}` },
      ),
    );
    await flushMicrotasks();

    // 実行
    queue.setConcurrency(2);
    await flushMicrotasks();

    // 検証
    expect(queue.getSnapshot()).toMatchObject({
      isPaused: true,
      concurrency: 2,
      queuedCount: 3,
      runningCount: 0,
    });
    expect(started).toStrictEqual([]);

    const firstStarted = nextStart(queue, "task-0");
    const secondStarted = nextStart(queue, "task-1");
    queue.resume();
    await Promise.all([firstStarted, secondStarted]);
    await flushMicrotasks();

    expect(started).toStrictEqual(["task-0", "task-1"]);
    expect(queue.getSnapshot()).toMatchObject({
      queuedCount: 1,
      runningCount: 2,
    });

    for (const gate of gates) {
      gate.resolve();
    }
    await Promise.all(tasks);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("有限の並列数から Infinity に変更すると待機タスクをすべて開始する", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const started: string[] = [];
    const tasks = gates.map((gate, index) =>
      queue.add(
        async () => {
          started.push(`task-${index}`);
          await gate.promise;
          return index;
        },
        { name: `task-${index}` },
      ),
    );
    await flushMicrotasks();
    expect(started).toStrictEqual(["task-0"]);

    // 実行
    const pendingStarts = [
      nextStart(queue, "task-1"),
      nextStart(queue, "task-2"),
      nextStart(queue, "task-3"),
    ];
    queue.setConcurrency(Infinity);
    await Promise.all(pendingStarts);

    // 検証
    expect(queue.getSnapshot()).toMatchObject({
      concurrency: Infinity,
      queuedCount: 0,
      runningCount: 4,
    });
    expect(started).toStrictEqual(["task-0", "task-1", "task-2", "task-3"]);

    for (const gate of gates) {
      gate.resolve();
    }
    await Promise.all(tasks);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("並列数の引き上げは待機タスクを即座に開始する", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    const gates = Array.from({ length: 3 }, () => deferred());
    const started: string[] = [];
    const tasks = gates.map((gate, index) =>
      queue.add(
        async () => {
          started.push(`task-${index}`);
          await gate.promise;
          return index;
        },
        { name: `task-${index}` },
      ),
    );
    await flushMicrotasks();
    expect(started).toStrictEqual(["task-0"]);

    // 実行
    const secondStarted = nextStart(queue, "task-1");
    const thirdStarted = nextStart(queue, "task-2");
    queue.setConcurrency(3);
    await Promise.all([secondStarted, thirdStarted]);

    // 検証
    const snapshot = queue.getSnapshot();
    expect(snapshot.concurrency).toBe(3);
    expect(snapshot.runningCount).toBe(3);
    expect(snapshot.queuedCount).toBe(0);
    expect(started).toStrictEqual(["task-0", "task-1", "task-2"]);

    for (const gate of gates) {
      gate.resolve();
    }
    await Promise.all(tasks);
  });

  test("並列数の引き下げは実行中タスクの自然な完了を待って反映される", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 3 });
    const gates = Array.from({ length: 4 }, () => deferred());
    const started: string[] = [];
    const tasks = gates.map((gate, index) =>
      queue.add(
        async () => {
          started.push(`task-${index}`);
          await gate.promise;
          return index;
        },
        { name: `task-${index}` },
      ),
    );
    await flushMicrotasks();
    expect(started).toStrictEqual(["task-0", "task-1", "task-2"]);

    // 実行
    queue.setConcurrency(1);

    // 検証
    expect(queue.getSnapshot()).toMatchObject({
      concurrency: 1,
      queuedCount: 1,
      runningCount: 3,
    });

    const firstSettled = nextSettled(queue, "task-0");
    gates[0]!.resolve();
    await firstSettled;
    await flushMicrotasks();
    expect(started).toStrictEqual(["task-0", "task-1", "task-2"]);
    expect(queue.getSnapshot().runningCount).toBe(2);

    const secondSettled = nextSettled(queue, "task-1");
    gates[1]!.resolve();
    await secondSettled;
    await flushMicrotasks();
    expect(started).toStrictEqual(["task-0", "task-1", "task-2"]);
    expect(queue.getSnapshot().runningCount).toBe(1);

    const lastStarted = nextStart(queue, "task-3");
    gates[2]!.resolve();
    await lastStarted;
    expect(started).toStrictEqual(["task-0", "task-1", "task-2", "task-3"]);
    expect(queue.getSnapshot()).toMatchObject({
      queuedCount: 0,
      runningCount: 1,
    });

    gates[3]!.resolve();
    await Promise.all(tasks);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  for (const concurrency of [0, -1, 1.5, Number.NaN, Number.NEGATIVE_INFINITY]) {
    test(`setConcurrency に ${String(concurrency)} を指定すると RangeError を投げる`, () => {
      // 準備
      const queue = new NinjaQueue();

      // 実行と検証
      expect(() => queue.setConcurrency(concurrency)).toThrow(RangeError);
      expect(queue.getSnapshot().concurrency).toBe(Infinity);
    });
  }
});

describe("再入呼び出し", () => {
  test("タスク実行中に同期的に add しても並列数を超えず、完了後に開始する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
    });
    const gate = deferred();
    const started: string[] = [];
    const injectedTasks: PromiseLike<string>[] = [];
    let running = 0;
    let maxRunning = 0;

    // 実行
    const first = queue.add(
      async () => {
        started.push("first");
        running++;
        maxRunning = Math.max(maxRunning, running);
        const second = queue.add(
          async () => {
            started.push("second");
            running++;
            maxRunning = Math.max(maxRunning, running);
            await Promise.resolve();
            running--;
            return "second";
          },
          { name: "second" },
        );
        injectedTasks.push(second);
        await gate.promise;
        running--;
        return "first";
      },
      { name: "first" },
    );
    await flushMicrotasks();

    // 検証
    expect(started).toStrictEqual(["first"]);
    expect(queue.getSnapshot()).toMatchObject({
      queuedCount: 1,
      runningCount: 1,
    });

    gate.resolve();
    expect(await first).toBe("first");
    expect(await injectedTasks[0]!).toBe("second");
    expect(started).toStrictEqual(["first", "second"]);
    expect(maxRunning).toBe(1);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("task:start 内の resume と add は並列数を超えない", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    queue.pause();
    const gate = deferred();
    const started: string[] = [];
    const injectedTasks: PromiseLike<string>[] = [];
    let running = 0;
    let maxRunning = 0;
    const first = queue.add(
      async () => {
        started.push("first");
        running++;
        maxRunning = Math.max(maxRunning, running);
        await gate.promise;
        running--;
        return "first";
      },
      { name: "first" },
    );
    const second = queue.add(
      async () => {
        started.push("second");
        running++;
        maxRunning = Math.max(maxRunning, running);
        await Promise.resolve();
        running--;
        return "second";
      },
      { name: "second" },
    );
    let injected = false;
    queue.on("task:start", (task) => {
      if (task.name === "first" && !injected) {
        injected = true;
        queue.resume();
        injectedTasks.push(
          queue.add(
            async () => {
              started.push("third");
              running++;
              maxRunning = Math.max(maxRunning, running);
              await Promise.resolve();
              running--;
              return "third";
            },
            { name: "third" },
          ),
        );
      }
    });

    // 実行
    const firstStarted = nextStart(queue, "first");
    queue.resume();
    await firstStarted;
    await flushMicrotasks();

    // 検証
    expect(injected).toBe(true);
    expect(started).toStrictEqual(["first"]);
    expect(queue.getSnapshot()).toMatchObject({
      queuedCount: 2,
      runningCount: 1,
    });

    gate.resolve();
    expect(await first).toBe("first");
    expect(await second).toBe("second");
    expect(await injectedTasks[0]!).toBe("third");
    expect(started).toStrictEqual(["first", "second", "third"]);
    expect(maxRunning).toBe(1);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });
});

describe("clearQueue と中断", () => {
  test("clearQueue は queued タスクだけを中断し、件数と既定の理由を返す", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const gate = deferred();
    const blockerStarted = nextStart(queue, "blocker");
    const blocker = queue.add(() => gate.promise, { name: "blocker" });
    await blockerStarted;

    const taskFunctions = [vi.fn(() => 1), vi.fn(() => 2), vi.fn(() => 3)];
    const tasks = taskFunctions.map((taskFunction, index) =>
      queue.add(taskFunction, { name: `queued-${index}` }),
    );
    const outcomes = tasks.map(settle);

    // 実行
    const count = queue.clearQueue();
    const results = await Promise.all(outcomes);

    // 検証
    expect(count).toBe(3);
    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(TaskAbortedError);
      }
    }
    for (const taskFunction of taskFunctions) {
      expect(taskFunction).not.toHaveBeenCalled();
    }
    expect(queue.getSnapshot()).toMatchObject({
      queuedCount: 0,
      runningCount: 1,
    });
    expect(queue.clearQueue()).toBe(0);

    gate.resolve();
    await blocker;
  });

  test("clearQueue に指定した理由が返却 Promise に伝播する", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    const gate = deferred();
    const blockerStarted = nextStart(queue, "blocker");
    const blocker = queue.add(() => gate.promise, { name: "blocker" });
    await blockerStarted;

    const reason = { code: "CUSTOM_CANCEL" };
    const taskFunction = vi.fn(() => 1);
    const queued = queue.add(taskFunction, { name: "queued" });
    const outcome = settle(queued);

    // 実行
    const count = queue.clearQueue(reason);
    const result = await outcome;

    // 検証
    expect(count).toBe(1);
    expect(result).toStrictEqual({
      reason,
      status: "rejected",
    });
    expect(taskFunction).not.toHaveBeenCalled();

    gate.resolve();
    await blocker;
  });

  test("queued タスクを abort してもタスク関数は実行されず、理由が伝播する", async () => {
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
    const queued = queue.add(taskFunction, { name: "waiting" });
    const outcome = settle(queued);

    // 実行
    const count = queue.abort("waiting", "cancel-queued");
    const result = await outcome;

    // 検証
    expect(count).toBe(1);
    expect(result).toStrictEqual({
      reason: "cancel-queued",
      status: "rejected",
    });
    expect(taskFunction).not.toHaveBeenCalled();
    expect(queue.getSnapshot()).toMatchObject({
      queuedCount: 0,
      runningCount: 1,
    });
    expect(queue.abort("waiting", "again")).toBe(0);
    expect(queue.getSnapshot().tasks.find((task) => task.name === "waiting")?.status).toBe(
      "aborted",
    );

    gate.resolve();
    await blocker;
  });

  test("外部 signal による queued タスクの中断理由が伝播する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const gate = deferred();
    const blockerStarted = nextStart(queue, "blocker");
    const blocker = queue.add(() => gate.promise, { name: "blocker" });
    await blockerStarted;

    const controller = new AbortController();
    const reason = new Error("external abort");
    const taskFunction = vi.fn(() => "never");
    const queued = queue.add(taskFunction, {
      name: "waiting",
      signal: controller.signal,
    });
    const outcome = settle(queued);

    // 実行
    controller.abort(reason);
    const result = await outcome;

    // 検証
    expect(result).toStrictEqual({
      reason,
      status: "rejected",
    });
    expect(taskFunction).not.toHaveBeenCalled();
    expect(queue.getSnapshot().tasks.find((task) => task.name === "waiting")?.status).toBe(
      "aborted",
    );

    gate.resolve();
    await blocker;
  });

  test("running タスクを abort しても、関数が settle するまで並列枠を保持する", async () => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const gate = deferred();
    const firstStarted = nextStart(queue, "first");
    const first = queue.add(() => gate.promise, { name: "first" });
    const secondFunction = vi.fn(() => "second");
    const second = queue.add(secondFunction, { name: "second" });
    await firstStarted;
    const firstOutcome = settle(first);
    const secondStarted = nextStart(queue, "second");

    // 実行
    const count = queue.abort("first", "cancel-running");
    const firstResult = await firstOutcome;
    await flushMicrotasks();

    // 検証
    expect(count).toBe(1);
    expect(firstResult).toStrictEqual({
      reason: "cancel-running",
      status: "rejected",
    });
    expect(secondFunction).not.toHaveBeenCalled();
    let snapshot = queue.getSnapshot();
    expect(snapshot.runningCount).toBe(1);
    expect(snapshot.queuedCount).toBe(1);
    expect(snapshot.isIdle).toBe(false);
    expect(snapshot.tasks.find((task) => task.name === "first")?.status).toBe("aborted");

    gate.resolve();
    await secondStarted;
    expect(secondFunction).toHaveBeenCalledTimes(1);
    expect(await second).toBe("second");

    snapshot = queue.getSnapshot();
    expect(snapshot).toMatchObject({
      isIdle: true,
      queuedCount: 0,
      runningCount: 0,
    });
  });
});

describe("autoStart と集計", () => {
  test("autoStart: false では resume まで開始せず、完了時に一度だけ idle を通知する", async () => {
    // 準備
    const queue = new NinjaQueue({
      autoStart: false,
      maxHistory: 5,
      concurrency: 2,
    });
    let idleCalls = 0;
    queue.on("idle", () => {
      idleCalls++;
    });
    const taskFunction = vi.fn(() => "ok");

    // 実行
    const promise = queue.add(taskFunction, { name: "work" });
    await flushMicrotasks();

    // 検証
    expect(taskFunction).not.toHaveBeenCalled();
    expect(idleCalls).toBe(0);
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: false,
      queuedCount: 1,
      runningCount: 0,
    });

    const idle = nextIdle(queue);
    queue.resume();
    const outcome = await settle(promise);
    await idle;

    expect(outcome).toStrictEqual({
      value: "ok",
      status: "fulfilled",
    });
    expect(taskFunction).toHaveBeenCalledTimes(1);
    expect(idleCalls).toBe(1);
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      queuedCount: 0,
      runningCount: 0,
    });
  });

  test("多数の優先度付きタスクが並列数内で完了し、集計が正しい", async () => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 4 });
    const taskCount = 40;
    let active = 0;
    let maxActive = 0;

    // 実行
    const tasks = Array.from({ length: taskCount }, (_, index) =>
      queue.add(
        async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await Promise.resolve();
          active--;
          return index;
        },
        {
          name: `task-${index}`,
          priority: (index % 5) - 2,
        },
      ),
    );
    const summary = await queue.waitAll();
    const results = await Promise.all(tasks);

    // 検証
    expect(summary).toStrictEqual({
      total: taskCount,
      aborted: 0,
      rejected: 0,
      fulfilled: taskCount,
    });
    expect(results).toStrictEqual(Array.from({ length: taskCount }, (_, index) => index));
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(maxActive).toBeGreaterThan(1);
    expect(queue.getSnapshot()).toMatchObject({
      tasks: [],
      isIdle: true,
      queuedCount: 0,
      runningCount: 0,
    });
  });
});
