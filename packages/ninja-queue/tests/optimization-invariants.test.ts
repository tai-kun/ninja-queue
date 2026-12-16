import { test, describe } from "vite-plus/test";

import { NinjaQueue } from "../src/index.js";
import type { TaskSnapshot, QueueSnapshot } from "../src/index.js";
import { createDeferred } from "./helpers.js";

describe("履歴保持の最適化不変条件", () => {
  test("1024 件を超える履歴を刈り込んだ後も登録順を保ち、先頭への遅延完了を挿入する", async ({
    expect,
  }) => {
    // 準備
    const maxHistory = 3;
    const completedCount = 1040;
    const queue = new NinjaQueue({
      autoStart: false,
      maxHistory,
      concurrency: Infinity,
    });
    const gate = createDeferred();
    const earlyTask = queue.add(() => gate.promise, { name: "t-0" });
    const completedTasks = Array.from({ length: completedCount }, (_, index) => {
      const id = index + 1;

      return queue.add(() => id, { name: `t-${id}` });
    });
    const retainedNames = Array.from(
      { length: maxHistory },
      (_, index) => `t-${completedCount - maxHistory + 1 + index}`,
    );

    // 実行
    queue.resume();
    await Promise.all(completedTasks);
    const intermediate = queue.getSnapshot();
    gate.resolve();
    await earlyTask;
    const final = queue.getSnapshot();

    // 検証
    expect(intermediate.tasks.map((task) => task.name)).toStrictEqual(["t-0", ...retainedNames]);
    expect(intermediate.tasks).toHaveLength(maxHistory + 1);
    expect(
      intermediate.tasks.filter((task) => task.status === "fulfilled").map((task) => task.name),
    ).toStrictEqual(retainedNames);
    expect(intermediate.tasks[0]?.status).toBe("running");
    expect(intermediate.tasks.every(Object.isFrozen)).toBe(true);

    expect(final.tasks.map((task) => task.name)).toStrictEqual([
      "t-0",
      retainedNames[1],
      retainedNames[2],
    ]);
    expect(final.tasks).toHaveLength(maxHistory);
    expect(final.tasks.every((task) => task.status === "fulfilled")).toBe(true);
    expect(final.tasks.every(Object.isFrozen)).toBe(true);
  });

  test("大きな maxHistory では完了順の追い出しが登録順履歴の途中要素を削除する", async ({
    expect,
  }) => {
    // 準備
    const maxHistory = 1200;
    const taskCount = 1250;
    const firstCompletionIndex = 599;
    const queue = new NinjaQueue({
      maxHistory,
      concurrency: Infinity,
    });
    const gates = Array.from({ length: taskCount }, () => createDeferred<string>());
    const tasks = gates.map((gate, index) =>
      queue.add(() => gate.promise, { name: `t-${index + 1}` }),
    );
    const firstBatchIndices = [firstCompletionIndex];
    for (let index = 0; index < maxHistory; index += 1) {
      if (index !== firstCompletionIndex) {
        firstBatchIndices.push(index);
      }
    }

    // 実行
    const firstBatchTasks = firstBatchIndices.map((index) => {
      gates[index]!.resolve(`value-${index + 1}`);

      return tasks[index]!;
    });
    await Promise.all(firstBatchTasks);
    const middleEvictionIndex = maxHistory;
    gates[middleEvictionIndex]!.resolve(`value-${middleEvictionIndex + 1}`);
    await tasks[middleEvictionIndex]!;
    const afterMiddleEviction = queue.getSnapshot();
    for (let index = middleEvictionIndex + 1; index < taskCount; index += 1) {
      gates[index]!.resolve(`value-${index + 1}`);
    }
    await Promise.all(tasks.slice(middleEvictionIndex + 1));
    const final = queue.getSnapshot();

    // 検証
    const expectedAfterMiddleEviction = Array.from({ length: maxHistory + 1 }, (_, index) =>
      index === firstCompletionIndex ? undefined : `t-${index + 1}`,
    ).filter((name): name is string => name !== undefined);
    const fulfilledAfterMiddleEviction = afterMiddleEviction.tasks.filter(
      (task) => task.status === "fulfilled",
    );
    expect(fulfilledAfterMiddleEviction.map((task) => task.name)).toStrictEqual(
      expectedAfterMiddleEviction,
    );
    expect(fulfilledAfterMiddleEviction).toHaveLength(maxHistory);
    expect(afterMiddleEviction.tasks).toHaveLength(taskCount - 1);
    expect(afterMiddleEviction.tasks.some((task) => task.name === "t-600")).toBe(false);
    expect(afterMiddleEviction.tasks.every(Object.isFrozen)).toBe(true);

    const completionOrder = [
      ...firstBatchIndices,
      ...Array.from({ length: taskCount - maxHistory }, (_, offset) => maxHistory + offset),
    ];
    const expectedFinalNames = completionOrder
      .slice(completionOrder.length - maxHistory)
      .sort((a, b) => a - b)
      .map((index) => `t-${index + 1}`);
    expect(final.tasks.map((task) => task.name)).toStrictEqual(expectedFinalNames);
    expect(final.tasks).toHaveLength(maxHistory);
    expect(final.tasks.every((task) => task.status === "fulfilled")).toBe(true);
    expect(final.tasks.every(Object.isFrozen)).toBe(true);
  });
});

