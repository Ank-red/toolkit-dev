import type { AnkErrorLayer, AnkErrorReason, AnkResult } from "./contract.js";

/** スキーマ検証実行時のコンテキスト設定 */
export interface SchemaParseOptions {
  readonly layer?: AnkErrorLayer;
  readonly domain?: string;
  readonly path?: string;
}

/** スキーマ実行時の解決済みコンテキスト */
export interface SchemaContext {
  readonly layer: AnkErrorLayer;
  readonly domain: string;
  readonly path: string | undefined;
}

/** 宣言的スキーマの共通インターフェース */
export interface Schema<T> {
  parse(input: unknown, options?: SchemaParseOptions): AnkResult<T>;
  parseOrThrow(input: unknown, options?: SchemaParseOptions): T;
  is(input: unknown): input is T;
}

/** `Schema<T>` から静的 TypeScript 型 `T` を抽出するユーティリティ型 */
export type InferSchema<TSchema extends Schema<unknown>> =
  TSchema extends Schema<infer T> ? T : never;

/** `s.string` の制約・正規化オプション */
export interface StringSchemaOptions {
  readonly trim?: boolean;
  readonly nonEmpty?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: RegExp;
  readonly label?: string;
}

/** `s.number` の制約・正規化オプション */
export interface NumberSchemaOptions {
  readonly integer?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly clamp?: boolean;
  readonly label?: string;
}

/** `s.array` の制約・正規化オプション */
export interface ArraySchemaOptions {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly truncate?: boolean;
  readonly label?: string;
}

/** `s.object` の検証オプション */
export interface ObjectSchemaOptions {
  readonly strict?: boolean;
  readonly label?: string;
}

/** `s.refine` の追加制約定義 */
export interface RefineRule<T> {
  readonly check: (value: T) => boolean;
  readonly message: string;
  readonly reason?: AnkErrorReason;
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

/** 検証関数から共通メソッドを備えた `Schema<T>` を構築する */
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
  options?: { readonly label?: string },
): Schema<TValues[number]>;

/** 配列および全要素の検証・件数上限（または切り詰め）を宣言するスキーマ */
export declare function arraySchema<T>(
  itemSchema: Schema<T>,
  options?: ArraySchemaOptions,
): Schema<T[]>;

/** プロトタイプ汚染キーを遮断しつつ任意キーの辞書レコードを検証するスキーマ */
export declare function recordSchema<V>(
  valueSchema: Schema<V>,
  options?: { readonly maxEntries?: number; readonly label?: string },
): Schema<Record<string, V>>;

/** 構造化オブジェクトの形状を宣言し、プロトタイプ汚染防御と全フィールド一括エラー収集を行うスキーマ */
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
  options?: { readonly label?: string },
): Schema<InferSchema<TSchemas[number]>>;

/** 検証通過後の値に対してクロスフィールド不変条件などの追加検証を付与するスキーマ */
export declare function refineSchema<T>(
  inner: Schema<T>,
  rule: RefineRule<T>,
): Schema<T>;

/** 検証通過後の値を別の型へ変換するスキーマ */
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
