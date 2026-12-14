import type { NinjaPromise } from "ninja-promise";

export type TaskStatus = "queued" | "running" | "fulfilled" | "rejected" | "aborted";

export type TaskMatcher = string | RegExp | ((task: Readonly<TaskSnapshot>) => boolean);

export type ConflictPolicy = "allow" | "replace" | "ignore";

export interface TaskContext {
  readonly id: string;

  readonly name?: string;

  readonly signal: AbortSignal;
}

export type TaskFunction<T> = (context: TaskContext) => T | PromiseLike<T>;

export interface AddTaskOptions {
  name?: string;

  signal?: AbortSignal;

  priority?: number;

  timeoutMs?: number;

  conflictPolicy?: ConflictPolicy;
}

export interface WaitOptions {
  signal?: AbortSignal;

  includeFuture?: boolean;
}

export interface WaitSummary {
  readonly total: number;

  readonly fulfilled: number;

  readonly rejected: number;

  readonly aborted: number;
}

export interface TaskSnapshot {
  readonly id: string;

  readonly name?: string;

  readonly status: TaskStatus;

  readonly priority: number;

  readonly createdAt: number;

  readonly startedAt?: number;

  readonly finishedAt?: number;
}

export interface QueueSnapshot {
  readonly concurrency: number;

  readonly isPaused: boolean;

  readonly runningCount: number;

  readonly queuedCount: number;

  readonly isIdle: boolean;

  readonly tasks: readonly TaskSnapshot[];
}

export interface QueueEventMap {
  "task:queued": (task: Readonly<TaskSnapshot>) => void;
  "task:start": (task: Readonly<TaskSnapshot>) => void;
  "task:fulfilled": (task: Readonly<TaskSnapshot>, value: unknown) => void;
  "task:rejected": (task: Readonly<TaskSnapshot>, error: unknown) => void;
  "task:aborted": (task: Readonly<TaskSnapshot>, reason: unknown) => void;
  "task:settled": (task: Readonly<TaskSnapshot>) => void;
  idle: () => void;
}

export interface NinjaQueueOptions {
  concurrency?: number;

  autoStart?: boolean;

  maxHistory?: number;

  defaultConflictPolicy?: ConflictPolicy;

  defaultTimeoutMs?: number;
}

export type TaskPromise<T> = NinjaPromise<T> & {
  cancel(reason?: unknown): void;
};
