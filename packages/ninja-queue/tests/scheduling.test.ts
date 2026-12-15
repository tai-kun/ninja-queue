import { vi, test, describe } from "vite-plus/test";

import { NinjaQueue } from "../src/index.js";
import {
  settle,
  nextIdle,
  nextStart,
  nextSettled,
  createDeferred,
  flushMicrotasks,
} from "./helpers.js";

describe("並列数制御", () => {
  test("concurrency を超えてタスクを開始せず、待機タスクを登録順に開始する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 2 });
    const gates = Array.from({ length: 5 }, () => createDeferred());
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

  test("priority が高いタスクから開始し、同じ priority は登録順に開始する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 10,
      concurrency: 1,
    });
    const gate = createDeferred();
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
  test("pause は新規タスクの開始を止め、実行中のタスクは継続する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    const gate = createDeferred();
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
    expect(queue.getSnapshot().isPaused).toBe(false);
    const queuedOutcome = await settle(queued);
    expect(queuedOutcome).toStrictEqual({
      value: "queued",
      status: "fulfilled",
    });
    expect(taskFunction).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot()).toMatchObject({
      isIdle: true,
      isPaused: false,
      queuedCount: 0,
      runningCount: 0,
    });
  });

  test("resume は並列数上限までだけ待機タスクを開始する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 2 });
    queue.pause();
    const gates = Array.from({ length: 3 }, () => createDeferred());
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

  test("autoStart: false では resume まで開始せず、完了時に一度だけ idle を通知する", async ({
    expect,
  }) => {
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
      isPaused: true,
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
      isPaused: false,
      queuedCount: 0,
      runningCount: 0,
    });
  });
});

describe("setConcurrency", () => {
  test("pause 中に並列数を増やしても開始せず、resume で新しい上限まで開始する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    queue.pause();
    const gates = [createDeferred(), createDeferred(), createDeferred()];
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

  test("有限の並列数から Infinity に変更すると待機タスクをすべて開始する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    const gates = [createDeferred(), createDeferred(), createDeferred(), createDeferred()];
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

  test("並列数の引き上げは待機タスクを即座に開始する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    const gates = Array.from({ length: 3 }, () => createDeferred());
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

  test("並列数の引き下げは実行中タスクの自然な完了を待って反映される", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 3 });
    const gates = Array.from({ length: 4 }, () => createDeferred());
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

  test.for([0, -1, 1.5, Number.NaN, Number.NEGATIVE_INFINITY])(
    "setConcurrency に %s を指定すると RangeError を投げる",
    (concurrency, { expect }) => {
      // 準備
      const queue = new NinjaQueue();

      // 実行
      const act = (): void => {
        queue.setConcurrency(concurrency);
      };

      // 検証
      expect(act).toThrow(RangeError);
      expect(queue.getSnapshot().concurrency).toBe(Infinity);
    },
  );
});

describe("再入呼び出し", () => {
  test("タスク実行中に同期的に add しても並列数を超えず、完了後に開始する", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({
      maxHistory: 5,
      concurrency: 1,
    });
    const gate = createDeferred();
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
    await expect(first).resolves.toBe("first");
    await expect(injectedTasks[0]!).resolves.toBe("second");
    expect(started).toStrictEqual(["first", "second"]);
    expect(maxRunning).toBe(1);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });

  test("task:start 内の resume と add は並列数を超えない", async ({ expect }) => {
    // 準備
    const queue = new NinjaQueue({ concurrency: 1 });
    queue.pause();
    const gate = createDeferred();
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
    await expect(first).resolves.toBe("first");
    await expect(second).resolves.toBe("second");
    await expect(injectedTasks[0]!).resolves.toBe("third");
    expect(started).toStrictEqual(["first", "second", "third"]);
    expect(maxRunning).toBe(1);
    expect(queue.getSnapshot().isIdle).toBe(true);
  });
});

describe("大量タスクの並列制御と集計", () => {
  test("多数の優先度付きタスクが並列数内で完了し、集計が正しい", async ({ expect }) => {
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
