import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_ROUNDS = 5;
const DEFAULT_SCALE = 1;
const WARMUP_ROUNDS = 2;
const DEFAULT_MODULE_PATH = fileURLToPath(new URL("../dist/index.js", import.meta.url));

const ABORT_STRING_TASKS = 3000;
const ABORT_STRING_CALLS = 500;

function parsePositiveInt(value, label) {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${label} must be a positive integer: ${value}`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${label} must be a positive integer: ${value}`);
  }
  return parsed;
}

function parseScale(value, label) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error(`${label} must be a finite number greater than or equal to 1: ${value}`);
  }
  return parsed;
}

function scaleCount(base, scale) {
  return Math.max(1, Math.round(base * scale));
}

function parseArgs(argv) {
  let modulePath;
  let json = false;
  let rounds;
  let scale;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      json = true;
    } else if (arg.startsWith("--rounds=")) {
      rounds = parsePositiveInt(arg.slice("--rounds=".length), "--rounds");
    } else if (arg === "--rounds") {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error("--rounds requires a value");
      }
      rounds = parsePositiveInt(value, "--rounds");
      index += 1;
    } else if (arg.startsWith("--scale=")) {
      scale = parseScale(arg.slice("--scale=".length), "--scale");
    } else if (arg === "--scale") {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error("--scale requires a value");
      }
      scale = parseScale(value, "--scale");
      index += 1;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (modulePath === undefined) {
      modulePath = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  if (rounds === undefined) {
    const envValue = process.env.BENCH_ROUNDS;
    if (envValue !== undefined && envValue !== "") {
      rounds = parsePositiveInt(envValue, "BENCH_ROUNDS");
    }
  }

  if (scale === undefined) {
    const envValue = process.env.BENCH_SCALE;
    if (envValue !== undefined && envValue !== "") {
      scale = parseScale(envValue, "BENCH_SCALE");
    }
  }

  return {
    json,
    scale: scale ?? DEFAULT_SCALE,
    rounds: rounds ?? DEFAULT_ROUNDS,
    modulePath,
  };
}

function buildUnboundedScenario(NinjaQueue, scale) {
  const tasks = scaleCount(3000, scale);
  return {
    ops: tasks,
    async run() {
      const queue = new NinjaQueue({
        maxHistory: 0,
        concurrency: Infinity,
      });
      const promises = [];
      const start = performance.now();
      for (let index = 0; index < tasks; index += 1) {
        promises.push(queue.add(() => 1));
      }
      await Promise.all(promises);
      return performance.now() - start;
    },
    name: "unbounded-throughput",
    tasks,
    opsUnit: "task",
  };
}

function buildLimitedPriorityDrainScenario(NinjaQueue, scale) {
  const tasks = scaleCount(2000, scale);
  return {
    ops: tasks,
    async run() {
      const queue = new NinjaQueue({
        autoStart: false,
        maxHistory: 0,
        concurrency: 64,
      });
      const promises = [];
      const start = performance.now();
      for (let index = 0; index < tasks; index += 1) {
        promises.push(queue.add(() => 1, { priority: index % 7 }));
      }
      queue.resume();
      await Promise.all(promises);
      return performance.now() - start;
    },
    name: "limited-priority-drain",
    tasks,
    opsUnit: "task",
  };
}

function buildPausedEnqueueScenario(NinjaQueue, scale) {
  const tasks = scaleCount(3000, scale);
  return {
    ops: tasks,
    async run() {
      const queue = new NinjaQueue({
        autoStart: false,
        maxHistory: 0,
      });
      const promises = [];
      const start = performance.now();
      for (let index = 0; index < tasks; index += 1) {
        promises.push(queue.add(() => 1));
      }
      const elapsedMs = performance.now() - start;
      queue.abortAll();
      await Promise.allSettled(promises);
      return elapsedMs;
    },
    name: "paused-enqueue",
    tasks,
    opsUnit: "task",
  };
}

