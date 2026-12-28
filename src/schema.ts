/**
 * 外部依存ゼロの宣言的データスキーマ・正規化・全件蓄積バリデーション基盤 (`@ankred/toolkit-dev/schema`)
 *
 * 1 つのスキーマ定義から「静的な TypeScript 型 (`InferSchema`)」「実行時型ガード (`is`)」
 * 「範囲クランプ等の正規化」「プロトタイプ汚染防御付き全件エラー収集 (`parse` → `AnkResult`)」を導出する。 `Bun.`
 * グローバル非依存（Node.js / Bun / ブラウザ共通利用可能）。
 */

import type {
  AnkErrorLayer,
  AnkErrorReason,
  AnkIssue,
  AnkResult,
} from "./contract.ts";
import {
  buildErrorCode,
  createIssue,
  err,
  IssueCollector,
  ok,
} from "./contract.ts";
import { FORBIDDEN_OBJECT_KEYS, isSafePlainRecord } from "./security.ts";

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

function resolveContext(options?: SchemaParseOptions): SchemaContext {
  return {
    layer: options?.layer ?? "C",
    domain: options?.domain ?? "SCHEMA",
    path: options?.path && options.path.length > 0 ? options.path : undefined,
  };
}

function joinPath(base: string | undefined, segment: string | number): string {
  if (typeof segment === "number") {
    return base ? `${base}[${segment}]` : `[${segment}]`;
  }
  return base ? `${base}.${segment}` : segment;
}

function makeSchemaIssue(
  ctx: SchemaContext,
  details: {
    readonly reason: AnkErrorReason;
    readonly message: string;
    readonly fieldOverride?: string;
  },
): AnkIssue {
  const field = details.fieldOverride ?? ctx.path;
  return createIssue({
    code: buildErrorCode({
      layer: ctx.layer,
      domain: ctx.domain,
      reason: details.reason,
    }),
    message: details.message,
    ...(field !== undefined ? { field } : {}),
  });
}

function formatTargetLabel(
  label: string | undefined,
  ctx: SchemaContext,
): string {
  return label ?? ctx.path ?? "値";
}

/** 検証関数から共通メソッド（`parse` / `parseOrThrow` / `is`）を備えた `Schema<T>` を構築する */
export function createSchema<T>(
  runner: (input: unknown, ctx: SchemaContext) => AnkResult<T>,
): Schema<T> {
  return {
    parse(input: unknown, options?: SchemaParseOptions): AnkResult<T> {
      return runner(input, resolveContext(options));
    },
    parseOrThrow(input: unknown, options?: SchemaParseOptions): T {
      const result = runner(input, resolveContext(options));
      if (result.ok) {
        return result.value;
      }
      const summary = result.issues
        .map((issue) =>
          issue.field
            ? `[${issue.code}] ${issue.field}: ${issue.message}`
            : `[${issue.code}] ${issue.message}`,
        )
        .join("; ");
      throw new Error(summary);
    },
    is(input: unknown): input is T {
      return runner(input, resolveContext()).ok;
    },
  };
}

/** 任意の値をそのまま通すスキーマ */
export function unknownSchema(): Schema<unknown> {
  return createSchema((input) => ok(input));
}

/** 文字列の型・長さ・文字種・前後空白トリムを宣言するスキーマ */
export function stringSchema(
  options: StringSchemaOptions = {},
): Schema<string> {
  return createSchema((input, ctx) => {
    const target = formatTargetLabel(options.label, ctx);
    if (typeof input !== "string") {
      return err(
        makeSchemaIssue(ctx, {
          reason: input === undefined || input === null ? "EMPTY" : "FORMAT",
          message: `${target}は文字列で指定してください。`,
        }),
      );
    }

    const value = options.trim ? input.trim() : input;
    if (options.nonEmpty && value.length === 0) {
      return err(
        makeSchemaIssue(ctx, {
          reason: "EMPTY",
          message: `${target}を入力してください。`,
        }),
      );
    }

    const collector = new IssueCollector();
    if (options.minLength !== undefined && value.length < options.minLength) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.minLength}文字以上で指定してください。`,
        }),
      );
    }
    if (options.maxLength !== undefined && value.length > options.maxLength) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.maxLength}文字以下で指定してください。`,
        }),
      );
    }
    if (options.pattern !== undefined && !options.pattern.test(value)) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "FORMAT",
          message: `${target}の形式が正しくありません。`,
        }),
      );
    }

    return collector.toResult(() => value);
  });
}

