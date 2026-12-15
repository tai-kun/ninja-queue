import type { NinjaPromise } from "ninja-promise";

/** タスクのライフサイクル状態を表します。 */
export type TaskStatus = "queued" | "running" | "fulfilled" | "rejected" | "aborted";

/**
 * 対象タスクを絞り込むためのマッチャーです。
 *
 * - `string`: `task.name` の完全一致で判定します（`name` 未指定のタスクには一致しません）。
 * - `RegExp`: `task.name` に対する正規表現で判定します（`g`/`y` フラグの有無に関わらず毎回先頭から判定します）。
 * - 関数: `task` を受け取り真偽値を返す述語関数です。`wait()` や `abort()` の走査中に投げられた例外は同期的に伝播します。
 */
export type TaskMatcher = string | RegExp | ((task: Readonly<TaskSnapshot>) => boolean);

/** 名前付きタスクの追加時に同名のアクティブタスクが存在する場合の競合解決ポリシーです。 */
export type ConflictPolicy = "allow" | "replace" | "ignore";

/** タスク関数へ渡される実行コンテキストです。 */
export interface TaskContext {
  /** キューが採番したタスクの一意な識別子です。 */
  readonly id: string;
  /** `AddTaskOptions.name` で指定されたタスク名です。 */
  readonly name?: string;
  /**
   * タスクの中断を通知する `AbortSignal` です。
   *
   * 内部の単一 `AbortController` により、外部 `signal`、タイムアウト、`cancel()`、およびキューの中断を集約しています（`AbortSignal.any()` そのものではありません）。
   */
  readonly signal: AbortSignal;
}

/**
 * キューへ登録するタスク関数の型です。
 *
 * @template T タスクが完了時に返す値の型です。
 * @param context タスクの実行コンテキストです。
 * @returns 同期値または `PromiseLike<T>` です。同期値を返した場合もマイクロタスクを経由して settle します。
 */
export type TaskFunction<T> = (context: TaskContext) => T | PromiseLike<T>;

/** `NinjaQueue.add()` へ渡すタスク登録オプションです。 */
export interface AddTaskOptions {
  /** タスクの識別名です。`conflictPolicy` や名前ベースのマッチャーで使用します。 */
  name?: string | undefined;
  /** タスクを外部から中断するための `AbortSignal` です。 */
  signal?: AbortSignal | undefined;
  /** 実行優先度です。有限数のみ有効で、値が大きいタスクほど先に起動します。省略時は `0` です。 */
  priority?: number | undefined;
  /** タスク起動後のタイムアウト時間（ミリ秒）です。`0` 以上の有限数を指定します。 */
  timeoutMs?: number | undefined;
  /** 同名のアクティブタスクが存在する場合の競合ポリシーです。省略時はキューの `defaultConflictPolicy` を使用します。 */
  conflictPolicy?: ConflictPolicy | undefined;
}

/** `NinjaQueue.wait()` および `NinjaQueue.waitAll()` へ渡す待機オプションです。 */
export interface WaitOptions {
  /** 待機処理自体を外部から中断するための `AbortSignal` です。 */
  signal?: AbortSignal | undefined;
}

/** `NinjaQueue.wait()` および `NinjaQueue.waitAll()` が返す集計結果です。 */
export interface WaitSummary {
  /** 待機対象として追跡されたタスクの総数です。 */
  readonly total: number;
  /** 正常完了（`fulfilled`）したタスク数です。 */
  readonly fulfilled: number;
  /** 失敗（`rejected`）したタスク数です。 */
  readonly rejected: number;
  /** 中断（`aborted`）されたタスク数です。 */
  readonly aborted: number;
}

/** タスクの現在または終端時の状態を表す不変のスナップショットです。 */
export interface TaskSnapshot {
  /** キューが採番したタスクの一意な識別子です。 */
  readonly id: string;
  /** `AddTaskOptions.name` で指定されたタスク名です。 */
  readonly name?: string;
  /** タスクの現在または終端時の状態です。 */
  readonly status: TaskStatus;
  /** タスクに設定された優先度です。 */
  readonly priority: number;
  /** タスクが登録された時刻（エポックミリ秒）です。 */
  readonly createdAt: number;
  /** タスクの実行が開始された時刻（エポックミリ秒）です。 */
  readonly startedAt?: number;
  /** タスクが終端した時刻（エポックミリ秒）です。 */
  readonly finishedAt?: number;
}