function buildPublishSubscribersScenario(NinjaQueue, scale) {
  const tasks = scaleCount(2000, scale);
  return {
    ops: tasks,
    async run() {
      const queue = new NinjaQueue({
        maxHistory: 0,
        concurrency: 32,
      });
      let notifications = 0;
      queue.subscribe(() => {
        notifications += 1;
      });
      const promises = [];
      const start = performance.now();
      for (let index = 0; index < tasks; index += 1) {
        promises.push(queue.add(() => 1));
      }
      await Promise.all(promises);
      const elapsedMs = performance.now() - start;
      if (notifications === 0) {
        throw new Error("publish-subscribers received no notifications");
      }
      return elapsedMs;
    },
    name: "publish-subscribers",
    tasks,
    opsUnit: "task",
  };
}

function buildHistorySnapshotScenario(NinjaQueue, scale) {
  const tasks = scaleCount(2000, scale);
  const maxHistory = Math.min(tasks, scaleCount(750, scale));
  return {
    ops: tasks,
    async run() {
      const queue = new NinjaQueue({
        maxHistory,
        concurrency: 64,
      });
      let notifications = 0;
      queue.subscribe(() => {
        notifications += 1;
      });
      const promises = [];
      const start = performance.now();
      for (let index = 0; index < tasks; index += 1) {
        promises.push(queue.add(() => 1));
      }
      await Promise.all(promises);
      const elapsedMs = performance.now() - start;
      const snapshot = queue.getSnapshot();
      if (notifications === 0) {
        throw new Error("history-snapshot-subscribe received no notifications");
      }
      if (snapshot.tasks.length !== maxHistory) {
        throw new Error(
          `history-snapshot-subscribe expected ${maxHistory} history tasks, got ${snapshot.tasks.length}`,
        );
      }
      return elapsedMs;
    },
    name: "history-snapshot-subscribe",
    tasks,
    opsUnit: "task",
  };
}

function buildConflictPolicyScenario(NinjaQueue, scale) {
  const tasks = scaleCount(3000, scale);
  return {
    ops: tasks,
    async run() {
      const queue = new NinjaQueue({
        autoStart: false,
        maxHistory: 0,
      });
      const promises = [];
      const start = performance.now();
      for (let index = 0; index < tasks; index += 1) {
        promises.push(
          queue.add(() => 1, {
            name: `unique-task-${index}`,
            conflictPolicy: "ignore",
          }),
        );
      }
      const elapsedMs = performance.now() - start;
      queue.abortAll();
      await Promise.allSettled(promises);
      return elapsedMs;
    },
    name: "conflict-policy-names",
    tasks,
    opsUnit: "task",
  };
}

function buildAbortStringScenario(NinjaQueue, scale) {
  const tasks = scaleCount(ABORT_STRING_TASKS, scale);
  const calls = scaleCount(ABORT_STRING_CALLS, scale);
  return {
    ops: calls,
    async run() {
      const queue = new NinjaQueue({
        autoStart: false,
        maxHistory: 0,
      });
      const promises = [];
      for (let index = 0; index < tasks; index += 1) {
        promises.push(queue.add(() => 1, { name: `abort-task-${index}` }));
      }
      const start = performance.now();
      let aborted = 0;
      for (let index = 0; index < calls; index += 1) {
        aborted += queue.abort("missing-name");
      }
      const elapsedMs = performance.now() - start;
      queue.abortAll();
      await Promise.allSettled(promises);
      if (aborted !== 0) {
        throw new Error(`abort-string expected 0 matches, got ${aborted}`);
      }
      return elapsedMs;
    },
    name: "abort-string",
    tasks,
    opsUnit: "abort-call",
  };
}