function clampNumberValue(input: number, options: NumberSchemaOptions): number {
  let value = input;
  if (options.min !== undefined && value < options.min) {
    value = options.min;
  }
  if (options.max !== undefined && value > options.max) {
    value = options.max;
  }
  return options.integer ? Math.round(value) : value;
}

/** 有限数値の型・整数制約・最小／最大範囲（またはクランプ正規化）を宣言するスキーマ */
export function numberSchema(
  options: NumberSchemaOptions = {},
): Schema<number> {
  if (
    options.min !== undefined &&
    options.max !== undefined &&
    options.min > options.max
  ) {
    throw new Error(
      `numberSchema の範囲指定が不正です: min (${options.min}) は max (${options.max}) 以下にしてください。`,
    );
  }
  return createSchema((input, ctx) => {
    const target = formatTargetLabel(options.label, ctx);
    if (typeof input !== "number" || !Number.isFinite(input)) {
      return err(
        makeSchemaIssue(ctx, {
          reason: input === undefined || input === null ? "EMPTY" : "FORMAT",
          message: `${target}は有効な数値で指定してください。`,
        }),
      );
    }

    if (options.clamp) {
      return ok(clampNumberValue(input, options));
    }

    const collector = new IssueCollector();
    if (options.integer && !Number.isInteger(input)) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "FORMAT",
          message: `${target}は整数で指定してください。`,
        }),
      );
    }
    if (options.min !== undefined && input < options.min) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.min}以上で指定してください。`,
        }),
      );
    }
    if (options.max !== undefined && input > options.max) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.max}以下で指定してください。`,
        }),
      );
    }

    return collector.toResult(() => input);
  });
}

/** 真偽値を検証するスキーマ */
export function booleanSchema(
  options: { readonly label?: string } = {},
): Schema<boolean> {
  return createSchema((input, ctx) => {
    if (typeof input !== "boolean") {
      const target = formatTargetLabel(options.label, ctx);
      return err(
        makeSchemaIssue(ctx, {
          reason: input === undefined || input === null ? "EMPTY" : "FORMAT",
          message: `${target}は真偽値（true / false）で指定してください。`,
        }),
      );
    }
    return ok(input);
  });
}

/** 単一のリテラル値との厳密一致を検証するスキーマ */
export function literalSchema<const T extends string | number | boolean | null>(
  expected: T,
): Schema<T> {
  return createSchema((input, ctx) => {
    if (input !== expected) {
      return err(
        makeSchemaIssue(ctx, {
          reason: "FORMAT",
          message: `${formatTargetLabel(undefined, ctx)}は ${JSON.stringify(expected)} である必要があります。`,
        }),
      );
    }
    return ok(expected);
  });
}

/** 許可された文字列リテラル集合のいずれかであることを検証するスキーマ */
export function enumSchema<
  const TValues extends readonly [string, ...string[]],
>(
  values: TValues,
  options: { readonly label?: string } = {},
): Schema<TValues[number]> {
  const allowed = new Set<string>(values);
  return createSchema((input, ctx) => {
    if (typeof input !== "string" || !allowed.has(input)) {
      const target = formatTargetLabel(options.label, ctx);
      return err(
        makeSchemaIssue(ctx, {
          reason: "FORMAT",
          message: `${target}は次のいずれかで指定してください: ${values.join(", ")}`,
        }),
      );
    }
    return ok(input as TValues[number]);
  });
}

