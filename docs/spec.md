# `ninja-queue` ソフトウェア設計仕様書

## 1. 概要と設計思想

`ninja-queue` は、`ninja-promise` を基盤とした並列数制御つき非同期タスクキューライブラリです。タスクのグルーピング（文字列・正規表現・述語関数）、`AbortSignal` による協調的キャンセル、および外部ストア互換の状態観測を提供します。

### 設計原則

1. **実行中断（Task Abort）と待機中断（Wait Abort）の分離**
`add()` に渡す `signal` や `abort()` はタスク本体の処理を中断します。一方、`wait()` / `waitAll()` に渡す `signal` は呼び出し側の待機のみを中断し、実行中のタスクには影響を与えません。
2. **複合 `AbortSignal` の自動合成**
タスクを中断するすべての要因（登録時の外部 `signal`、タイムアウト、`abort()` / `abortAll()`、返却された `NinjaPromise` のキャンセル）を単一の `AbortSignal` に統合し、タスク関数へ注入します。
3. **待機中タスクのゼロ実行キャンセル**
並列数上限や一時停止により `queued` 状態のタスクが中断された場合、タスク関数は一度も起動されずにキャンセル完了となります。
4. **未処理 Rejection（Unhandled Rejection）の防止**
`add()` の戻り値を個別に `await` せず、`wait()` や `waitAll()` で一括待機する Fire-and-Forget パターンでも、ランタイムの `unhandledrejection` が発生しないよう内部で安全にハンドリングします。
5. **外部ストア互換のイミュータブル・スナップショット**
`getSnapshot()` と `subscribe()` は React の `useSyncExternalStore` 等の外部ストア仕様に準拠し、状態変化がない限り同一参照を返します。

---

## 2. タスクのライフサイクルと状態遷移

タスクは以下の 5 つの状態（`TaskStatus`）を持ちます。`fulfilled`・`rejected`・`aborted` は終端状態（Settled）であり、一度到達すると状態は変化しません。

```text
                [add()]
                   │
      ┌────────────┴────────────┐
      ▼ (並列枠に空きあり)       ▼ (並列枠が満杯 / paused)
  [running] ◄──(枠空き)──── [queued]
   │  │  │                     │
   │  │  └───(abort)───────────┼──► [aborted]
   │  └──────(reject/throw)────┼──► [rejected]
   └─────────(resolve)─────────┴──► [fulfilled]

```

| 状態 | 説明 | 並列数枠の消費 |
| --- | --- | --- |
| `queued` | キュー内で実行開始を待機中 | なし |
| `running` | タスク関数が起動し、完了を待機中 | 消費する |
| `fulfilled` | タスク関数が正常に値を返して完了 | 解放済み |
| `rejected` | タスク関数が Abort 以外の例外・Rejection で終了 | 解放済み |
| `aborted` | 実行前または実行中に中断シグナルにより終了 | 解放済み |

> **実行中タスクが Abort された際の並列枠の解放タイミング**
> JavaScript の非同期関数は実行スレッドを強制停止できないため、`running` 中に中断シグナルが発火した場合、状態フラグは即座に中断予定としてマークされますが、**並列数枠（`runningCount`）はタスク関数が実際に settle（resolve または reject）した瞬間に解放**されます。これにより、後続タスクが早まって起動しリソース上限を超過する事態を防ぎます。

---

## 3. TypeScript 型定義

