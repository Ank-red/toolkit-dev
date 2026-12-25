/**
 * 構造化エラー契約・全件蓄積型 Result・公称 Branded 型基盤 (`@ankred/toolkit-dev/contract`)
 *
 * 例外送出（プログラム不変条件違反）と業務・検証エラーを明確に分離し、
 * `<層>_<DOMAIN>_<原因>` の固定形式エラーコードと複数エラーの一括返却を型安全に扱う。
 * 外部ランタイム依存および `Bun.` グローバル非依存（Node.js / Bun / ブラウザ共通利用可能）。
 */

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
  /** 機械判別用の構造化エラーコード */
  readonly code: AnkErrorCode;
  /** 利用者または呼び出し元へ伝える平易な日本語メッセージ */
  readonly message: string;
  /** 対象フィールド名またはドット区切りパス（任意） */
  readonly field?: TField;
}

/** `buildErrorCode` の入力オプション */
export interface BuildErrorCodeOptions<TDomain extends string = string> {
  /** エラー発生層（既定: `"C"`） */
  readonly layer?: AnkErrorLayer;
  /** ドメイン識別子（英数字・アンダースコア推奨、自動でアッパーケース化） */
  readonly domain: TDomain;
  /** エラー原因分類 */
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

const FALLBACK_ISSUE: AnkIssue<never> = {
  code: "C_CONTRACT_UNEXPECTED",
  message: "不明なエラーが発生しました。",
};

/**
 * 検証済みの値へ公称 Branded 型ラベルを付与する
 */
export function brand<T, TLabel extends string>(value: T): Brand<T, TLabel> {
  return value as Brand<T, TLabel>;
}

/**
 * 発生層・ドメイン・原因分類から正規化された `AnkErrorCode` を組み立てる
 */
export function buildErrorCode<TDomain extends string>(
  options: BuildErrorCodeOptions<TDomain>,
): AnkErrorCode<TDomain> {
  const layer = options.layer ?? "C";
  const normalizedDomain =
    options.domain
      .trim()
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .toUpperCase() || "GENERAL";
  return `${layer}_${normalizedDomain}_${options.reason}` as AnkErrorCode<TDomain>;
}

/**
 * 単一の `AnkIssue` オブジェクトを生成する
 */
export function createIssue<TField extends string = string>(
  issue: AnkIssue<TField>,
): AnkIssue<TField> {
  return issue.field !== undefined
    ? { code: issue.code, message: issue.message, field: issue.field }
    : { code: issue.code, message: issue.message };
}

/**
 * 成功結果（`AnkOk<T>`）を生成する
 */
export function ok<T>(value: T): AnkOk<T> {
  return { ok: true, value };
}

/**
 * 1 件または複数件の `AnkIssue` から失敗結果（`AnkErr`）を生成する
 *
 * 空配列が渡された場合も型不変条件を壊さないよう既定の `UNEXPECTED` 指摘を補完する。
 */
export function err<TField extends string = string>(
  issueOrIssues: AnkIssue<TField> | readonly AnkIssue<TField>[],
): AnkErr<TField> {
  if (!Array.isArray(issueOrIssues)) {
    const single = createIssue<TField>(issueOrIssues as AnkIssue<TField>);
    return { ok: false, issues: [single] };
  }
  const list = issueOrIssues as readonly AnkIssue<TField>[];
  const first = list[0];
  if (!first) {
    return { ok: false, issues: [FALLBACK_ISSUE] };
  }
  const rest = list.slice(1).map((item) => createIssue<TField>(item));
  return { ok: false, issues: [createIssue<TField>(first), ...rest] };
}

/**
 * 成功時のみ値を変換し、失敗時は保持しているエラー一覧をそのまま伝播する
 */
export function mapResult<T, U, TField extends string = string>(
  result: AnkResult<T, TField>,
  mapper: (value: T) => U,
): AnkResult<U, TField> {
  if (!result.ok) {
    return result;
  }
  return ok(mapper(result.value));
}

/**
 * 成功時は内部値を返し、失敗時は指定したフォールバック値を返す
 */
export function unwrapOr<T, TField extends string = string>(
  result: AnkResult<T, TField>,
  fallback: T,
): T {
  return result.ok ? result.value : fallback;
}

/**
 * 複数項目のバリデーション指摘を途中で打ち切らず全件蓄積して `AnkResult` へ変換するコレクター
 */
export class IssueCollector<TField extends string = string> {
  readonly #issues: AnkIssue<TField>[] = [];

  /** 1 件以上のエラーが蓄積されているか */
  get hasIssues(): boolean {
    return this.#issues.length > 0;
  }

  /** 現在蓄積されているエラー一覧の読み取り専用コピー */
  get items(): readonly AnkIssue<TField>[] {
    return [...this.#issues];
  }

  /** エラー指摘を 1 件追加する */
  add(issue: AnkIssue<TField>): this {
    this.#issues.push(createIssue(issue));
    return this;
  }

  /** 複数のエラー指摘を一括追加する */
  addAll(issues: readonly AnkIssue<TField>[]): this {
    for (const item of issues) {
      this.#issues.push(createIssue(item));
    }
    return this;
  }

  /**
   * 別の `AnkResult` を取り込み、成功時はその値を返し、失敗時はエラーを蓄積して `undefined` を返す
   */
  absorb<T>(result: AnkResult<T, TField>): T | undefined {
    if (result.ok) {
      return result.value;
    }
    this.addAll(result.issues);
    return undefined;
  }

  /**
   * エラーが 0 件なら `buildValue()` で成功結果を生成し、1 件以上あれば全エラーを含む失敗結果を返す
   */
  toResult<T>(buildValue: () => T): AnkResult<T, TField> {
    if (this.#issues.length > 0) {
      return err(this.#issues);
    }
    return ok(buildValue());
  }
}