/** 配列および全要素の検証・件数上限（または切り詰め）を宣言するスキーマ */
export function arraySchema<T>(
  itemSchema: Schema<T>,
  options: ArraySchemaOptions = {},
): Schema<T[]> {
  return createSchema((input, ctx) => {
    const target = formatTargetLabel(options.label, ctx);
    if (!Array.isArray(input)) {
      return err(
        makeSchemaIssue(ctx, {
          reason: input === undefined || input === null ? "EMPTY" : "FORMAT",
          message: `${target}は配列で指定してください。`,
        }),
      );
    }

    const rawItems =
      options.truncate &&
      options.maxLength !== undefined &&
      input.length > options.maxLength
        ? input.slice(0, options.maxLength)
        : input;

    const collector = new IssueCollector();
    if (
      options.minLength !== undefined &&
      rawItems.length < options.minLength
    ) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.minLength}件以上必要です。`,
        }),
      );
    }
    if (
      !options.truncate &&
      options.maxLength !== undefined &&
      rawItems.length > options.maxLength
    ) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.maxLength}件以下で指定してください。`,
        }),
      );
    }

    const parsedItems: T[] = [];
    for (let idx = 0; idx < rawItems.length; idx += 1) {
      const res = itemSchema.parse(rawItems[idx], {
        layer: ctx.layer,
        domain: ctx.domain,
        path: joinPath(ctx.path, idx),
      });
      const val = collector.absorb(res);
      if (res.ok) {
        parsedItems.push(val as T);
      }
    }

    return collector.toResult(() => parsedItems);
  });
}

