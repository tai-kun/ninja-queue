import type { NinjaQueue, TaskSnapshot } from "../src/index.js";

/** 手動で解決・拒否を制御できる Deferred オブジェクトです。 */
export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

/** `settle()` が返す Promise の確定結果です。 */
export type Settled<T> =
  | { value: T; status: "fulfilled" }
  | { reason: unknown; status: "rejected" };

/**
 * 任意のタイミングで解決・拒否できる {@link Deferred} を生成します。
 * 非同期タスクの開始中・待機中状態を固定して検証するために使用します。
 */
export function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return {
    reject,
    promise,
    resolve,
  };
}

/**
 * 例外を投げずに `PromiseLike` の最終的な解決値または拒否理由を取得します。
 * 複数のタスク結果をまとめて比較したり、非エラー値での拒否理由を検証するために使用します。
 */
export async function settle<T>(thenable: PromiseLike<T>): Promise<Settled<T>> {
  try {
    return {
      value: await thenable,
      status: "fulfilled",
    };
  } catch (error) {
    return {
      reason: error,
      status: "rejected",
    };
  }
}

/**
 * マイクロタスクキューを複数回フラッシュします。
 * 非同期タスクの起動や完了処理が伝播するのを待つために使用します。
 */
export async function flushMicrotasks(times = 20): Promise<void> {
  for (let index = 0; index < times; index++) {
    await Promise.resolve();
  }
}

/**
 * スナップショット一覧から指定名のタスクを検索します。
 * テスト内で特定タスクの最新状態を参照するために使用します。
 */
export function findTask(queue: NinjaQueue, name: string): TaskSnapshot | undefined {
  return queue.getSnapshot().tasks.find((task) => task.name === name);
}

/**
 * 次にキューが `"idle"` イベントを発火するまで待機します。
 * アイドル遷移の完了を検証するために使用します。
 */
export function nextIdle(queue: NinjaQueue): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = queue.on("idle", () => {
      unsubscribe();
      resolve();
    });
  });
}

/**
 * 指定した名前のタスクで `"task:start"` イベントが発火するまで待機します。
 * 実行開始直後の状態を捉えるために使用します。
 */
export function nextStart(queue: NinjaQueue, name: string): Promise<TaskSnapshot> {
  return new Promise((resolve) => {
    const unsubscribe = queue.on("task:start", (task) => {
      if (task.name === name) {
        unsubscribe();
        resolve(task);
      }
    });
  });
}

/**
 * 指定した名前のタスクで `"task:settled"` イベントが発火するまで待機します。
 * タスクの終端処理完了を待つために使用します。
 */
export function nextSettled(queue: NinjaQueue, name: string): Promise<TaskSnapshot> {
  return new Promise((resolve) => {
    const unsubscribe = queue.on("task:settled", (task) => {
      if (task.name === name) {
        unsubscribe();
        resolve(task);
      }
    });
  });
}
