/**
 * 優先度制御、同時実行数制限、競合解決、中断、待機を備えた非同期タスクキューを提供します。
 *
 * @packageDocumentation
 */

export {
  NinjaQueueError,
  QueueClosedError,
  TaskAbortedError,
  TaskIgnoredError,
  TaskTimeoutError,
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