/** プロトタイプ汚染キーを遮断しつつ任意キーの辞書レコードを検証するスキーマ */
export function recordSchema<V>(
  valueSchema: Schema<V>,
  options: { readonly maxEntries?: number; readonly label?: string } = {},
): Schema<Record<string, V>> {
  return createSchema((input, ctx) => {
    const target = formatTargetLabel(options.label, ctx);
    if (!isSafePlainRecord(input)) {
      return err(
        makeSchemaIssue(ctx, {
          reason: "FORMAT",
          message: `${target}は安全なオブジェクト形式で指定してください。`,
        }),
      );
    }

    const entries = Object.entries(input);
    const collector = new IssueCollector();
    if (
      options.maxEntries !== undefined &&
      entries.length > options.maxEntries
    ) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}の項目数は${options.maxEntries}件以下で指定してください。`,
        }),
      );
    }

    const out: Record<string, V> = {};
    for (const [key, rawVal] of entries) {
      const res = valueSchema.parse(rawVal, {
        layer: ctx.layer,
        domain: ctx.domain,
        path: joinPath(ctx.path, key),
      });
      const val = collector.absorb(res);
      if (res.ok) {
        out[key] = val as V;
      }
    }

    return collector.toResult(() => out);
  });
}

/**
 * 構造化オブジェクトの形状を宣言し、プロトタイプ汚染防御と全フィールド一括エラー収集を行うスキーマ
 *
 * 既定ではスキーマに定義されていない余剰キー（危険なローカルパス注入等）を出力に含めず安全に除去する。
 */
export function objectSchema<TShape extends Record<string, Schema<unknown>>>(
  shape: TShape,
  options: ObjectSchemaOptions = {},
): Schema<InferObjectShape<TShape>> {
  const shapeEntries = Object.entries(shape);
  const knownKeys = new Set(Object.keys(shape));

  return createSchema((input, ctx) => {
    const target = formatTargetLabel(options.label, ctx);
    if (!isSafePlainRecord(input)) {
      return err(
        makeSchemaIssue(ctx, {
          reason: input === undefined || input === null ? "EMPTY" : "FORMAT",
          message: `${target}は安全なオブジェクト形式で指定してください。`,
        }),
      );
    }

    const collector = new IssueCollector();
    if (options.strict) {
      for (const actualKey of Object.keys(input)) {
        if (!knownKeys.has(actualKey)) {
          collector.add(
            makeSchemaIssue(ctx, {
              reason: "FORMAT",
              message: `未定義のプロパティ "${actualKey}" は指定できません。`,
              fieldOverride: joinPath(ctx.path, actualKey),
            }),
          );
        }
      }
    }

    const output: Record<string, unknown> = {};
    for (const [key, fieldSchema] of shapeEntries) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
      const fieldResult = fieldSchema.parse(input[key], {
        layer: ctx.layer,
        domain: ctx.domain,
        path: joinPath(ctx.path, key),
      });
      if (!fieldResult.ok) {
        collector.addAll(fieldResult.issues);
        continue;
      }
      if (fieldResult.value !== undefined) {
        output[key] = fieldResult.value;
      }
    }

    return collector.toResult(() => output as InferObjectShape<TShape>);
  });
}

/** `undefined` を許容するオプショナルラッパースキーマ */
export function optionalSchema<T>(inner: Schema<T>): Schema<T | undefined> {
  return createSchema((input, ctx) => {
    if (input === undefined) {
      return ok(undefined);
    }
    return inner.parse(input, ctx);
  });
}

/** `null` を許容する Nullable ラッパースキーマ */
export function nullableSchema<T>(inner: Schema<T>): Schema<T | null> {
  return createSchema((input, ctx) => {
    if (input === null) {
      return ok(null);
    }
    return inner.parse(input, ctx);
  });
}

/** `undefined` の場合に既定値を補完して検証済み値を返すスキーマ */
export function withDefaultSchema<T>(
  inner: Schema<T>,
  defaultValue: T,
): Schema<T> {
  return createSchema((input, ctx) => {
    if (input === undefined) {
      return ok(defaultValue);
    }
    return inner.parse(input, ctx);
  });
}

/** 複数の候補スキーマのいずれかに合致することを検証する Union スキーマ */
export function unionSchema<
  const TSchemas extends readonly [Schema<unknown>, ...Schema<unknown>[]],
>(
  schemas: TSchemas,
  options: { readonly label?: string } = {},
): Schema<InferSchema<TSchemas[number]>> {
  return createSchema((input, ctx) => {
    for (const candidate of schemas) {
      const res = candidate.parse(input, ctx);
      if (res.ok) {
        return res as AnkResult<InferSchema<TSchemas[number]>>;
      }
    }
    const target = formatTargetLabel(options.label, ctx);
    return err(
      makeSchemaIssue(ctx, {
        reason: "FORMAT",
        message: `${target}がいずれの許可形式にも一致しません。`,
      }),
    );
  });
}

/** 検証通過後の値に対してクロスフィールド不変条件などの追加検証を付与するスキーマ */
export function refineSchema<T>(
  inner: Schema<T>,
  rule: RefineRule<T>,
): Schema<T> {
  return createSchema((input, ctx) => {
    const base = inner.parse(input, ctx);
    if (!base.ok) {
      return base;
    }
    if (!rule.check(base.value)) {
      const fieldOverride = rule.field
        ? joinPath(ctx.path, rule.field)
        : ctx.path;
      return err(
        makeSchemaIssue(ctx, {
          reason: rule.reason ?? "FORMAT",
          message: rule.message,
          fieldOverride,
        }),
      );
    }
    return base;
  });
}

/** 検証通過後の値を別の型（Branded ID や正規化済み構造体）へ変換するスキーマ */
export function transformSchema<TIn, TOut>(
  inner: Schema<TIn>,
  mapper: (value: TIn) => TOut,
): Schema<TOut> {
  return createSchema((input, ctx) => {
    const base = inner.parse(input, ctx);
    if (!base.ok) {
      return base;
    }
    return ok(mapper(base.value));
  });
}

/** 宣言的スキーマ定義のための名前空間ビルダー */
export const s = {
  unknown: unknownSchema,
  string: stringSchema,
  number: numberSchema,
  boolean: booleanSchema,
  literal: literalSchema,
  enum: enumSchema,
  array: arraySchema,
  record: recordSchema,
  object: objectSchema,
  optional: optionalSchema,
  nullable: nullableSchema,
  withDefault: withDefaultSchema,
  union: unionSchema,
  refine: refineSchema,
  transform: transformSchema,
} as const;
