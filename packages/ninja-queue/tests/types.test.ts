import type { ErrorMeta, ErrorOptions } from "i18n-error-base";
import type { NinjaPromise } from "ninja-promise";
import { test, describe, expectTypeOf } from "vite-plus/test";

import {
  NinjaQueue,
  NinjaQueueError,
  QueueClosedError,
  TaskAbortedError,
  TaskIgnoredError,
  TaskTimeoutError,
} from "../src/index.js";
import type {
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
  TaskIgnoredErrorArgs,
  TaskIgnoredErrorMeta,
  TaskTimeoutErrorArgs,
  TaskTimeoutErrorMeta,
} from "../src/index.js";

describe("公開型の契約", () => {
  test("コンストラクターと NinjaQueueOptions の型が exactOptionalPropertyTypes と互換である", () => {
    // 準備
    const optionsWithUndefined: NinjaQueueOptions = {
      autoStart: undefined,
      maxHistory: undefined,
      concurrency: undefined,
      defaultTimeoutMs: undefined,
      defaultConflictPolicy: undefined,
    };

    // 検証
    expectTypeOf(NinjaQueue).toBeConstructibleWith();
    expectTypeOf(NinjaQueue).toBeConstructibleWith({
      autoStart: false,
      maxHistory: 10,
      concurrency: 2,
      defaultTimeoutMs: 500,
      defaultConflictPolicy: "replace",
    });
    expectTypeOf(NinjaQueue).toBeConstructibleWith(optionsWithUndefined);
    expectTypeOf<NinjaQueueOptions>().toEqualTypeOf<{
      readonly autoStart?: boolean | undefined;
      readonly maxHistory?: number | undefined;
      readonly concurrency?: number | undefined;
      readonly defaultTimeoutMs?: number | undefined;
      readonly defaultConflictPolicy?: ConflictPolicy | undefined;
    }>();
    expectTypeOf(() => new NinjaQueue()).returns.toEqualTypeOf<NinjaQueue>();
    expectTypeOf(() => new NinjaQueue(optionsWithUndefined)).returns.toEqualTypeOf<NinjaQueue>();
  });

  test("add<T> は戻り値の型を推論し、TaskPromise<T> と AddTaskOptions を満たす", () => {
    // 準備
    const queue = new NinjaQueue();
    const syncTask = () =>
      queue.add((context) => {
        expectTypeOf(context).toEqualTypeOf<TaskContext>();
        return 42;
      });
    const asyncTask = () =>
      queue.add(async () => "done", {
        name: undefined,
        signal: undefined,
        priority: undefined,
        timeoutMs: undefined,
        conflictPolicy: undefined,
      });
    const unionTask = () => queue.add<number | null>(() => null);

    // 検証
    expectTypeOf(syncTask).returns.toEqualTypeOf<TaskPromise<number>>();
    expectTypeOf(asyncTask).returns.toEqualTypeOf<TaskPromise<string>>();
    expectTypeOf(unionTask).returns.toEqualTypeOf<TaskPromise<number | null>>();
    expectTypeOf<TaskPromise<number>>().toExtend<NinjaPromise<number>>();
    expectTypeOf<TaskPromise<number>>()
      .toHaveProperty("cancel")
      .toEqualTypeOf<(reason?: unknown) => void>();
    expectTypeOf<TaskFunction<boolean>>().toEqualTypeOf<
      (context: TaskContext) => boolean | PromiseLike<boolean>
    >();
    expectTypeOf<AddTaskOptions>().toEqualTypeOf<{
      readonly name?: string | undefined;
      readonly signal?: AbortSignal | undefined;
      readonly priority?: number | undefined;
      readonly timeoutMs?: number | undefined;
      readonly conflictPolicy?: ConflictPolicy | undefined;
    }>();
  });

  test("TaskContext・TaskSnapshot・QueueSnapshot・TaskMatcher・WaitOptions の型契約を満たす", () => {
    // 検証
    expectTypeOf<TaskStatus>().toEqualTypeOf<
      "queued" | "running" | "fulfilled" | "rejected" | "aborted"
    >();
    expectTypeOf<ConflictPolicy>().toEqualTypeOf<"allow" | "replace" | "ignore">();
    expectTypeOf<TaskMatcher>().toEqualTypeOf<
      string | RegExp | ((task: Readonly<TaskSnapshot>) => boolean)
    >();
    expectTypeOf<TaskContext>().toEqualTypeOf<{
      readonly id: string;
      readonly name?: string;
      readonly signal: AbortSignal;
    }>();
    expectTypeOf<TaskSnapshot>().toEqualTypeOf<{
      readonly id: string;
      readonly name?: string;
      readonly status: TaskStatus;
      readonly priority: number;
      readonly createdAt: number;
      readonly startedAt?: number;
      readonly finishedAt?: number;
    }>();
    expectTypeOf<QueueSnapshot>().toEqualTypeOf<{
      readonly tasks: readonly TaskSnapshot[];
      readonly isIdle: boolean;
      readonly isClosed: boolean;
      readonly isPaused: boolean;
      readonly concurrency: number;
      readonly queuedCount: number;
      readonly runningCount: number;
    }>();
    expectTypeOf<WaitOptions>().toEqualTypeOf<{
      readonly signal?: AbortSignal | undefined;
    }>();
    expectTypeOf<WaitSummary>().toEqualTypeOf<{
      readonly total: number;
      readonly aborted: number;
      readonly rejected: number;
      readonly fulfilled: number;
    }>();
  });

  test("wait・waitAll・abort・abortAll・clearQueue・制御メソッドの型契約を満たす", () => {
    // 準備
    const queue = new NinjaQueue();
    const waitWithUndefined = () =>
      queue.wait("job", {
        signal: undefined,
      });
    const waitAllWithUndefined = () =>
      queue.waitAll({
        signal: undefined,
      });

    // 検証
    expectTypeOf(waitWithUndefined).returns.toEqualTypeOf<NinjaPromise<WaitSummary>>();
    expectTypeOf(waitAllWithUndefined).returns.toEqualTypeOf<NinjaPromise<WaitSummary>>();
    expectTypeOf(queue.wait).toBeCallableWith(/^job:/);
    expectTypeOf(queue.wait).toBeCallableWith((task) => task.priority > 0);
    expectTypeOf(queue.abort).parameters.toEqualTypeOf<[matcher: TaskMatcher, reason?: unknown]>();
    expectTypeOf(queue.abort).returns.toBeNumber();
    expectTypeOf(queue.abortAll).parameters.toEqualTypeOf<[reason?: unknown]>();
    expectTypeOf(queue.abortAll).returns.toBeNumber();
    expectTypeOf(queue.clearQueue).parameters.toEqualTypeOf<[reason?: unknown]>();
    expectTypeOf(queue.clearQueue).returns.toBeNumber();
    expectTypeOf(queue.close).toEqualTypeOf<() => void>();
    expectTypeOf(queue.reopen).toEqualTypeOf<() => void>();
    expectTypeOf(queue.pause).toEqualTypeOf<() => void>();
    expectTypeOf(queue.resume).toEqualTypeOf<() => void>();
    expectTypeOf(queue.setConcurrency).toEqualTypeOf<(concurrency: number) => void>();
    expectTypeOf(queue.getSnapshot).toEqualTypeOf<() => QueueSnapshot>();
  });

  test("on<K> と subscribe のイベントリスナー型が各イベントに対応している", () => {
    // 準備
    const queue = new NinjaQueue();
    const subscribeResult = () =>
      queue.subscribe((snapshot) => {
        expectTypeOf(snapshot).toEqualTypeOf<QueueSnapshot>();
      });
    const onQueued = () =>
      queue.on("task:queued", (task) => {
        expectTypeOf(task).toEqualTypeOf<Readonly<TaskSnapshot>>();
      });
    const onStart = () =>
      queue.on("task:start", (task) => {
        expectTypeOf(task).toEqualTypeOf<Readonly<TaskSnapshot>>();
      });
    const onFulfilled = () =>
      queue.on("task:fulfilled", (task, value) => {
        expectTypeOf(task).toEqualTypeOf<Readonly<TaskSnapshot>>();
        expectTypeOf(value).toBeUnknown();
      });
    const onRejected = () =>
      queue.on("task:rejected", (task, error) => {
        expectTypeOf(task).toEqualTypeOf<Readonly<TaskSnapshot>>();
        expectTypeOf(error).toBeUnknown();
      });
    const onAborted = () =>
      queue.on("task:aborted", (task, reason) => {
        expectTypeOf(task).toEqualTypeOf<Readonly<TaskSnapshot>>();
        expectTypeOf(reason).toBeUnknown();
      });
    const onSettled = () =>
      queue.on("task:settled", (task) => {
        expectTypeOf(task).toEqualTypeOf<Readonly<TaskSnapshot>>();
      });
    const onClose = () => queue.on("close", () => undefined);
    const onIdle = () => queue.on("idle", () => undefined);

    // 検証
    expectTypeOf<QueueEventMap>().toEqualTypeOf<{
      idle: () => void;
      close: () => void;
      "task:start": (task: Readonly<TaskSnapshot>) => void;
      "task:queued": (task: Readonly<TaskSnapshot>) => void;
      "task:aborted": (task: Readonly<TaskSnapshot>, reason: unknown) => void;
      "task:settled": (task: Readonly<TaskSnapshot>) => void;
      "task:rejected": (task: Readonly<TaskSnapshot>, error: unknown) => void;
      "task:fulfilled": (task: Readonly<TaskSnapshot>, value: unknown) => void;
    }>();
    expectTypeOf(subscribeResult).returns.toEqualTypeOf<() => void>();
    expectTypeOf(onQueued).returns.toEqualTypeOf<() => void>();
    expectTypeOf(onStart).returns.toEqualTypeOf<() => void>();
    expectTypeOf(onFulfilled).returns.toEqualTypeOf<() => void>();
    expectTypeOf(onRejected).returns.toEqualTypeOf<() => void>();
    expectTypeOf(onAborted).returns.toEqualTypeOf<() => void>();
    expectTypeOf(onSettled).returns.toEqualTypeOf<() => void>();
    expectTypeOf(onClose).returns.toEqualTypeOf<() => void>();
    expectTypeOf(onIdle).returns.toEqualTypeOf<() => void>();
  });

  test("5 つのエラークラスのコンストラクターとプロパティ型が公開契約を満たす", () => {
    // 検証
    expectTypeOf<NinjaQueueError>().toExtend<Error>();
    expectTypeOf<NinjaQueueError>().toHaveProperty("meta").toEqualTypeOf<ErrorMeta | undefined>();

    expectTypeOf(TaskAbortedError).toBeConstructibleWith();
    expectTypeOf(TaskAbortedError).toBeConstructibleWith({ cause: "reason" });
    expectTypeOf<TaskAbortedError>().toExtend<NinjaQueueError>();

    expectTypeOf(TaskTimeoutError).toBeConstructibleWith({ timeoutMs: 100 });
    expectTypeOf(TaskTimeoutError).toBeConstructibleWith({
      cause: "timeout",
      timeoutMs: 100,
    });
    expectTypeOf<TaskTimeoutError>().toExtend<NinjaQueueError>();
    expectTypeOf<TaskTimeoutError>().toHaveProperty("timeoutMs").toBeNumber();
    expectTypeOf<TaskTimeoutError>().toHaveProperty("meta").toEqualTypeOf<TaskTimeoutErrorMeta>();
    expectTypeOf<TaskTimeoutErrorMeta>().toExtend<ErrorMeta>();
    expectTypeOf<TaskTimeoutErrorArgs>().toEqualTypeOf<TaskTimeoutErrorMeta & ErrorOptions>();

    expectTypeOf(TaskIgnoredError).toBeConstructibleWith({ taskName: "job" });
    expectTypeOf(TaskIgnoredError).toBeConstructibleWith({
      cause: "ignored",
      taskName: "job",
    });
    expectTypeOf<TaskIgnoredError>().toExtend<NinjaQueueError>();
    expectTypeOf<TaskIgnoredError>().toHaveProperty("taskName").toBeString();
    expectTypeOf<TaskIgnoredError>().toHaveProperty("meta").toEqualTypeOf<TaskIgnoredErrorMeta>();
    expectTypeOf<TaskIgnoredErrorMeta>().toExtend<ErrorMeta>();
    expectTypeOf<TaskIgnoredErrorArgs>().toEqualTypeOf<TaskIgnoredErrorMeta & ErrorOptions>();

    expectTypeOf(QueueClosedError).toBeConstructibleWith();
    expectTypeOf(QueueClosedError).toBeConstructibleWith({ cause: "reason" });
    expectTypeOf<QueueClosedError>().toExtend<NinjaQueueError>();
  });

  test("不正な型や読み取り専用プロパティへの代入は型エラーになる", () => {
    // 準備
    const queue = new NinjaQueue();
    const invalidUsages = (): void => {
      // @ts-expect-error fn には関数以外を渡せない。
      queue.add(123);
      // @ts-expect-error 不正な conflictPolicy 文字列は許可されない。
      queue.add(() => 1, { conflictPolicy: "skip" });
      // @ts-expect-error 不明なイベント名は購読できない。
      queue.on("task:unknown", () => undefined);
      // @ts-expect-error wait の第 1 引数は TaskMatcher のみ許可される。
      queue.wait(42);
      // @ts-expect-error WaitOptions に includeFuture は存在しない。
      queue.wait("job", { includeFuture: true });
      // @ts-expect-error waitAll の WaitOptions に includeFuture は存在しない。
      queue.waitAll({ includeFuture: true });
      // @ts-expect-error abort の第 1 引数は TaskMatcher のみ許可される。
      queue.abort(null);

      const snapshot = queue.getSnapshot();
      // @ts-expect-error QueueSnapshot.tasks は読み取り専用である。
      snapshot.tasks = [];
      // @ts-expect-error QueueSnapshot.isClosed は読み取り専用である。
      snapshot.isClosed = true;
    };

    // 検証
    expectTypeOf(invalidUsages).toBeFunction();
  });

  test("エラーメッセージをコンストラクター引数で可変にできない", () => {
    // 準備
    const message = "custom message";
    const invalidUsages = (): void => {
      // @ts-expect-error TaskAbortedError はメッセージ引数を受け取れない。
      new TaskAbortedError(message);
      // @ts-expect-error TaskTimeoutError は args オブジェクトのみを受け取れる。
      new TaskTimeoutError(100);
      // @ts-expect-error TaskIgnoredError は args オブジェクトのみを受け取れる。
      new TaskIgnoredError(message);
      // @ts-expect-error QueueClosedError はメッセージ引数を受け取れない。
      new QueueClosedError(message);
      // @ts-expect-error メタ必須の NinjaQueueError はメッセージ引数のみでは生成できない。
      new NinjaQueueError<{ readonly code: string }>(message);
    };

    // 検証
    expectTypeOf(invalidUsages).toBeFunction();
  });
});
