# ninja-queue

Priority-aware asynchronous task queue with concurrency control, cancellation, timeouts, conflict policies, graceful shutdown, and observable snapshots.

[Documentation](https://tai-kun.github.io/ninja-queue/en/)

## Features

- **Concurrency control**: Limit active tasks with `concurrency` (`Infinity` by default) and adjust the limit dynamically via `setConcurrency()`.
- **Priority & FIFO ordering**: Higher `priority` tasks start first, while equal-priority tasks run in FIFO order.
- **Pause & resume**: Start paused with `autoStart: false`, or control execution at runtime using `pause()` and `resume()`.
- **Cancellation & `AbortSignal`**: Cancel individual tasks via `TaskPromise.cancel()`, link external `AbortSignal` instances, or bulk-abort with `abort()`, `abortAll()`, and `clearQueue()`.
- **Timeouts**: Configure queue-wide `defaultTimeoutMs` or per-task `timeoutMs`, rejecting timed-out tasks with `TaskTimeoutError`.
- **Conflict policies**: Control duplicate named tasks with `"allow"` (default), `"replace"`, or `"ignore"` (rejects with `TaskIgnoredError`).
- **Closing & graceful shutdown**: Close new task intake with `close()` (rejecting new additions with `QueueClosedError`) and reopen with `reopen()`, enabling deterministic graceful shutdown (`queue.close(); await queue.waitAll();`).
- **Waiting & draining**: Await matching tasks with `wait()` or all tasks with `waitAll()`, including structured `WaitSummary` counts.
- **Events & immutable snapshots**: Subscribe to lifecycle events with `on()` (including `"close"`) or frozen `QueueSnapshot` updates (including `isClosed`) with `subscribe()` and `getSnapshot()`.
- **ESM-only & cross-runtime**: Pure ESM package with TypeScript declarations for Node.js `>= 22.0.0` and modern browsers.

## Installation

```sh
pnpm add ninja-queue
```

```sh
npm install ninja-queue
```

## Quick Start

```ts
import { NinjaQueue, TaskTimeoutError } from "ninja-queue";

const queue = new NinjaQueue({
  concurrency: 2,
  defaultTimeoutMs: 5_000,
});

const stopObserving = queue.subscribe((snapshot) => {
  console.log(`running=${snapshot.runningCount} queued=${snapshot.queuedCount} closed=${snapshot.isClosed}`);
});

const offSettled = queue.on("task:settled", (task) => {
  console.log(`${task.name ?? task.id}: ${task.status}`);
});

const offClose = queue.on("close", () => {
  console.log("Queue closed, waiting for remaining tasks...");
});

const controller = new AbortController();

const fetchTask = queue.add(
  async ({ signal }) => {
    const response = await fetch("https://example.com/data", { signal });
    return response.json();
  },
  {
    name: "fetch-data",
    priority: 10,
    conflictPolicy: "replace",
  },
);

const backgroundTask = queue.add(
  async ({ signal }) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    if (signal.aborted) {
      throw signal.reason;
    }
    return "done";
  },
  { signal: controller.signal },
);

backgroundTask.cancel();

try {
  await fetchTask;
} catch (error) {
  if (error instanceof TaskTimeoutError) {
    console.error(`Timed out after ${error.timeoutMs}ms`);
  }
}

queue.close();
const summary = await queue.waitAll();
console.log(summary);

stopObserving();
offSettled();
offClose();
```

## API Overview

### `new NinjaQueue(options?)`

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `concurrency` | `number` | `Infinity` | Maximum concurrent running tasks (`Infinity` or integer `>= 1`). |
| `autoStart` | `boolean` | `true` | Whether queued tasks start automatically. |
| `maxHistory` | `number` | `0` | Number of terminal task snapshots retained in `getSnapshot().tasks`. |
| `defaultConflictPolicy` | `ConflictPolicy` | `"allow"` | Default policy (`"allow"`, `"replace"`, or `"ignore"`) for named tasks. |
| `defaultTimeoutMs` | `number` | `undefined` | Default execution timeout in milliseconds (`>= 0`). |

### `NinjaQueue` Methods

| Method | Description |
| --- | --- |
| `add(fn, options?)` | Enqueues a task and returns a cancellable `TaskPromise<T>` (rejects with `QueueClosedError` if closed). |
| `pause()` | Pauses starting queued tasks without aborting running ones. |
| `resume()` | Resumes starting queued tasks up to `concurrency`. |
| `close()` | Closes new task intake, emits `"close"`, and rejects subsequent `add()` calls with `QueueClosedError`. |
| `reopen()` | Re-opens a closed queue to accept new tasks. |
| `setConcurrency(concurrency)` | Updates the concurrency limit and starts queued tasks if capacity allows. |
| `abort(matcher, reason?)` | Aborts queued or running tasks matching a name, `RegExp`, or predicate. |
| `abortAll(reason?)` | Aborts all queued and running tasks. |
| `clearQueue(reason?)` | Aborts only queued tasks that have not started yet. |
| `wait(matcher, options?)` | Resolves with a `WaitSummary` once matching tasks settle. |
| `waitAll(options?)` | Resolves with a `WaitSummary` once all active tasks settle. |
| `getSnapshot()` | Returns the current frozen `QueueSnapshot` (including `isClosed`). |
| `on(event, listener)` | Subscribes to a `QueueEventMap` event (`"task:queued"`, `"task:start"`, `"task:fulfilled"`, `"task:rejected"`, `"task:aborted"`, `"task:settled"`, `"close"`, `"idle"`) and returns an unsubscribe function. |
| `subscribe(listener)` | Subscribes to `QueueSnapshot` updates and returns an unsubscribe function. |

### Error Classes

| Class | Extends | Description |
| --- | --- | --- |
| `NinjaQueueError` | `Error` | Base error class for all `ninja-queue` errors. |
| `TaskAbortedError` | `NinjaQueueError` | Default reason used when a task is cancelled or aborted without a custom reason. |
| `TaskTimeoutError` | `NinjaQueueError` | Used when a task exceeds its timeout; exposes `timeoutMs: number`. |
| `TaskIgnoredError` | `NinjaQueueError` | Thrown when a named task is rejected under `conflictPolicy: "ignore"`; exposes `taskName: string`. |
| `QueueClosedError` | `NinjaQueueError` | Thrown when attempting to add a task to a closed queue via `close()`. |

## License

MIT
