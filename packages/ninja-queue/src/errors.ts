import { I18nErrorBase, setErrorMessage } from "i18n-error-base";
import type { ErrorMeta, ErrorOptions } from "i18n-error-base";

export { setErrorMessage };

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
export class NinjaQueueError<
  TMeta extends ErrorMeta | undefined = ErrorMeta | undefined,
> extends I18nErrorBase<TMeta> {
  static {
    this.prototype.name = "NinjaQueueError";
  }
}

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
export class TaskAbortedError extends NinjaQueueError<undefined> {
  static {
    this.prototype.name = "TaskAbortedError";
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
  public constructor(options?: ErrorOptions) {
    super("Task was aborted", options);
  }
}

setErrorMessage(TaskAbortedError, "タスクは中断されました", "ja");

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
export type TaskTimeoutErrorMeta = {
  readonly timeoutMs: number;
};

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
export type TaskTimeoutErrorArgs = TaskTimeoutErrorMeta & ErrorOptions;

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
export class TaskTimeoutError extends NinjaQueueError<TaskTimeoutErrorMeta> {
  static {
    this.prototype.name = "TaskTimeoutError";
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
  public readonly timeoutMs: number;

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
  public constructor(args: TaskTimeoutErrorArgs) {
    const { timeoutMs, ...options } = args;
    super({ timeoutMs }, (meta) => `Task timed out after ${meta.timeoutMs}ms`, options);
    this.timeoutMs = timeoutMs;
  }
}

setErrorMessage(
  TaskTimeoutError,
  ({ timeoutMs }) => `タスクは ${timeoutMs}ms 後にタイムアウトしました`,
  "ja",
);

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
export type TaskIgnoredErrorMeta = {
  readonly taskName: string;
};

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
export type TaskIgnoredErrorArgs = TaskIgnoredErrorMeta & ErrorOptions;

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
export class TaskIgnoredError extends NinjaQueueError<TaskIgnoredErrorMeta> {
  static {
    this.prototype.name = "TaskIgnoredError";
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
  public readonly taskName: string;

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
  public constructor(args: TaskIgnoredErrorArgs) {
    const { taskName, ...options } = args;
    super(
      { taskName },
      (meta) => `Task "${meta.taskName}" was ignored due to conflictPolicy: "ignore"`,
      options,
    );
    this.taskName = taskName;
  }
}

setErrorMessage(
  TaskIgnoredError,
  ({ taskName }) => `タスク "${taskName}" は conflictPolicy: "ignore" により無視されました`,
  "ja",
);

/** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
export class QueueClosedError extends NinjaQueueError<undefined> {
  static {
    this.prototype.name = "QueueClosedError";
  }

  /** [Document](https://tai-kun.github.io/ninja-queue/guides/errors-and-api/#error-classes) */
  public constructor(options?: ErrorOptions) {
    super("Queue is closed", options);
  }
}

setErrorMessage(QueueClosedError, "キューは閉鎖されています", "ja");
