import { describe, expect, test } from "bun:test";
import type { Brand } from "../src/contract.ts";
import {
  brand,
  buildErrorCode,
  createIssue,
  err,
  IssueCollector,
  mapResult,
  ok,
  unwrapOr,
} from "../src/contract.ts";
import type { InferSchema } from "../src/schema.ts";
import { s } from "../src/schema.ts";

type AccountId = Brand<string, "AccountId">;

describe("contract: 構造化エラー・AnkResult・IssueCollector・Brand", () => {
  test("buildErrorCode と ok/err/mapResult/unwrapOr が型安全に動作する", () => {
    const code = buildErrorCode({
      layer: "W",
      domain: "admin-auth",
      reason: "AUTH",
    });
    expect(code).toBe("W_ADMIN_AUTH_AUTH");

    const success = ok(brand<string, "AccountId">("acc-1"));
    const mapped = mapResult(success, (id: AccountId) => `ID:${id}`);
    expect(mapped).toEqual({ ok: true, value: "ID:acc-1" });
    expect(unwrapOr(mapped, "fallback")).toBe("ID:acc-1");

    const failure = err(
      createIssue({
        code: "C_IMPORT_FORMAT",
        message: "CSVの列数が不正です。",
        field: "row",
      }),
    );
    expect(failure.ok).toBe(false);
    expect(failure.issues).toHaveLength(1);
    expect(unwrapOr(failure, "fallback")).toBe("fallback");

    // 空配列を渡した場合も非空不変条件を保持する
    const emptyFailure = err([]);
    expect(emptyFailure.ok).toBe(false);
    expect(emptyFailure.issues[0]?.code).toBe("C_CONTRACT_UNEXPECTED");
  });

  test("IssueCollector が途中で打ち切らず全件のエラーを蓄積して一括返却する", () => {
    const collector = new IssueCollector<"userId" | "password">();
    collector.add({
      code: "C_SETUP_EMPTY",
      message: "ユーザーIDを入力してください。",
      field: "userId",
    });
    collector.add({
      code: "C_SETUP_RANGE",
      message: "パスワードは10文字以上必要です。",
      field: "password",
    });

    expect(collector.hasIssues).toBe(true);
    const res = collector.toResult(() => ({ okUser: true }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.map((i) => i.code)).toEqual([
        "C_SETUP_EMPTY",
        "C_SETUP_RANGE",
      ]);
      expect(res.issues.map((i) => i.field)).toEqual(["userId", "password"]);
    }
  });
});

describe("schema: 外部依存ゼロの宣言的スキーマ・クランプ正規化・プロトタイプ汚染遮断", () => {
  const OverlayConfigSchema = s.refine(
    s.object({
      id: s.transform(s.string({ trim: true, nonEmpty: true }), (v) =>
        brand<string, "AccountId">(v),
      ),
      mode: s.enum(["driving", "walking", "transit"]),
      widthM: s.withDefault(
        s.number({ min: 0.1, max: 1.0, clamp: true }),
        0.35,
      ),
      tags: s.array(s.string({ trim: true, nonEmpty: true }), {
        maxLength: 3,
        truncate: true,
      }),
      note: s.optional(s.string({ maxLength: 20 })),
      range: s.object({
        minM: s.number({ min: 0 }),
        maxM: s.number({ min: 0 }),
      }),
    }),
    {
      check: (val) => val.range.maxM > val.range.minM,
      message: "maxM は minM より大きい値を指定してください。",
      reason: "RANGE",
      field: "range.maxM",
    },
  );

  type OverlayConfig = InferSchema<typeof OverlayConfigSchema>;

  test("正常値のクランプ・トリム・配列切り詰め・未定義余剰キー（危険パス等）の自動除外が機能する", () => {
    const raw = {
      id: "  acc-01  ",
      mode: "driving",
      widthM: 99,
      tags: [" a ", "b", "c", "d", "e"],
      openvrDllPath: "C:\\evil.dll",
      range: { minM: 0.2, maxM: 1.5 },
    };

    const res = OverlayConfigSchema.parse(raw, {
      layer: "I",
      domain: "OVERLAY",
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      const val: OverlayConfig = res.value;
      expect(val.id as string).toBe("acc-01");
      expect(val.widthM).toBe(1.0);
      expect(val.tags).toEqual(["a", "b", "c"]);
      expect("openvrDllPath" in (val as Record<string, unknown>)).toBe(false);
    }
    expect(OverlayConfigSchema.is(raw)).toBe(true);
  });

  test("複数フィールドに違反がある場合は途中で止まらず全フィールドの指摘を蓄積して返す", () => {
    const invalid = {
      id: "   ",
      mode: "flying",
      tags: "not-an-array",
      note: "これは20文字を明確に超えてしまう長すぎるメモ文字列です",
      range: { minM: -5, maxM: "bad" },
    };

    const res = OverlayConfigSchema.parse(invalid, {
      layer: "C",
      domain: "CONFIG",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const fields = res.issues.map((i) => i.field);
      expect(fields).toContain("id");
      expect(fields).toContain("mode");
      expect(fields).toContain("tags");
      expect(fields).toContain("note");
      expect(fields).toContain("range.minM");
      expect(fields).toContain("range.maxM");
      expect(res.issues[0]?.code).toBe("C_CONFIG_EMPTY");
    }

    expect(() =>
      OverlayConfigSchema.parseOrThrow(invalid, { domain: "CONFIG" }),
    ).toThrow(/C_CONFIG_/);
  });

  test("refine のクロスフィールド制約とプロトタイプ汚染ペイロード拒否が動作する", () => {
    const inverted = {
      id: "acc-1",
      mode: "walking",
      tags: [],
      range: { minM: 2.0, maxM: 0.5 },
    };
    const res = OverlayConfigSchema.parse(inverted, { domain: "OVERLAY" });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues[0]?.code).toBe("C_OVERLAY_RANGE");
      expect(res.issues[0]?.field).toBe("range.maxM");
    }

    const poisoned: unknown = JSON.parse(
      '{"__proto__":{"polluted":true},"a":"ok"}',
    );
    const recSchema = s.record(s.string());
    const recRes = recSchema.parse(poisoned);
    expect(recRes.ok).toBe(false);
  });

  test("strict オブジェクト・union・nullable・literal が正しく判定される", () => {
    const StrictSchema = s.object(
      {
        kind: s.literal("v1"),
        extra: s.nullable(s.boolean()),
        choice: s.union([s.literal("auto"), s.number({ integer: true })]),
      },
      { strict: true },
    );

    expect(StrictSchema.is({ kind: "v1", extra: null, choice: "auto" })).toBe(
      true,
    );
    expect(StrictSchema.is({ kind: "v1", extra: true, choice: 42 })).toBe(true);

    const extraKeyRes = StrictSchema.parse({
      kind: "v1",
      extra: null,
      choice: "auto",
      unknownProp: 1,
    });
    expect(extraKeyRes.ok).toBe(false);
    if (!extraKeyRes.ok) {
      expect(extraKeyRes.issues[0]?.field).toBe("unknownProp");
    }

    expect(() => s.number({ min: 10, max: 5 })).toThrow(/min/);
  });
});