/** キュー全体の状態を表す不変のスナップショットです。 */
export interface QueueSnapshot {
  /** 現在の最大同時実行数です。 */
  readonly concurrency: number;
  /** キューが一時停止中かどうかです。 */
  readonly isPaused: boolean;
  /** キューが新規タスク受付を閉鎖中かどうかです。 */
  readonly isClosed: boolean;
  /**
   * 並列枠を占有しているタスク数です。
   *
   * 実行中に中断されたタスクは、基になるタスク関数が settle するまで並列枠を保持します。
   */
  readonly runningCount: number;
  /** 起動待ち（`queued`）状態のタスク数です。 */
  readonly queuedCount: number;
  /**
   * キューがアイドル状態かどうかです。
   *
   * 実行中に中断されたタスクが並列枠を保持している間は、`tasks` が空でも `false` になります。
   */
  readonly isIdle: boolean;
  /** アクティブなタスクおよび `maxHistory` に保持された履歴のスナップショット一覧です。 */
  readonly tasks: readonly TaskSnapshot[];
}

/** `NinjaQueue.on()` で購読できるイベント名とリスナー引数の対応表です。 */
export interface QueueEventMap {
  /**
   * タスクがキューへ追加されたときに発火します。
   *
   * イベント発火には明示的な再入上限がないため、リスナー内から無条件にタスクを追加し続けるとスタック上限に達します。
   */
  "task:queued": (task: Readonly<TaskSnapshot>) => void;
  /** タスクの実行が開始されたときに発火します。 */
  "task:start": (task: Readonly<TaskSnapshot>) => void;
  /** タスクが正常完了したときに発火します。 */
  "task:fulfilled": (task: Readonly<TaskSnapshot>, value: unknown) => void;
  /** タスクがエラーで失敗したときに発火します。 */
  "task:rejected": (task: Readonly<TaskSnapshot>, error: unknown) => void;
  /** タスクが中断されたときに発火します。 */
  "task:aborted": (task: Readonly<TaskSnapshot>, reason: unknown) => void;
  /** タスクがいずれかの終端状態（`fulfilled` / `rejected` / `aborted`）に達したときに発火します。 */
  "task:settled": (task: Readonly<TaskSnapshot>) => void;
  /** `close()` により新規タスク受付が閉鎖されたときに発火します。 */
  close: () => void;
  /** アクティブなタスクおよび占有中の並列枠がすべてなくなったときに発火します。 */
  idle: () => void;
}

/** `NinjaQueue` コンストラクターの初期化オプションです。 */
export interface NinjaQueueOptions {
  /** 最大同時実行数です。`1` 以上の整数または `Infinity` を指定します。省略時は `Infinity` です。 */
  concurrency?: number | undefined;
  /** タスク追加時に自動で実行を開始するかどうかです。省略時は `true` です。 */
  autoStart?: boolean | undefined;
  /**
   * `getSnapshot().tasks` に保持する終端済みタスク履歴の最大件数です。`0` 以上の整数を指定します。省略時は `0` です。
   *
   * 完了順に直近 N 件を保持し、`getSnapshot().tasks` ではアクティブなタスクと合わせて登録順に表示しますが、この並び順は厳密な公開契約ではありません。
   */
  maxHistory?: number | undefined;
  /** 名前付きタスク追加時の既定の競合ポリシーです。省略時は `"allow"` です。 */
  defaultConflictPolicy?: ConflictPolicy | undefined;
  /** すべてのタスクに適用する既定のタイムアウト時間（ミリ秒）です。`0` 以上の有限数を指定します。 */
  defaultTimeoutMs?: number | undefined;
}

/**
 * `NinjaQueue.add()` が返す、個別キャンセル機能付きの `NinjaPromise` です。
 *
 * @template T タスクが完了時に解決する値の型です。
 */
export type TaskPromise<T> = NinjaPromise<T> & {
  /**
   * このタスクを中断します。既に終端している場合は何もしません。
   *
   * @param reason 中断理由です。省略時は {@link TaskAbortedError} を使用します。
   */
  cancel(reason?: unknown): void;
};
