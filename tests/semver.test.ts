import { describe, expect, test } from "bun:test";
import { compareSemver } from "../tools/semver.ts";

describe("semver: compareSemver", () => {
  test("major / minor / patch の数値比較（先頭 v あり/なし両対応）", () => {
    expect(compareSemver("v1.0.0", "v1.0.0")).toBe(0);
    expect(compareSemver("1.0.0", "v1.0.0")).toBe(0);
    expect(compareSemver("v1.2.0", "v1.10.0")).toBeLessThan(0);
    expect(compareSemver("v2.0.0", "v1.9.9")).toBeGreaterThan(0);
    expect(compareSemver("v1.0.2", "v1.0.1")).toBeGreaterThan(0);
  });

  test("同一ベースでは安定版 > プレリリース（SemVer 2.0.0 準拠）", () => {
    expect(compareSemver("v1.0.0", "v1.0.0-pre.1")).toBeGreaterThan(0);
    expect(compareSemver("v1.0.0-rc.9", "v1.0.0")).toBeLessThan(0);
  });

  test("プレリリース同士は識別子辞書順 → 番号数値順で比較する", () => {
    expect(compareSemver("v1.0.0-alpha.1", "v1.0.0-beta.1")).toBeLessThan(0);
    expect(compareSemver("v1.0.0-pre.2", "v1.0.0-pre.10")).toBeLessThan(0);
    expect(compareSemver("v1.0.0-pre.4", "v1.0.0-pre.4")).toBe(0);
  });
});