function buildWaitAllScenario(NinjaQueue, scale) {
  const tasks = scaleCount(2000, scale);
  return {
    ops: tasks,
    async run() {
      const queue = new NinjaQueue({
        maxHistory: 0,
        concurrency: 64,
      });
      const promises = [];
      const start = performance.now();
      for (let index = 0; index < tasks; index += 1) {
        promises.push(queue.add(() => 1));
      }
      const waitPromise = queue.waitAll();
      const [, summary] = await Promise.all([Promise.all(promises), waitPromise]);
      const elapsedMs = performance.now() - start;
      if (summary.total !== tasks || summary.fulfilled !== tasks) {
        throw new Error(
          `wait-all expected total=${tasks} fulfilled=${tasks}, got total=${summary.total} fulfilled=${summary.fulfilled}`,
        );
      }
      return elapsedMs;
    },
    name: "wait-all",
    tasks,
    opsUnit: "task",
  };
}

function buildBulkAbortScenario(NinjaQueue, scale) {
  const tasks = scaleCount(2000, scale);
  return {
    ops: tasks,
    async run() {
      const queue = new NinjaQueue({
        autoStart: false,
        maxHistory: 0,
      });
      const promises = [];
      for (let index = 0; index < tasks; index += 1) {
        promises.push(queue.add(() => 1, { name: `bulk-task-${index}` }));
      }
      const start = performance.now();
      const aborted = queue.abortAll();
      const elapsedMs = performance.now() - start;
      await Promise.allSettled(promises);
      if (aborted !== tasks) {
        throw new Error(`bulk-abort expected ${tasks} aborted, got ${aborted}`);
      }
      return elapsedMs;
    },
    name: "bulk-abort",
    tasks,
    opsUnit: "task",
  };
}

function buildEventsListenersScenario(NinjaQueue, scale) {
  const tasks = scaleCount(2000, scale);
  return {
    ops: tasks,
    async run() {
      const queue = new NinjaQueue({
        maxHistory: 0,
        concurrency: 64,
      });
      const counts = {
        start: 0,
        queued: 0,
        settled: 0,
      };
      queue.on("task:queued", () => {
        counts.queued += 1;
      });
      queue.on("task:start", () => {
        counts.start += 1;
      });
      queue.on("task:settled", () => {
        counts.settled += 1;
      });
      const promises = [];
      const start = performance.now();
      for (let index = 0; index < tasks; index += 1) {
        promises.push(queue.add(() => 1));
      }
      await Promise.all(promises);
      const elapsedMs = performance.now() - start;
      if (counts.queued !== tasks || counts.start !== tasks || counts.settled !== tasks) {
        throw new Error(
          `events-listeners expected ${tasks} of each event, got queued=${counts.queued} start=${counts.start} settled=${counts.settled}`,
        );
      }
      return elapsedMs;
    },
    name: "events-listeners",
    tasks,
    opsUnit: "task",
  };
}

const SCENARIO_FACTORIES = [
  buildUnboundedScenario,
  buildLimitedPriorityDrainScenario,
  buildPausedEnqueueScenario,
  buildPublishSubscribersScenario,
  buildHistorySnapshotScenario,
  buildConflictPolicyScenario,
  buildAbortStringScenario,
  buildWaitAllScenario,
  buildBulkAbortScenario,
  buildEventsListenersScenario,
];

