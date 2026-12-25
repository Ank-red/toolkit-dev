declare const BRAND_SYMBOL: unique symbol;

/** 同型のプリミティブ値（各種 ID 等）の取り違えを防ぐ公称 Branded 型 */
export type Brand<T, TLabel extends string> = T & {
  readonly [BRAND_SYMBOL]: TLabel;
};

/** エラー発生層の 1 文字識別子（F: UI/View, S: State, C: Core, I: IO/IPC/Storage, W: Worker/Backend） */
export type AnkErrorLayer = "F" | "S" | "C" | "I" | "W";

/** エラー原因の標準分類コード */
export type AnkErrorReason =
  "EMPTY" | "RANGE" | "FORMAT" | "CONFLICT" | "AUTH" | "IO" | "UNEXPECTED";

/** ドメイン識別子中のハイフンをアンダースコアへ正規化してアッパーケース化する型 */
export type NormalizeErrorDomain<TDomain extends string> =
  TDomain extends `${infer THead}-${infer TTail}`
    ? `${Uppercase<THead>}_${NormalizeErrorDomain<TTail>}`
    : Uppercase<TDomain>;

/** 標準構造化エラーコード（例: `"C_IMPORT_FORMAT"` / `"I_STORAGE_IO"` / `"S_PIN_AUTH"`） */
export type AnkErrorCode<TDomain extends string = string> =
  `${AnkErrorLayer}_${NormalizeErrorDomain<TDomain>}_${AnkErrorReason}`;

/** 1 件以上の要素を保証する非空読み取り専用配列型 */
export type NonEmptyArray<T> = readonly [T, ...T[]];

/** 単一の構造化エラー・バリデーション指摘項目 */
export interface AnkIssue<TField extends string = string> {
  readonly code: AnkErrorCode;
  readonly message: string;
  readonly field?: TField;
}

/** `buildErrorCode` の入力オプション */
export interface BuildErrorCodeOptions<TDomain extends string = string> {
  readonly layer?: AnkErrorLayer;
  readonly domain: TDomain;
  readonly reason: AnkErrorReason;
}

/** 成功を表す Result バリアント */
export interface AnkOk<T> {
  readonly ok: true;
  readonly value: T;
}

/** 失敗（1 件以上の構造化エラー保持）を表す Result バリアント */
export interface AnkErr<TField extends string = string> {
  readonly ok: false;
  readonly issues: NonEmptyArray<AnkIssue<TField>>;
}

/** 成功値または非空の構造化エラー配列を保持する Discriminated Union */
export type AnkResult<T, TField extends string = string> =
  AnkOk<T> | AnkErr<TField>;

/** 検証済みの値へ公称 Branded 型ラベルを付与する */
export declare function brand<T, TLabel extends string>(
  value: T,
): Brand<T, TLabel>;

/** 発生層・ドメイン・原因分類から正規化された `AnkErrorCode` を組み立てる */
export declare function buildErrorCode<TDomain extends string>(
  options: BuildErrorCodeOptions<TDomain>,
): AnkErrorCode<TDomain>;

/** 単一の `AnkIssue` オブジェクトを生成する */
export declare function createIssue<TField extends string = string>(
  issue: AnkIssue<TField>,
): AnkIssue<TField>;

/** 成功結果（`AnkOk<T>`）を生成する */
export declare function ok<T>(value: T): AnkOk<T>;

/** 1 件または複数件の `AnkIssue` から失敗結果（`AnkErr`）を生成する */
export declare function err<TField extends string = string>(
  issueOrIssues: AnkIssue<TField> | readonly AnkIssue<TField>[],
): AnkErr<TField>;

/** 成功時のみ値を変換し、失敗時は保持しているエラー一覧をそのまま伝播する */
export declare function mapResult<T, U, TField extends string = string>(
  result: AnkResult<T, TField>,
  mapper: (value: T) => U,
): AnkResult<U, TField>;

/** 成功時は内部値を返し、失敗時は指定したフォールバック値を返す */
export declare function unwrapOr<T, TField extends string = string>(
  result: AnkResult<T, TField>,
  fallback: T,
): T;

/** 複数項目のバリデーション指摘を途中で打ち切らず全件蓄積して `AnkResult` へ変換するコレクター */
export declare class IssueCollector<TField extends string = string> {
  get hasIssues(): boolean;
  get items(): readonly AnkIssue<TField>[];
  add(issue: AnkIssue<TField>): this;
  addAll(issues: readonly AnkIssue<TField>[]): this;
  absorb<T>(result: AnkResult<T, TField>): T | undefined;
  toResult<T>(buildValue: () => T): AnkResult<T, TField>;
}
