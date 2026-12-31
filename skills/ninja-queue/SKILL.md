---
name: ninja-queue
description: "Use when implementing, configuring, debugging, or testing an asynchronous task queue with ninja-queue. Covers concurrency limits, priority, cancellation and timeouts, conflict policies, waiting and events, snapshot subscriptions, and error classes and validation."
---

# ninja-queue

## Overview

`ninja-queue` is an asynchronous task queue library with concurrency limits, priority, cancellation, timeouts, conflict control, completion waiting, and immutable snapshot subscriptions. It is ESM-only (`"type": "module"`), runs on Node.js `>=22.0.0` and modern browsers, and is built on standard Web APIs and `ninja-promise`. It ships with TypeScript types and is tree-shakeable thanks to `"sideEffects": false`. `valibot` (`>=0.28.0 <2.0.0`) is a regular dependency.

## Installation

```sh
npm i ninja-queue
```

## Basic Usage

```ts
import { NinjaQueue } from "ninja-queue";

const queue = new NinjaQueue({ concurrency: 2, defaultTimeoutMs: 5000 });
const task = queue.add(({ signal }) => fetch("https://example.com", { signal }), {
  name: "fetch-data",
  priority: 10,
});
const result = await task;
console.log(result, queue.getSnapshot().tasks.length, await queue.waitAll());
```

- `new NinjaQueue(options?)` defaults to `concurrency: Infinity`, `autoStart: true`, `maxHistory: 0`, and `defaultConflictPolicy: "allow"`.
- `add(fn, options?)` passes a `TaskContext` (unique `id`, optional `name`, `signal`) and returns a `TaskPromise<T>`, which is a `NinjaPromise<T>` with `cancel(reason?)` added. You can obtain the result via `await` and synchronously inspect `status` (`"pending" | "fulfilled" | "rejected"`).
- `waitAll()` tracks **only active tasks (`"queued"` / `"running"`) at the time of the call**, so awaiting the tasks first causes it to resolve immediately with 0 tasks. `getSnapshot().tasks` includes active tasks and at most `maxHistory` settled tasks.

## Scheduling

- `concurrency` defaults to `Infinity` and accepts only `Infinity` or an integer greater than or equal to `1` (invalid values throw `RangeError`). The same applies to `setConcurrency(value)`, which is a no-op when given the same value. Increasing it starts queued tasks immediately (unless the queue is paused); decreasing it does not interrupt running tasks and suppresses new starts until held slots fall below the limit.
- `priority` defaults to `0` and accepts only finite numbers, including negative numbers and fractions (non-finite numbers throw `RangeError`). Tasks run in descending numeric order, with ties broken by registration order (FIFO).
- `autoStart: false` initializes the queue with `isPaused: true`. `pause()` suppresses new starts while running tasks continue; `resume()` starts queued tasks up to the concurrency limit. Both are idempotent.
- `pause()` / `resume()` (execution) and `close()` / `reopen()` (admission) are orthogonal: `close()` does not change `isPaused`, and `reopen()` does not lift the pause. If tasks are queued after `close()` while the queue is paused, `waitAll()` does not complete until `resume()` is called or those queued tasks are aborted (running tasks continue to completion).
- `isPaused` indicates suppression of new starts, and `isIdle` indicates whether there are zero active tasks and zero held slots. A paused queue with no tasks has both `true`; if any task is queued, running, or holding a slot, `isIdle: false`.

## Cancellation and Timeouts

### Individual cancellation and external signals

- `task.cancel(reason?)` aborts only `"queued"` / `"running"` tasks; omitting `reason` or passing `undefined` uses `new TaskAbortedError()`, while explicit values such as `null` are preserved. It is a no-op in terminal states.
- The external `AbortSignal` in `options.signal` is linked to the task; if already aborted, `add()` returns a rejected `TaskPromise` with `signal.reason` without registration or events.
- `context.signal` comes from a per-task internal `AbortController` (not `AbortSignal.any()`). Reasons from the external `signal`, timeouts, `cancel()`, `abort()`, and `replace` are all reflected, and external listeners are removed on settlement, so aborting the external `AbortController` after completion is harmless.

### Bulk abort, clearing, and matchers

