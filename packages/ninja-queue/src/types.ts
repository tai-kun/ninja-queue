import type { NinjaPromise } from "ninja-promise";

/**
 * タスクのライフサイクル上の状態です。
 *
 * `fulfilled`・`rejected`・`aborted` は終端状態です。
 */
export type TaskStatus = "queued" | "running" | "fulfilled" | "rejected" | "aborted";

/**
 * タスクを選択するための条件です。
 *
 * - `string`: `name` との完全一致
 * - `RegExp`: `name` に対するステートレスなテスト
 * - 関数: タスクのスナップショットを受け取り、一致する場合に `true` を返す述語
 *
 * 述語が例外を投げた場合、`wait()` / `abort()` の直接呼び出しでは同期的に伝播します。待機中のバックグラウンド評価では、キューの状態を保護するため不一致として扱われます。
 */
export type TaskMatcher = string | RegExp | ((task: Readonly<TaskSnapshot>) => boolean);

/**
 * 同名タスクが登録済みの場合の振る舞いです。
 */
export type ConflictPolicy = "allow" | "replace" | "ignore";

/**
 * タスク関数へ渡される実行コンテキストです。
 */
export interface TaskContext {
  /** ライブラリが自動採番する、インスタンスをまたいで一意なタスク ID */
  readonly id: string;

  readonly name?: string;

  /** すべてのキャンセル要因を統合したシグナル */
  readonly signal: AbortSignal;
}

/**
 * キューが実行するタスク関数です。
 */
export type TaskFunction<T> = (context: TaskContext) => T | PromiseLike<T>;

/**
 * `add()` のオプションです。
 */
export interface AddTaskOptions {
  /** タスクの識別ラベル（重複可） */
  name?: string;

  /** 外部からタスクを中断するための `AbortSignal` */
  signal?: AbortSignal;

  /** 実行優先度。数値が大きいほど先に実行される（デフォルト: `0`） */
  priority?: number;

  /** タスク単体のタイムアウト時間（ミリ秒） */
  timeoutMs?: number;

  /** 同名タスクが存在する場合の振る舞い（デフォルト: キューの `defaultConflictPolicy`） */
  conflictPolicy?: ConflictPolicy;
}

/**
 * `wait()` / `waitAll()` のオプションです。
 */
export interface WaitOptions {
  /** 待機処理自体を中断するための `AbortSignal`（タスク本体は止めない） */
  signal?: AbortSignal;

  /**
   * `true` の場合、待機中に新規追加された一致タスクも完了まで待つ（デフォルト: `false`）。
   *
   * 現在の一致タスクが 0 件でも即座には解決せず、最初の一致タスクが追加されて完了するまで待機します。これは 0 件時に即座に解決するスナップショット待機の例外です。追加された一致タスクがすべて終端状態になると、その時点の集計で解決します。
   */
  includeFuture?: boolean;
}

/**
 * 待機対象のタスクの集計結果です。
 */
export interface WaitSummary {
  readonly total: number;

  readonly fulfilled: number;

  readonly rejected: number;

  readonly aborted: number;
}

/**
 * ある時点のタスクの状態を表すイミュータブルなスナップショットです。
 */
export interface TaskSnapshot {
  readonly id: string;

  readonly name?: string;

  readonly status: TaskStatus;

  readonly priority: number;

  /** 登録日時（エポックミリ秒） */
  readonly createdAt: number;

  /** 実行開始日時（エポックミリ秒） */
  readonly startedAt?: number;

  /** 終端状態への遷移日時（エポックミリ秒） */
  readonly finishedAt?: number;
}

/**
 * キュー全体の状態を表すイミュータブルなスナップショットです。
 */
export interface QueueSnapshot {
  readonly concurrency: number;

  readonly isPaused: boolean;

  /** 実行中のタスクが消費している並列枠の数（中断済みで未 settle のタスクを含む） */
  readonly runningCount: number;

  readonly queuedCount: number;

  /** 実行待ち・実行中のタスクも、保持中の並列枠も存在しないかどうか */
  readonly isIdle: boolean;

  /**
   * アクティブなタスクおよび `maxHistory` 内の終端タスクの一覧です。
   *
   * 表示順は登録順です。`maxHistory` が `0` の場合、中断済みで並列枠を保持している実行中タスクは一覧に含まれません。その場合でも `runningCount` は 0 より大きくなることがあります。
   */
  readonly tasks: readonly TaskSnapshot[];
}

/**
 * キューが発行するライフサイクルイベントのマップです。
 */
export interface QueueEventMap {
  "task:queued": (task: Readonly<TaskSnapshot>) => void;
  "task:start": (task: Readonly<TaskSnapshot>) => void;
  "task:fulfilled": (task: Readonly<TaskSnapshot>, value: unknown) => void;
  "task:rejected": (task: Readonly<TaskSnapshot>, error: unknown) => void;
  "task:aborted": (task: Readonly<TaskSnapshot>, reason: unknown) => void;
  "task:settled": (task: Readonly<TaskSnapshot>) => void;
  idle: () => void;
}

/**
 * `NinjaQueue` のコンストラクターオプションです。
 */
export interface NinjaQueueOptions {
  /** 最大同時実行数（1 以上の整数、または `Infinity`。デフォルト: `Infinity`） */
  concurrency?: number;

  /** インスタンス生成時に自動実行を開始するか（デフォルト: `true`） */
  autoStart?: boolean;

  /**
   * 完了済みタスクをスナップショットに保持する最大件数（デフォルト: `0`）。
   *
   * 保持されるのは完了順で最後の N 件です。タスク一覧内の表示順は登録順です。
   */
  maxHistory?: number;

  /** 同名タスク登録時のデフォルトポリシー（デフォルト: `"allow"`） */
  defaultConflictPolicy?: ConflictPolicy;

  /** 全タスクに適用するデフォルトタイムアウト（ミリ秒） */
  defaultTimeoutMs?: number;
}

/**
 * `add()` が返す、タスク単体のキャンセル操作を追加した `NinjaPromise` です。
 */
export type TaskPromise<T> = NinjaPromise<T> & {
  /**
   * タスクを中断します。
   *
   * 既に終端状態の場合は何も行いません。
   */
  cancel(reason?: unknown): void;
};
