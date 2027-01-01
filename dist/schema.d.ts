/**
 * 外部依存ゼロの宣言的データスキーマ・正規化・全件蓄積バリデーション基盤 (`@ankred/toolkit-dev/schema`)
 *
 * 1 つのスキーマ定義から「静的な TypeScript 型 (`InferSchema`)」「実行時型ガード (`is`)」
 * 「範囲クランプ等の正規化」「プロトタイプ汚染防御付き全件エラー収集 (`parse` → `AnkResult`)」を導出する。 `Bun.`
 * グローバル非依存（Node.js / Bun / ブラウザ共通利用可能）。
 */
import type { AnkErrorLayer, AnkErrorReason, AnkResult } from "./contract.js";
/** スキーマ検証実行時のコンテキスト設定 */
export interface SchemaParseOptions {
  /** エラーコードの発生層（既定: `"C"`） */
  readonly layer?: AnkErrorLayer;
  /** エラーコードのドメイン名（既定: `"SCHEMA"`） */
  readonly domain?: string;
  /** ネスト検証時のフィールドパス接頭辞 */
  readonly path?: string;
}
/** 宣言的スキーマの共通インターフェース */
export interface Schema<T> {
  /** 入力値を検証・正規化し、成功値または全件蓄積された `AnkIssue` 一覧を含む `AnkResult<T>` を返す */
  parse(input: unknown, options?: SchemaParseOptions): AnkResult<T>;
  /** 入力値を検証・正規化し、失敗時はエラー一覧を結合した `Error` を送出する */
  parseOrThrow(input: unknown, options?: SchemaParseOptions): T;
  /** 入力値がスキーマを満たすか判定する TypeScript 型ガード */
  is(input: unknown): input is T;
}
/** `Schema<T>` から静的 TypeScript 型 `T` を抽出するユーティリティ型 */
export type InferSchema<TSchema extends Schema<unknown>> =
  TSchema extends Schema<infer T> ? T : never;
/** `s.string` の制約・正規化オプション */
export interface StringSchemaOptions {
  /** 前後空白を `trim()` で自動除去するか（既定: `false`） */
  readonly trim?: boolean;
  /** 空文字を禁止するか（`EMPTY` エラーとして分類、既定: `false`） */
  readonly nonEmpty?: boolean;
  /** 最小文字数 */
  readonly minLength?: number;
  /** 最大文字数 */
  readonly maxLength?: number;
  /** 許容する正規表現パターン */
  readonly pattern?: RegExp;
  /** エラーメッセージ用の表示名 */
  readonly label?: string;
}
/** `s.number` の制約・正規化オプション */
export interface NumberSchemaOptions {
  /** 整数のみを許可するか（既定: `false`） */
  readonly integer?: boolean;
  /** 最小値（閉区間） */
  readonly min?: number;
  /** 最大値（閉区間） */
  readonly max?: number;
  /** `min` / `max` 超過時にエラーとせず範囲内へクランプ正規化するか（既定: `false`） */
  readonly clamp?: boolean;
  /** エラーメッセージ用の表示名 */
  readonly label?: string;
}
/** `s.array` の制約・正規化オプション */
export interface ArraySchemaOptions {
  /** 最小要素数 */
  readonly minLength?: number;
  /** 最大要素数 */
  readonly maxLength?: number;
  /** `maxLength` 超過時にエラーとせず先頭 `maxLength` 件へ切り詰めるか（既定: `false`） */
  readonly truncate?: boolean;
  /** エラーメッセージ用の表示名 */
  readonly label?: string;
}
/** `s.object` の検証オプション */
export interface ObjectSchemaOptions {
  /** スキーマ未定義の余剰キーが存在する場合にエラーとするか（既定: `false`＝未定義キーは安全に除外） */
  readonly strict?: boolean;
  /** エラーメッセージ用の表示名 */
  readonly label?: string;
}
/** `s.refine` の追加制約定義 */
export interface RefineRule<T> {
  /** 条件を満たす場合に `true` を返す述語関数 */
  readonly check: (value: T) => boolean;
  /** 条件違反時の日本語エラーメッセージ */
  readonly message: string;
  /** エラー原因分類（既定: `"FORMAT"`） */
  readonly reason?: AnkErrorReason;
  /** 指摘対象の子フィールド名（任意） */
  readonly field?: string;
}
type OptionalKeys<TShape extends Record<string, Schema<unknown>>> = {
  [K in keyof TShape]: undefined extends InferSchema<TShape[K]> ? K : never;
}[keyof TShape];
type RequiredKeys<TShape extends Record<string, Schema<unknown>>> = Exclude<
  keyof TShape,
  OptionalKeys<TShape>
