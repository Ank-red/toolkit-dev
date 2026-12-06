/**
 * SemVer パース・比較・プレリリース識別子検証ユーティリティ
 *
 * `release.ts` / `changelog.ts` / `update.ts` から一方向に参照されるコア層。
 */

/** パース済み SemVer 構造 */
export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  preTag: string | null;
  preNum: number | null;
}

/** プレリリース識別子（`pre` / `alpha` / `beta` / `rc` 等）の許可形式 */
export const PRE_TAG_PATTERN = /^[a-zA-Z][a-zA-Z0-9-]*$/;

/**
 * プレリリース識別子の形式を検証し、不正な場合は例外を送出する
 */
export function assertValidPreTag(preTag: string): string {
  const trimmed = preTag.trim();
  if (!PRE_TAG_PATTERN.test(trimmed)) {
    throw new Error(
      `不正なプレリリース識別子です: ${preTag}（英字始まり、英数字とハイフンのみ使用可能）`,
    );
  }
  return trimmed;
}

/**
 * SemVer 文字列をパースする（`MAJOR.MINOR.PATCH` または `MAJOR.MINOR.PATCH-<tag>.<num>`）
 */
export function parseSemver(version: string): ParsedVersion {
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-([a-zA-Z][a-zA-Z0-9-]*)\.(\d+))?$/.exec(
      version.trim(),
    );
  if (!match) {
    throw new Error(`サポートされていないバージョン形式です: ${version}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    preTag: match[4] ?? null,
    preNum: match[5] !== undefined ? Number(match[5]) : null,
  };
}

/**
 * 2 つの SemVer 文字列（先頭 `v` あり/なし両対応）を SemVer 2.0.0 準拠で比較する
 *
 * - `a < b` なら負数、`a === b` なら `0`、`a > b` なら正数を返す
 * - 同一 `major.minor.patch` では安定版 > プレリリース
 */
export function compareSemver(a: string, b: string): number {
  const va = parseSemver(a.trim().replace(/^v/, ""));
  const vb = parseSemver(b.trim().replace(/^v/, ""));

  if (va.major !== vb.major) return va.major - vb.major;
  if (va.minor !== vb.minor) return va.minor - vb.minor;
  if (va.patch !== vb.patch) return va.patch - vb.patch;

  const aIsStable = va.preTag === null;
  const bIsStable = vb.preTag === null;
  if (aIsStable && bIsStable) return 0;
  if (aIsStable) return 1;
  if (bIsStable) return -1;

  const aTag = va.preTag ?? "";
  const bTag = vb.preTag ?? "";
  if (aTag !== bTag) return aTag < bTag ? -1 : 1;

  return (va.preNum ?? 0) - (vb.preNum ?? 0);
}