```ts
import type { NinjaPromise } from "ninja-promise";

export type TaskStatus = "queued" | "running" | "fulfilled" | "rejected" | "aborted";

export type TaskMatcher =
  | string
  | RegExp
  | ((task: Readonly<TaskSnapshot>) => boolean);

export type ConflictPolicy = "allow" | "replace" | "ignore";

export interface TaskContext {
  /** ライブラリが自動採番する一意なタスクID */
  readonly id: string;
  /** 登録時に指定されたタスク名 */
  readonly name?: string;
  /** すべてのキャンセル要因を統合したシグナル */
  readonly signal: AbortSignal;
}

export type TaskFunction<T> = (context: TaskContext) => T | PromiseLike<T>;

export interface AddTaskOptions {
  /** タスクの識別ラベル（重複可） */
  name?: string;
  /** 外部からタスクを中断するための AbortSignal */
  signal?: AbortSignal;
  /** 実行優先度。数値が大きいほど先に実行される（デフォルト: 0） */
  priority?: number;
  /** タスク単体のタイムアウト時間（ミリ秒） */
  timeoutMs?: number;
  /** 同名タスクが既に存在する場合の振る舞い（デフォルト: queue の defaultConflictPolicy） */
  conflictPolicy?: ConflictPolicy;
}

export interface WaitOptions {
  /** 待機処理自体を中断するための AbortSignal（タスク本体は止めない） */
  signal?: AbortSignal;
  /** true の場合、待機中に新規追加された一致タスクも完了まで待つ（デフォルト: false） */
  includeFuture?: boolean;
}

export interface WaitSummary {
  /** 待機対象となったタスクの総数 */
  readonly total: number;
  /** 正常完了した件数 */
  readonly fulfilled: number;
  /** 異常終了した件数 */
  readonly rejected: number;
  /** 中断された件数 */
  readonly aborted: number;
}

export interface TaskSnapshot {
  readonly id: string;
  readonly name?: string;
  readonly status: TaskStatus;
  readonly priority: number;
  readonly createdAt: number;
  readonly startedAt?: number;
  readonly finishedAt?: number;
}

export interface QueueSnapshot {
  readonly concurrency: number;
  readonly isPaused: boolean;
  readonly runningCount: number;
  readonly queuedCount: number;
  readonly isIdle: boolean;
  /** アクティブなタスク（queued / running）および maxHistory 内の終端タスク一覧 */
  readonly tasks: readonly TaskSnapshot[];
}

export interface QueueEventMap {
  "task:queued": (task: Readonly<TaskSnapshot>) => void;
  "task:start": (task: Readonly<TaskSnapshot>) => void;
  "task:fulfilled": (task: Readonly<TaskSnapshot>, value: unknown) => void;
  "task:rejected": (task: Readonly<TaskSnapshot>, error: unknown) => void;
  "task:aborted": (task: Readonly<TaskSnapshot>, reason: unknown) => void;
  "task:settled": (task: Readonly<TaskSnapshot>) => void;
  "idle": () => void;
}

export interface NinjaQueueOptions {
  /** 最大同時実行数（1以上の整数、または Infinity。デフォルト: Infinity） */
  concurrency?: number;
  /** インスタンス生成時に自動実行を開始するか（デフォルト: true） */
  autoStart?: boolean;
  /** 完了済みタスクをスナップショットに保持する最大件数（デフォルト: 0） */
  maxHistory?: number;
  /** 同名タスク登録時のデフォルトポリシー（デフォルト: "allow"） */
  defaultConflictPolicy?: ConflictPolicy;
  /** 全タスクに適用するデフォルトタイムアウト（ミリ秒） */
  defaultTimeoutMs?: number;
}

```

---

## 4. 公開 API 仕様

### コンストラクタ

```ts
const queue = new NinjaQueue(options?: NinjaQueueOptions);

```

* `concurrency` に `0` 以下や `NaN` が渡された場合は `RangeError` をスローします。

### メソッド一覧

#### `add<T>(fn: TaskFunction<T>, options?: AddTaskOptions): NinjaPromise<T>`

非同期タスクをキューに登録し、単体待機・操作用の `NinjaPromise<T>` を返します。

* **優先度スケジューリング**: `queued` 状態のタスクは `priority` の降順で取り出されます。同一 `priority` の場合は登録順（FIFO）を維持します。
* **事前中断チェック**: `options.signal?.aborted` が登録時点で既に `true` の場合、タスク関数は実行されず即座に `aborted` 状態となり、理由（`options.signal.reason`）で reject される `NinjaPromise` を返します。
* **`NinjaPromise` 連携**: 返却された `NinjaPromise` 自体が外部からキャンセルされた場合も、タスク内部の合成 `AbortSignal` に伝播します。