async function runSanityChecks(NinjaQueue) {
  const checks = [];

  const order = [];
  const contextFrozen = [];
  const orderQueue = new NinjaQueue({
    autoStart: false,
    maxHistory: 0,
    concurrency: 1,
  });
  const orderTasks = [
    ["priority-5-first", 5],
    ["priority-1", 1],
    ["priority-5-second", 5],
    ["priority-3", 3],
  ].map(([name, priority]) =>
    orderQueue.add(
      (context) => {
        order.push(name);
        contextFrozen.push(Object.isFrozen(context));
        return name;
      },
      {
        name,
        priority,
      },
    ),
  );
  orderQueue.resume();
  const orderValues = await Promise.all(orderTasks);
  assert.deepEqual(order, ["priority-5-first", "priority-5-second", "priority-3", "priority-1"]);
  assert.deepEqual(orderValues, [
    "priority-5-first",
    "priority-1",
    "priority-5-second",
    "priority-3",
  ]);
  assert.ok(contextFrozen.every(Boolean));
  checks.push({
    ok: true,
    name: "priority-fifo-order",
  });

  const freezeQueue = new NinjaQueue({
    autoStart: false,
    maxHistory: 2,
  });
  const freezeTask = freezeQueue.add(() => 42, { name: "freeze-check" });
  const frozenBefore = freezeQueue.getSnapshot();
  assert.equal(Object.isFrozen(frozenBefore), true);
  assert.equal(Object.isFrozen(frozenBefore.tasks), true);
  assert.equal(frozenBefore.tasks.length, 1);
  assert.equal(Object.isFrozen(frozenBefore.tasks[0]), true);
  assert.throws(() => {
    frozenBefore.isPaused = false;
  }, TypeError);
  freezeQueue.resume();
  assert.equal(await freezeTask, 42);
  const frozenAfter = freezeQueue.getSnapshot();
  assert.equal(Object.isFrozen(frozenAfter), true);
  assert.equal(Object.isFrozen(frozenAfter.tasks), true);
  assert.equal(frozenAfter.tasks.length, 1);
  assert.equal(frozenAfter.tasks[0].status, "fulfilled");
  assert.equal(Object.isFrozen(frozenAfter.tasks[0]), true);
  checks.push({
    ok: true,
    name: "snapshots-frozen",
  });

  const waitQueue = new NinjaQueue({
    maxHistory: 0,
    concurrency: 1,
  });
  const waitFulfilled = waitQueue.add(() => "ok");
  const waitRejected = waitQueue.add(() => {
    throw new Error("expected failure");
  });
  const summary = await waitQueue.waitAll();
  const waitResults = await Promise.allSettled([waitFulfilled, waitRejected]);
  assert.deepEqual(summary, {
    total: 2,
    aborted: 0,
    rejected: 1,
    fulfilled: 1,
  });
  assert.equal(waitResults[0].status, "fulfilled");
  assert.equal(waitResults[0].value, "ok");
  assert.equal(waitResults[1].status, "rejected");
  assert.equal(waitResults[1].reason.message, "expected failure");
  checks.push({
    ok: true,
    name: "wait-all-summary",
  });

  const abortQueue = new NinjaQueue({
    autoStart: false,
    maxHistory: 0,
  });
  const abortedTasks = [
    abortQueue.add(() => 1, { name: "abort-a" }),
    abortQueue.add(() => 2, { name: "abort-b" }),
  ];
  const matchedAborts = abortQueue.abort("abort-a", "stopped");
  const cleanupAborts = abortQueue.abortAll("cleanup");
  const abortResults = await Promise.allSettled(abortedTasks);
  assert.equal(matchedAborts, 1);
  assert.equal(cleanupAborts, 1);
  assert.equal(abortResults[0].status, "rejected");
  assert.equal(abortResults[0].reason, "stopped");
  assert.equal(abortResults[1].status, "rejected");
  assert.equal(abortResults[1].reason, "cleanup");
  checks.push({
    ok: true,
    name: "abort-matching",
  });

  const conflictQueue = new NinjaQueue({
    autoStart: false,
    maxHistory: 0,
  });
  const conflictFirst = conflictQueue.add(() => 1, { name: "duplicate" });
  const conflictSecond = conflictQueue.add(() => 2, {
    name: "duplicate",
    conflictPolicy: "ignore",
  });
  const conflictCleanup = conflictQueue.abortAll();
  const conflictResults = await Promise.allSettled([conflictFirst, conflictSecond]);
  assert.equal(conflictCleanup, 1);
  assert.equal(conflictResults[0].status, "rejected");
  assert.equal(conflictResults[1].status, "rejected");
  assert.equal(conflictResults[1].reason.name, "TaskIgnoredError");
  checks.push({
    ok: true,
    name: "conflict-ignore",
  });

  return checks;
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[middle - 1] + sorted[middle]) / 2;
  }
  return sorted[middle];
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