>;
/** オブジェクトスキーマ形状から導出される出力レコード型（省略可能キーを自動判別） */
export type InferObjectShape<TShape extends Record<string, Schema<unknown>>> = {
  [K in RequiredKeys<TShape>]: InferSchema<TShape[K]>;
} & {
  [K in OptionalKeys<TShape>]?: InferSchema<TShape[K]>;
};
/** スキーマ実行時の解決済みコンテキスト */
export interface SchemaContext {
  readonly layer: AnkErrorLayer;
  readonly domain: string;
  readonly path: string | undefined;
}
/** 検証関数から共通メソッド（`parse` / `parseOrThrow` / `is`）を備えた `Schema<T>` を構築する */
export declare function createSchema<T>(
  runner: (input: unknown, ctx: SchemaContext) => AnkResult<T>,
): Schema<T>;
/** 任意の値をそのまま通すスキーマ */
export declare function unknownSchema(): Schema<unknown>;
/** 文字列の型・長さ・文字種・前後空白トリムを宣言するスキーマ */
export declare function stringSchema(
  options?: StringSchemaOptions,
): Schema<string>;
/** 有限数値の型・整数制約・最小／最大範囲（またはクランプ正規化）を宣言するスキーマ */
export declare function numberSchema(
  options?: NumberSchemaOptions,
): Schema<number>;
/** 真偽値を検証するスキーマ */
export declare function booleanSchema(options?: {
  readonly label?: string;
}): Schema<boolean>;
/** 単一のリテラル値との厳密一致を検証するスキーマ */
export declare function literalSchema<
  const T extends string | number | boolean | null,
>(expected: T): Schema<T>;
/** 許可された文字列リテラル集合のいずれかであることを検証するスキーマ */
export declare function enumSchema<
  const TValues extends readonly [string, ...string[]],
>(
  values: TValues,
  options?: {
    readonly label?: string;
  },
): Schema<TValues[number]>;
/** 配列および全要素の検証・件数上限（または切り詰め）を宣言するスキーマ */
export declare function arraySchema<T>(
  itemSchema: Schema<T>,
  options?: ArraySchemaOptions,
): Schema<T[]>;
/** プロトタイプ汚染キーを遮断しつつ任意キーの辞書レコードを検証するスキーマ */
export declare function recordSchema<V>(
  valueSchema: Schema<V>,
  options?: {
    readonly maxEntries?: number;
    readonly label?: string;
  },
): Schema<Record<string, V>>;
/**
 * 構造化オブジェクトの形状を宣言し、プロトタイプ汚染防御と全フィールド一括エラー収集を行うスキーマ
 *
 * 既定ではスキーマに定義されていない余剰キー（危険なローカルパス注入等）を出力に含めず安全に除去する。
 */
export declare function objectSchema<
  TShape extends Record<string, Schema<unknown>>,
>(
  shape: TShape,
  options?: ObjectSchemaOptions,
): Schema<InferObjectShape<TShape>>;
/** `undefined` を許容するオプショナルラッパースキーマ */
export declare function optionalSchema<T>(
  inner: Schema<T>,
): Schema<T | undefined>;
/** `null` を許容する Nullable ラッパースキーマ */
export declare function nullableSchema<T>(inner: Schema<T>): Schema<T | null>;
/** `undefined` の場合に既定値を補完して検証済み値を返すスキーマ */
export declare function withDefaultSchema<T>(
  inner: Schema<T>,
  defaultValue: T,
): Schema<T>;
/** 複数の候補スキーマのいずれかに合致することを検証する Union スキーマ */
export declare function unionSchema<
  const TSchemas extends readonly [Schema<unknown>, ...Schema<unknown>[]],
>(
  schemas: TSchemas,
  options?: {
    readonly label?: string;
  },
): Schema<InferSchema<TSchemas[number]>>;
/** 検証通過後の値に対してクロスフィールド不変条件などの追加検証を付与するスキーマ */
export declare function refineSchema<T>(
  inner: Schema<T>,
  rule: RefineRule<T>,
): Schema<T>;
/** 検証通過後の値を別の型（Branded ID や正規化済み構造体）へ変換するスキーマ */
export declare function transformSchema<TIn, TOut>(
  inner: Schema<TIn>,
  mapper: (value: TIn) => TOut,
): Schema<TOut>;
/** 宣言的スキーマ定義のための名前空間ビルダー */
export declare const s: {
  readonly unknown: typeof unknownSchema;
  readonly string: typeof stringSchema;
  readonly number: typeof numberSchema;
  readonly boolean: typeof booleanSchema;
  readonly literal: typeof literalSchema;
  readonly enum: typeof enumSchema;
  readonly array: typeof arraySchema;
  readonly record: typeof recordSchema;
  readonly object: typeof objectSchema;
  readonly optional: typeof optionalSchema;
  readonly nullable: typeof nullableSchema;
  readonly withDefault: typeof withDefaultSchema;
  readonly union: typeof unionSchema;
  readonly refine: typeof refineSchema;
  readonly transform: typeof transformSchema;
};
export {};
