/** `ninja-queue` が送出するすべてのエラーの基底クラスです。 */
export class NinjaQueueError extends Error {
  /**
   * {@link NinjaQueueError} を生成します。
   *
   * @param message エラーメッセージです。
   * @param options `cause` などを含む標準の {@link ErrorOptions} です。
   */
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "NinjaQueueError";
  }
}

/** タスクがキャンセル、キュー中断、または `conflictPolicy: "replace"` によって中断されたことを表すエラーです。 */
export class TaskAbortedError extends NinjaQueueError {
  /**
   * {@link TaskAbortedError} を生成します。
   *
   * @param message エラーメッセージです。省略時は `"Task was aborted"` を使用します。
   * @param options `cause` などを含む標準の {@link ErrorOptions} です。
   */
  public constructor(message = "Task was aborted", options?: ErrorOptions) {
    super(message, options);
    this.name = "TaskAbortedError";
  }
}

/** タスクがタイムアウトにより中断されたことを表すエラーです。 */
export class TaskTimeoutError extends NinjaQueueError {
  /** タイムアウト時間（ミリ秒）です。 */
  public readonly timeoutMs: number;

  /**
   * {@link TaskTimeoutError} を生成します。
   *
   * @param timeoutMs 設定されていたタイムアウト時間（ミリ秒）です。
   * @param options `cause` などを含む標準の {@link ErrorOptions} です。
   */
  public constructor(timeoutMs: number, options?: ErrorOptions) {
    super(`Task timed out after ${timeoutMs}ms`, options);
    this.name = "TaskTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/** `conflictPolicy: "ignore"` により同名タスクの追加が拒否されたことを表すエラーです。 */
export class TaskIgnoredError extends NinjaQueueError {
  /** 競合して無視されたタスク名です。 */
  public readonly taskName: string;

  /**
   * {@link TaskIgnoredError} を生成します。
   *
   * @param taskName 競合したタスクの名前です。
   * @param options `cause` などを含む標準の {@link ErrorOptions} です。
   */
  public constructor(taskName: string, options?: ErrorOptions) {
    super(`Task "${taskName}" was ignored due to conflictPolicy: "ignore"`, options);
    this.name = "TaskIgnoredError";
    this.taskName = taskName;
  }
}

/** 閉鎖中（`close()` 後）のキューへタスクを追加しようとしたことを表すエラーです。 */
export class QueueClosedError extends NinjaQueueError {
  /**
   * {@link QueueClosedError} を生成します。
   *
   * @param message エラーメッセージです。省略時は `"Queue is closed"` を使用します。
   * @param options `cause` などを含む標準の {@link ErrorOptions} です。
   */
  public constructor(message = "Queue is closed", options?: ErrorOptions) {
    super(message, options);
    this.name = "QueueClosedError";
  }
}