#### `wait(matcher: TaskMatcher, options?: WaitOptions): NinjaPromise<WaitSummary>`

`matcher` に一致するタスクがすべて終端状態になるまで待機します。

* **一致判定ルール**:
* `string`: `task.name === matcher`（完全一致）
* `RegExp`: `task.name !== undefined && matcher.test(task.name)`（`lastIndex` の副作用を防ぐため内部でリセットまたはステートレスに判定）
* `function`: `matcher(task)` が `true` を返すもの


* **一致タスクが 0 件の場合**: 待機せず即座に `{ total: 0, fulfilled: 0, rejected: 0, aborted: 0 }` で resolve します。
* **エラー時の扱い**: 対象タスクが `rejected` や `aborted` で終了しても `wait()` 自体は reject せず、すべての対象が終了した時点で集計結果（`WaitSummary`）を返します。
* **`options.signal` による待機中断**: `options.signal` が abort された場合、`wait()` が返した `NinjaPromise` は即座に `options.signal.reason` で reject します（実行中タスクは継続します）。

#### `waitAll(options?: WaitOptions): NinjaPromise<WaitSummary>`

現在登録されている（または `includeFuture: true` の場合は今後追加される）すべてのタスクが終端状態になるまで待機します。挙動は `wait(() => true, options)` と同等です。

#### `abort(matcher: TaskMatcher, reason?: unknown): number`

`matcher` に一致するすべてのアクティブなタスク（`queued` または `running`）に対して中断を発行し、**新たに中断対象となったタスクの件数**を返します。

* 既に終端状態のタスクや、既に中断シグナルが発火済みのタスクはカウントに含めません。
* `reason` が省略された場合、デフォルトの `TaskAbortedError` が設定されます。

#### `abortAll(reason?: unknown): number`

すべてのアクティブなタスクを中断し、中断した件数を返します。

#### `getSnapshot(): QueueSnapshot`

現在のキュー状態とタスク一覧のスナップショットを返します。

* 状態変化が発生するまでは、何度呼び出しても**厳密等価（`===`）な同一オブジェクト**を返します。

#### `subscribe(listener: (snapshot: QueueSnapshot) => void): () => void`

スナップショットが更新されるたびに `listener` を呼び出します。戻り値として購読解除関数（`unsubscribe`）を返します。

#### `on<K QueueEventMap extends keyof>(event: K, listener: QueueEventMap[K]): () => void`

個別ライフサイクルイベントを購読し、解除関数を返します。

#### キュー制御メソッド（拡張機能）

* `pause(): void`: 新規タスクの実行開始を一時停止します（既に `running` のタスクは継続します）。
* `resume(): void`: 一時停止を解除し、並列数上限まで待機タスクの起動を再開します。
* `setConcurrency(concurrency: number): void`: 最大並列数を動的に変更します。上限を引き上げた場合は即座に待機タスクを起動します。
* `clearQueue(reason?: unknown): number`: `running` 中のタスクには触れず、`queued` 状態のタスクのみをすべて `aborted` にしてキャンセル件数を返します。

---

## 5. エッジケースと詳細仕様

### 5.1 重複制御ポリシー（`conflictPolicy`）

`options.name` が指定されたタスクを `add()` した際、既に同一の `name` を持つ `queued` または `running` のタスクが存在する場合の挙動を制御します。

| ポリシー | 振る舞い | 主なユースケース |
| --- | --- | --- |
| `"allow"` | 既存の同名タスクに影響を与えず、そのままキューへ追加する。 | 並列ダウンロード、バッチ処理 |
| `"replace"` | 既存の同名アクティブタスクをすべて `abort()` してから、新しいタスクを登録する。 | 検索サジェスト、自動保存、画面遷移時の最新データ取得 |
| `"ignore"` | 既存の同名アクティブタスクが 1 件以上あれば新規登録をスキップし、`TaskIgnoredError` で reject された `NinjaPromise` を返す。 | 二重送信防止、重複ジョブの抑止 |

