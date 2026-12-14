export class NinjaQueueError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "NinjaQueueError";
  }
}

export class TaskAbortedError extends NinjaQueueError {
  public constructor(message = "Task was aborted", options?: ErrorOptions) {
    super(message, options);
    this.name = "TaskAbortedError";
  }
}

export class TaskTimeoutError extends NinjaQueueError {
  public readonly timeoutMs: number;

  public constructor(timeoutMs: number) {
    super(`Task timed out after ${timeoutMs}ms`);
    this.name = "TaskTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export class TaskIgnoredError extends NinjaQueueError {
  public readonly taskName: string;

  public constructor(taskName: string) {
    super(`Task "${taskName}" was ignored due to conflictPolicy: "ignore"`);
    this.name = "TaskIgnoredError";
    this.taskName = taskName;
  }
}