describe("遅延スナップショットの同一性と凍結", () => {
  test("queued・running・終端のイベント payload が購読者と getSnapshot の同一の凍結オブジェクトを共有する", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      autoStart: false,
      maxHistory: 1,
    });
    const subscriberSnapshots: QueueSnapshot[] = [];
    const queuedPayloads: TaskSnapshot[] = [];
    const startPayloads: TaskSnapshot[] = [];
    const fulfilledPayloads: TaskSnapshot[] = [];
    const settledPayloads: TaskSnapshot[] = [];
    queue.subscribe((snapshot) => {
      subscriberSnapshots.push(snapshot);
    });
    queue.on("task:queued", (task) => {
      queuedPayloads.push(task);
    });
    queue.on("task:start", (task) => {
      startPayloads.push(task);
    });
    queue.on("task:fulfilled", (task) => {
      fulfilledPayloads.push(task);
    });
    queue.on("task:settled", (task) => {
      settledPayloads.push(task);
    });
    const gate = createDeferred<string>();

    // 実行
    const taskPromise = queue.add(() => gate.promise, { name: "work" });
    const queuedSnapshot = queue.getSnapshot();
    queue.resume();
    const runningSnapshot = queue.getSnapshot();
    gate.resolve("done");
    const result = await taskPromise;
    const terminalSnapshot = queue.getSnapshot();

    // 検証
    expect(result).toBe("done");
    expect(queuedPayloads).toHaveLength(1);
    expect(startPayloads).toHaveLength(1);
    expect(fulfilledPayloads).toHaveLength(1);
    expect(settledPayloads).toHaveLength(1);

    const queuedPayload = queuedPayloads[0]!;
    const runningPayload = startPayloads[0]!;
    const terminalPayload = fulfilledPayloads[0]!;

    expect(Object.isFrozen(queuedPayload)).toBe(true);
    expect(queuedPayload.status).toBe("queued");
    expect(queuedSnapshot.tasks).toHaveLength(1);
    expect(queuedSnapshot.tasks[0]).toBe(queuedPayload);
    expect(subscriberSnapshots[0]).toBe(queuedSnapshot);
    expect(subscriberSnapshots[0]?.tasks[0]).toBe(queuedPayload);

    expect(Object.isFrozen(runningPayload)).toBe(true);
    expect(runningPayload).not.toBe(queuedPayload);
    expect(runningPayload.status).toBe("running");
    expect(runningSnapshot.tasks).toHaveLength(1);
    expect(runningSnapshot.tasks[0]).toBe(runningPayload);
    const runningSubscriberSnapshot = subscriberSnapshots.find(
      (snapshot) => snapshot.tasks[0]?.status === "running",
    );
    expect(runningSubscriberSnapshot).toBeDefined();
    expect(runningSubscriberSnapshot?.tasks[0]).toBe(runningPayload);
    expect(runningSnapshot).toBe(runningSubscriberSnapshot);
    expect(queuedPayload.status).toBe("queued");
    expect(Object.isFrozen(queuedPayload)).toBe(true);
    expect(queuedSnapshot.tasks[0]).toBe(queuedPayload);

    expect(Object.isFrozen(terminalPayload)).toBe(true);
    expect(terminalPayload.status).toBe("fulfilled");
    expect(terminalPayload.finishedAt).toBeTypeOf("number");
    expect(fulfilledPayloads[0]).toBe(settledPayloads[0]);
    expect(terminalPayload).not.toBe(runningPayload);
    expect(terminalPayload).not.toBe(queuedPayload);
    expect(terminalSnapshot.tasks).toHaveLength(1);
    expect(terminalSnapshot.tasks[0]).toBe(terminalPayload);
    const terminalSubscriberSnapshot = subscriberSnapshots.find(
      (snapshot) => snapshot.tasks[0]?.status === "fulfilled",
    );
    expect(terminalSubscriberSnapshot).toBeDefined();
    expect(terminalSubscriberSnapshot?.tasks[0]).toBe(terminalPayload);
    expect(terminalSnapshot).toBe(terminalSubscriberSnapshot);
    expect(Object.isFrozen(terminalSnapshot)).toBe(true);
    expect(Object.isFrozen(terminalSnapshot.tasks)).toBe(true);
    expect(runningPayload.status).toBe("running");
    expect(Object.isFrozen(runningPayload)).toBe(true);
    expect(queuedPayload.status).toBe("queued");
    expect(Object.isFrozen(queuedPayload)).toBe(true);
  });

  test("maxHistory 0 で購読者もリスナーもなくても遅延スナップショットは凍結され完了後に消える", async ({
    expect,
  }) => {
    // 準備
    const queue = new NinjaQueue({
      autoStart: false,
      maxHistory: 0,
    });
    const gate = createDeferred<number>();

    // 実行
    const taskPromise = queue.add(() => gate.promise, { name: "transient" });
    const queuedSnapshot = queue.getSnapshot();
    const queuedAgain = queue.getSnapshot();
    queue.resume();
    const runningSnapshot = queue.getSnapshot();
    gate.resolve(7);
    const value = await taskPromise;
    const completedSnapshot = queue.getSnapshot();

    // 検証
    expect(queuedAgain).toBe(queuedSnapshot);
    expect(Object.isFrozen(queuedSnapshot)).toBe(true);
    expect(Object.isFrozen(queuedSnapshot.tasks)).toBe(true);
    expect(queuedSnapshot.tasks).toHaveLength(1);
    const queuedTask = queuedSnapshot.tasks[0]!;
    expect(Object.isFrozen(queuedTask)).toBe(true);
    expect(queuedTask.name).toBe("transient");
    expect(queuedTask.status).toBe("queued");

    expect(value).toBe(7);
    expect(runningSnapshot).not.toBe(queuedSnapshot);
    expect(Object.isFrozen(runningSnapshot)).toBe(true);
    expect(Object.isFrozen(runningSnapshot.tasks)).toBe(true);
    expect(runningSnapshot.tasks).toHaveLength(1);
    const runningTask = runningSnapshot.tasks[0]!;
    expect(Object.isFrozen(runningTask)).toBe(true);
    expect(runningTask.id).toBe(queuedTask.id);
    expect(runningTask.status).toBe("running");
    expect(runningTask.startedAt).toBeTypeOf("number");
    expect(queuedTask.status).toBe("queued");
    expect(queuedSnapshot.tasks[0]).toBe(queuedTask);

    expect(completedSnapshot).not.toBe(runningSnapshot);
    expect(Object.isFrozen(completedSnapshot)).toBe(true);
    expect(Object.isFrozen(completedSnapshot.tasks)).toBe(true);
    expect(completedSnapshot.tasks).toStrictEqual([]);
    expect(completedSnapshot.isIdle).toBe(true);
  });
});