※ `options.name` が未指定（`undefined`）の場合、`conflictPolicy` は常に `"allow"` として扱われます。

### 5.2 スナップショット待機 vs ドレイン待機（`includeFuture`）

* **`includeFuture: false`（デフォルト）**
`wait()` / `waitAll()` が呼ばれた瞬間の `queued` と `running` のタスク ID 集合をスナップショットとして固定し、その集合に含まれるタスクがすべて終端状態になった時点で完了とします。待機中に同名タスクが追加されても待ちません。
* **`includeFuture: true`（ドレインモード）**
待機開始後も新規 `add()` を監視し、条件に一致するタスクが追加されると自動的に追跡対象へ編入します。条件に一致する `queued` / `running` タスクが完全に 0 件になった瞬間に完了します。

### 5.3 複合 `AbortSignal` の生成仕様

タスクごとに内部 `AbortController` を保持し、以下のシグナルを統合して `context.signal` を構築します。

1. キュー内部コントローラ（`abort()` / `abortAll()` / `conflictPolicy: "replace"` / `clearQueue()` 用）
2. 外部シグナル（`AddTaskOptions.signal`）
3. タイムアウトシグナル（`timeoutMs` または `defaultTimeoutMs` 指定時の `AbortSignal.timeout()`）
4. `NinjaPromise` キャンセル連動シグナル

これらを `AbortSignal.any()` で結合し、どの経路で中断された場合でも `context.signal.aborted === true` および適切な `context.signal.reason` が参照できるようにします。タスクが終端状態に到達した時点で、外部 `signal` に登録した内部リスナーはすべて解除します。

---

## 6. エラークラス仕様

```ts
export class NinjaQueueError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "NinjaQueueError";
  }
}

export class TaskAbortedError extends NinjaQueueError {
  constructor(message = "Task was aborted", options?: ErrorOptions) {
    super(message, options);
    this.name = "TaskAbortedError";
  }
}

export class TaskTimeoutError extends NinjaQueueError {
  readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`Task timed out after ${timeoutMs}ms`);
    this.name = "TaskTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export class TaskIgnoredError extends NinjaQueueError {
  readonly taskName: string;
  constructor(taskName: string) {
    super(`Task "${taskName}" was ignored due to conflictPolicy: "ignore"`);
    this.name = "TaskIgnoredError";
    this.taskName = taskName;
  }
}

```

---

## 7. 利用イメージ

### 基本操作・正規表現による一括待機とキャンセル

```ts
import { NinjaQueue } from "ninja-queue";

const queue = new NinjaQueue({ concurrency: 4 });

// 状態購読
const unsubscribe = queue.subscribe((snap) => {
  console.log(`Running: ${snap.runningCount}, Queued: ${snap.queuedCount}`);
});

// タスク登録（単体待機も可能）
const profilePromise = queue.add(
  async ({ signal }) => {
    const res = await fetch("/api/profile", { signal });
    return res.json();
  },
  { name: "sync:profile", timeoutMs: 5000 }
);

queue.add(
  async ({ signal }) => fetch("/api/settings", { signal }),
  { name: "sync:settings" }
);

// 正規表現に一致するタスクの完了を待機（3秒で待機のみタイムアウト）
const summary = await queue.wait(/^sync:/, {
  signal: AbortSignal.timeout(3000),
});
console.log(summary); // { total: 2, fulfilled: 2, rejected: 0, aborted: 0 }

// 特定の名前空間のタスクを一括キャンセル
queue.abort(/^sync:/, "User logged out");

// 全タスク終了まで待機
await queue.waitAll();
unsubscribe();

```

### 検索サジェストでの `conflictPolicy: "replace"` 活用

```ts
const searchQueue = new NinjaQueue({
  concurrency: 1,
  defaultConflictPolicy: "replace",
});

function onQueryChange(query: string) {
  // 前の "search" タスクが実行中・待機中なら自動で abort してから最新クエリを実行
  return searchQueue.add(
    async ({ signal }) => {
      const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal });
      return res.json();
    },
    { name: "search" }
  );
}

```