- `abort(matcher, reason?)` aborts matching `"queued"` / `"running"` tasks, `abortAll(reason?)` aborts all active tasks, and `clearQueue(reason?)` aborts only `"queued"` tasks; each returns the number of aborted tasks. When `reason` is omitted, `new TaskAbortedError()` is used.
- `TaskMatcher` is one of `string` (exact name match), `RegExp` (name match; unnamed tasks never match), or `(task: Readonly<TaskSnapshot>) => boolean`; any other value synchronously throws `TypeError`.
- `RegExp` is cloned and its `lastIndex` is reset to `0` for each test, so the original `lastIndex` is not mutated and the matcher remains reusable with the `g` / `y` flags. Exceptions thrown by a predicate propagate synchronously, and queued tasks are prevented from starting during a bulk abort.

### Timeouts

- `defaultTimeoutMs` sets the queue-wide timeout (a finite number greater than or equal to `0`; invalid values throw `RangeError` in the constructor). Counting starts when the task enters `"running"`, and the task and `context.signal` are aborted with `new TaskTimeoutError({ timeoutMs })` (the timer is cleared on completion).
- With `defaultTimeoutMs: 0`, after `"task:start"` and snapshot publishing, the task is aborted with `TaskTimeoutError` (`timeoutMs: 0`) before `fn` runs (an earlier abort inside `"task:start"` takes precedence).
- Timeouts exceeding `2^31 - 1` ms (`2,147,483,647` ms) are rescheduled in chunks of at most `2,147,483,647` ms to avoid `setTimeout` overflow.

### Slot retention after abort

- Aborting a running task after `fn` has been invoked makes the `TaskPromise` reject immediately with the abort reason and the snapshot becomes `"aborted"`, but the `runningCount` slot is retained until the processing in `fn` settles. Even with `maxHistory: 0`, the task merely disappears from `tasks`, while `runningCount > 0` and `isIdle: false` remain.
- On settlement, the slot is released and subsequent tasks start; even if the task rejects later, the abort reason is preserved. Aborting while `"queued"`, or aborting a `"running"` task before `fn` is invoked (`defaultTimeoutMs: 0`, inside `"task:start"`), does not retain a slot.

## Conflict Policies

- Policies conflict only with **active (`"queued"` / `"running"`) tasks of the same name** among tasks given a `name`; they never conflict with settled history.
- `"allow"` (default) registers the task without restriction. `"ignore"`, when an active task with the same name exists, does not register the task and returns a rejected `TaskPromise` with `TaskIgnoredError` (`taskName`, `meta: { taskName }`), without changing events or snapshots; `cancel()` is a no-op.
- `"replace"` aborts active tasks with the same name using `new TaskAbortedError()` before registering the new task. It suppresses queued task starts and repeats up to 100 abort passes to handle reentrancy. While the old task is cleaning up, the new task's start is delayed by slot retention only when no concurrency slot is free (if a slot is free, the new task starts even while the old task retains its slot). Cleanup should use `context.signal`.
- `defaultConflictPolicy` can be overridden via `conflictPolicy` in `add()`; without a `name`, the policy is always `"allow"` (invalid `conflictPolicy` values are still validated).
- The order of checks in `add()` is: `fn` and options validation, closed state (`QueueClosedError`), pre-aborted `options.signal` (`signal.reason`), and conflict policy. If the queue is closed and the signal is also pre-aborted, `QueueClosedError` takes precedence; if the signal is pre-aborted, the rejection reason is `signal.reason` without conflict policy side effects. Reentrancy during `"replace"` is also rechecked right before registration.

## Waiting, Events, and Snapshots

### `wait()` and `waitAll()`

- `wait(matcher, options?)` tracks only active tasks matching `matcher` at the time of the call, waits until all of them reach terminal states, and returns a `WaitSummary` (`total`, `aborted`, `rejected`, `fulfilled`). Tasks added while waiting are not tracked.
- `waitAll(options?)` is equivalent to `wait(() => true)` over all active tasks and resolves immediately when there are zero. Failures and aborts are also counted, but task failures do not reject the wait.
- `matcher` is the same as for `abort()`, and invalid values synchronously throw `TypeError`; exceptions thrown by a predicate clean up the wait state and listeners before propagating synchronously. However, if `WaitOptions.signal` is aborted while `wait()` is evaluating the predicate, the wait promise rejects with `signal.reason` and the predicate exception does not propagate. `WaitOptions.signal` aborts only the wait: if already aborted, it rejects immediately with `signal.reason`, and aborting it while waiting rejects only the wait promise while tasks continue running. Listeners are removed when the wait ends.