async function benchmarkScenario(factory, NinjaQueue, rounds, scale) {
  const scenario = factory(NinjaQueue, scale);

  for (let round = 0; round < WARMUP_ROUNDS; round += 1) {
    await scenario.run();
  }

  const samplesMs = [];
  for (let round = 0; round < rounds; round += 1) {
    samplesMs.push(await scenario.run());
  }

  const medianMs = median(samplesMs);
  const meanMs = mean(samplesMs);
  const minMs = Math.min(...samplesMs);
  const maxMs = Math.max(...samplesMs);
  const msPerOp = medianMs / scenario.ops;
  const opsPerSec = scenario.ops / (medianMs / 1000);

  return {
    ops: scenario.ops,
    name: scenario.name,
    maxMs,
    minMs,
    tasks: scenario.tasks,
    meanMs,
    rounds,
    msPerOp,
    opsUnit: scenario.opsUnit,
    medianMs,
    opsPerSec,
    samplesMs,
  };
}

function formatMs(value) {
  return value.toFixed(3);
}

function formatMsPerOp(value) {
  if (value < 0.001) {
    return value.toExponential(3);
  }
  return value.toFixed(4);
}

function formatOpsPerSec(value) {
  return Math.round(value).toLocaleString("en-US");
}

function renderTable(results) {
  const headers = ["scenario", "tasks", "ops", "unit", "median ms", "ms/op", "ops/sec"];
  const rows = results.map((result) => [
    result.name,
    String(result.tasks),
    String(result.ops),
    result.opsUnit,
    formatMs(result.medianMs),
    formatMsPerOp(result.msPerOp),
    formatOpsPerSec(result.opsPerSec),
  ]);
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map((row) => row[column].length)),
  );
  const formatRow = (row) =>
    row
      .map((cell, column) =>
        column === 0 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]),
      )
      .join("  ");
  const lines = [
    formatRow(headers),
    formatRow(widths.map((width) => "-".repeat(width))),
    ...rows.map(formatRow),
  ];
  return lines.join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const modulePath =
    args.modulePath === undefined
      ? DEFAULT_MODULE_PATH
      : path.resolve(process.cwd(), args.modulePath);
  const loaded = await import(pathToFileURL(modulePath).href);
  if (typeof loaded.NinjaQueue !== "function") {
    throw new Error(`Module does not export NinjaQueue: ${modulePath}`);
  }

  const sanityChecks = await runSanityChecks(loaded.NinjaQueue);
  const results = [];
  for (const factory of SCENARIO_FACTORIES) {
    results.push(await benchmarkScenario(factory, loaded.NinjaQueue, args.rounds, args.scale));
  }

  const cpus = os.cpus();
  const report = {
    scale: args.scale,
    module: modulePath,
    rounds: args.rounds,
    sanity: {
      ok: sanityChecks.every((check) => check.ok),
      checks: sanityChecks,
    },
    runtime: {
      v8: process.versions.v8,
      cpu: cpus[0]?.model ?? "unknown",
      arch: os.arch(),
      node: process.version,
      release: os.release(),
      platform: os.platform(),
      logicalCpus: cpus.length,
    },
    scenarios: results,
    warmupRounds: WARMUP_ROUNDS,
  };

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }

  const lines = [
    "ninja-queue benchmark",
    `module: ${report.module}`,
    `runtime: node ${report.runtime.node} (v8 ${report.runtime.v8}), ${report.runtime.platform} ${report.runtime.release} ${report.runtime.arch}`,
    `cpu: ${report.runtime.cpu} (${report.runtime.logicalCpus} logical CPUs)`,
    `rounds: ${report.rounds} measured, ${report.warmupRounds} warmup`,
    `scale: ${report.scale}`,
    `sanity: passed (${sanityChecks.length} checks)`,
    "",
    renderTable(results),
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
}
