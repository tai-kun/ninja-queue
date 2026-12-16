import type { NinjaPromise } from "ninja-promise";

/** [Document](https://tai-kun.github.io/ninja-queue/guides/#task-lifecycle) */
export type TaskStatus = "queued" | "running" | "fulfilled" | "rejected" | "aborted";

/** [Document](https://tai-kun.github.io/ninja-queue/guides/cancellation-and-timeouts/#bulk-abort-and-clear) */
export type TaskMatcher = string | RegExp | ((task: TaskSnapshot) => boolean);

/** [Document](https://tai-kun.github.io/ninja-queue/guides/conflict-policies/#policies) */
export type ConflictPolicy = "allow" | "replace" | "ignore";

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#type-snapshots) */
export type TaskContext = {
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#ctx-id) */
  readonly id: string;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#ctx-name) */
  readonly name?: string;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#ctx-signal) */
  readonly signal: AbortSignal;
};

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#methods) */
export type TaskFunction<T> = (context: TaskContext) => T | PromiseLike<T>;

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#type-add-task-options) */
export type AddTaskOptions = {
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#add-name) */
  readonly name?: string | undefined;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#add-signal) */
  readonly signal?: AbortSignal | undefined;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#add-priority) */
  readonly priority?: number | undefined;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#add-timeout-ms) */
  readonly timeoutMs?: number | undefined;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#add-conflict-policy) */
  readonly conflictPolicy?: ConflictPolicy | undefined;
};

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#type-wait-options) */
export type WaitOptions = {
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#wait-signal) */
  readonly signal?: AbortSignal | undefined;
};

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#type-wait-options) */
export type WaitSummary = {
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#summary-total) */
  readonly total: number;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#summary-aborted) */
  readonly aborted: number;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#summary-rejected) */
  readonly rejected: number;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#summary-fulfilled) */
  readonly fulfilled: number;
};

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#type-snapshots) */
export type TaskSnapshot = {
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#task-id) */
  readonly id: string;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#task-name) */
  readonly name?: string;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#task-status) */
  readonly status: TaskStatus;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#task-priority) */
  readonly priority: number;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#task-created-at) */
  readonly createdAt: number;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#task-started-at) */
  readonly startedAt?: number;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#task-finished-at) */
  readonly finishedAt?: number;
};

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#type-snapshots) */
export type QueueSnapshot = {
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#queue-tasks) */
  readonly tasks: readonly TaskSnapshot[];
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#queue-is-idle) */
  readonly isIdle: boolean;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#queue-is-closed) */
  readonly isClosed: boolean;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#queue-is-paused) */
  readonly isPaused: boolean;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#queue-concurrency) */
  readonly concurrency: number;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#queue-queued-count) */
  readonly queuedCount: number;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#queue-running-count) */
  readonly runningCount: number;
};

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#type-queue-event-map) */
export interface QueueEventMap {
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#event-task-queued) */
  "task:queued": (task: TaskSnapshot) => void;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#event-task-start) */
  "task:start": (task: TaskSnapshot) => void;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#event-task-fulfilled) */
  "task:fulfilled": (task: TaskSnapshot, value: unknown) => void;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#event-task-rejected) */
  "task:rejected": (task: TaskSnapshot, error: unknown) => void;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#event-task-aborted) */
  "task:aborted": (task: TaskSnapshot, reason: unknown) => void;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#event-task-settled) */
  "task:settled": (task: TaskSnapshot) => void;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#event-close) */
  close: () => void;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#event-idle) */
  idle: () => void;
}

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#type-ninja-queue-options) */
export type NinjaQueueOptions = {
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#opt-auto-start) */
  readonly autoStart?: boolean | undefined;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#opt-max-history) */
  readonly maxHistory?: number | undefined;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#opt-concurrency) */
  readonly concurrency?: number | undefined;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#opt-default-timeout-ms) */
  readonly defaultTimeoutMs?: number | undefined;
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#opt-default-conflict-policy) */
  readonly defaultConflictPolicy?: ConflictPolicy | undefined;
};

/** [Document](https://tai-kun.github.io/ninja-queue/getting-started/quick-start/#task-promise) */
export type TaskPromise<T> = NinjaPromise<T> & {
  /** [Document](https://tai-kun.github.io/ninja-queue/guides/cancellation-and-timeouts/#task-promise-cancel) */
  cancel(reason?: unknown): void;
};