### Graceful shutdown with `close()` and `reopen()`

- `close()` closes admission with `isClosed: true` and a `"close"` event while letting existing tasks continue (idempotent). Calling `add()` while closed returns a rejected `TaskPromise` with `QueueClosedError` without registration, events, or history changes. `clearQueue()` / `abortAll()` remain available after closing, and `reopen()` reopens admission with `isClosed: false` (idempotent, no event).
- For graceful shutdown, call `waitAll()` after `close()`.

### Events with `on()`

`on(event, listener)` returns an unsubscribe function. The events are `"task:queued"`, `"task:start"`, `"task:fulfilled"`, `"task:rejected"`, `"task:aborted"`, `"task:settled"`, `"close"`, and `"idle"`. Task events receive `(task: Readonly<TaskSnapshot>)`; `fulfilled` / `rejected` / `aborted` receive `value` / `error` / `reason` (`unknown`) as the second argument, and `close` / `idle` receive no arguments.

- The order is queued, start (only when execution begins), terminal, settled; a task aborted while still `"queued"` does not pass through `"task:start"`. `"idle"` fires when there are no active tasks and no held slots and `isIdle` becomes `true`.
- Identical function references are deduplicated and unsubscribe functions are idempotent; exceptions from listeners are isolated. The set is copied at emit time, so listeners added during emission are not called for that emission. The `TaskSnapshot` in the payload is frozen and identical to the corresponding element in `getSnapshot().tasks` or `subscribe()`; terminal events and `"task:settled"` also share the same `TaskSnapshot`.

### Snapshots, `subscribe()`, and `maxHistory`

- `QueueSnapshot`, the `tasks` array, each `TaskSnapshot`, and `TaskContext` are frozen with `Object.freeze()`, and `getSnapshot()` returns the same reference while the state is unchanged. `QueueSnapshot` has `tasks`, `isIdle`, `isClosed`, `isPaused`, `concurrency`, `queuedCount`, and `runningCount`; `runningCount` includes tasks waiting to clean up after an abort.
- `subscribe(listener)` notifies only when state changes and returns an unsubscribe function. Identical functions are deduplicated, listener exceptions are isolated, and all subscribers receive the same reference within a single notification pass. If the state changes during notification, the next pass notifies a newer snapshot, repeating up to 100 passes; after that, it notifies everyone once with the final snapshot and stops.
- `maxHistory` defaults to `0` and retains no settled tasks; if `1` or greater, it retains up to `maxHistory` most recently completed (settled / aborted) tasks and evicts the oldest completed task first. Active tasks are always included, and the order of `tasks` is currently registration order but is not a public contract, so sort explicitly by `createdAt` or similar if you need a display order.

## Errors and Validation

### Error classes and localization

All errors are subclasses of `NinjaQueueError` (extending `Error` / `I18nErrorBase`, with `meta`), set `name` to the class name, preserve `cause`, and cannot have their message changed via the constructor.

- `TaskAbortedError(options?: ErrorOptions)`: `"Task was aborted"`.
- `TaskTimeoutError(args)`: accepts `TaskTimeoutErrorArgs` (`{ readonly timeoutMs: number } & ErrorOptions`) and has `readonly timeoutMs` and `meta`. Defaults to `` `Task timed out after ${timeoutMs}ms` ``.
- `TaskIgnoredError(args)`: accepts `TaskIgnoredErrorArgs` (`{ readonly taskName: string } & ErrorOptions`) and has `readonly taskName` and `meta`. Defaults to `` `Task "${taskName}" was ignored due to conflictPolicy: "ignore"` ``.
- `QueueClosedError(options?: ErrorOptions)`: `"Queue is closed"`.
- `setErrorMessage` is re-exported, and the language is switched with Valibot's `setGlobalConfig({ lang })` (default `"en"`, `"ja"` registered; takes effect from the next `.message` read).

