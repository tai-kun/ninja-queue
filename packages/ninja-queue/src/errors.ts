/**
 * `ninja-queue` が投げるエラーの基底クラスです。
 */
export class NinjaQueueError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "NinjaQueueError";
  }
}

/**
 * 中断シグナルによってタスクが終了したことを表すエラーです。
 */
export class TaskAbortedError extends NinjaQueueError {
  public constructor(message = "Task was aborted", options?: ErrorOptions) {
    super(message, options);
    this.name = "TaskAbortedError";
  }
}

/**
 * タスクがタイムアウトしたことを表すエラーです。
 */
export class TaskTimeoutError extends NinjaQueueError {
  /** 超過したタイムアウト時間（ミリ秒） */
  public readonly timeoutMs: number;

  public constructor(timeoutMs: number) {
    super(`Task timed out after ${timeoutMs}ms`);
    this.name = "TaskTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/**
 * `conflictPolicy: "ignore"` によってタスクの登録が見送られたことを表すエラーです。
 */
export class TaskIgnoredError extends NinjaQueueError {
  /** 登録が見送られたタスク名 */
  public readonly taskName: string;

  public constructor(taskName: string) {
    super(`Task "${taskName}" was ignored due to conflictPolicy: "ignore"`);
    this.name = "TaskIgnoredError";
    this.taskName = taskName;
  }
}
