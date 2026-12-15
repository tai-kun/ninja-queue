/** [Document](https://tai-kun.github.io/ninja-queue/getting-started/#overview) */

export {
  NinjaQueueError,
  setErrorMessage,
  QueueClosedError,
  TaskAbortedError,
  TaskIgnoredError,
  TaskTimeoutError,
} from "./errors.js";
export type {
  TaskIgnoredErrorArgs,
  TaskIgnoredErrorMeta,
  TaskTimeoutErrorArgs,
  TaskTimeoutErrorMeta,
} from "./errors.js";
export { NinjaQueue } from "./queue.js";
export type {
  TaskStatus,
  TaskContext,
  TaskMatcher,
  TaskPromise,
  WaitOptions,
  WaitSummary,
  TaskFunction,
  TaskSnapshot,
  QueueEventMap,
  QueueSnapshot,
  AddTaskOptions,
  ConflictPolicy,
  NinjaQueueOptions,
} from "./types.js";