### Validation and rejected `TaskPromise`

- The constructor synchronously throws `RangeError` for an invalid `concurrency` (anything other than `Infinity` or an integer `>= 1`), `maxHistory` (anything other than an integer `>= 0`), `defaultTimeoutMs` (anything other than a finite number `>= 0`), or `defaultConflictPolicy` (anything other than the 3 policies), and `setConcurrency()` behaves the same. `add()` throws `TypeError` for a non-function `fn`, and `RangeError` for a non-finite `priority` or invalid `conflictPolicy`. Validation runs before the closed and pre-aborted checks and does not change state. `abort()` / `wait()` synchronously throw `TypeError` when `matcher` is not a string, `RegExp`, or function.
- Validation errors and predicate exceptions are thrown synchronously. However, if `WaitOptions.signal` is aborted while `wait()` is evaluating the predicate, the wait promise rejects with `signal.reason` and the predicate exception does not propagate. On the other hand, rejections of `add()` due to a closed queue, a pre-aborted `signal`, or `"ignore"` are not thrown; they return an already `"rejected"` `TaskPromise` (can be inspected synchronously via `promise.reason`).
- `TaskPromise<T>` is based on `NinjaPromise<T>` and has no `.catch()` / `.finally()`; handle rejections with `try { await task } catch`, `task.then(undefined, onRejected)`, or `task.toPromise().catch(...)`. Unawaited rejections do not cause an unhandled rejection.

## Best Practices

- For cooperative cancellation, `cancel()` / `abort()` do not forcibly stop JavaScript. Pass `context.signal` to `fetch` or timers, and clean up in an `abort` listener so the task settles quickly (otherwise the slot is retained).
- For shutdown, call `waitAll()` after `close()`. For tracking, calling `waitAll()` after awaiting individual tasks yields `total: 0`.
- For conflict policies, use `name` and `"ignore"` to prevent duplicates, and `"replace"` to replace tasks. Named tasks can also be targeted by `wait()` / `abort()`.
- Treat snapshots as immutable and combine `subscribe()` / `getSnapshot()`. In UI, pass wrappers such as `(onStoreChange) => queue.subscribe(onStoreChange)` and `() => queue.getSnapshot()` to React's `useSyncExternalStore`, and sort `tasks` explicitly.
- Branch on error classes with `instanceof` and read `timeoutMs` or `taskName`. Messages vary by language, so do not use them for control flow; validation errors are synchronous exceptions, so validate beforehand if needed. Because `on()` / `subscribe()` deduplicate identical functions, use separate wrappers for independent subscriptions and avoid unconditional reentrancy inside listeners.

## Testing and Verification Checklist

- Basic operations (`add`, `TaskContext`, `TaskSnapshot`); `waitAll()` call-time tracking, immediate resolution for 0 tasks, `total: 0` after awaiting, exclusion of new tasks, and `WaitOptions.signal`; `concurrency` / `setConcurrency()` / `pause()` / `resume()` / `priority` and FIFO / orthogonality of `close()` / `reopen()` / correctness of `isPaused` and `isIdle`.
- In each abort and timeout case, the reason on `context.signal` matches; an external abort after completion is harmless; with `defaultTimeoutMs: 0`, `fn` does not run; timeouts over `2^31 - 1` ms still fire correctly; after aborting a running task, `runningCount` is retained until settlement and `isIdle: false` even with `maxHistory: 0`.
- The three conflict policies, overrides, unnamed tasks using `"allow"`, no events and no-op `cancel()` for `"ignore"`, validation order, event order / signatures / deduplication / exception isolation / copy at emit time, reference identity and payload identity of frozen snapshots, `subscribe()` up to 100 passes, and completion-order eviction for `maxHistory` are correct.
- The 5 error classes' properties / `cause` / `lang: "ja"` / `setErrorMessage`, validation `TypeError` / `RangeError`, synchronous throw vs rejected `TaskPromise`, and `TaskPromise` handling via `try/await` / `.then(undefined, onRejected)` / `.toPromise().catch(...)` with no unhandled rejection are correct.
