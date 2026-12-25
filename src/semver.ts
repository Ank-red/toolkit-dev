/**
 * SemVer パース・比較・プレリリース識別子検証・安全な Git 参照／パス検証ユーティリティ
 *
 * `release.ts` / `changelog.ts` / `releaseNotes.ts` / `context.ts` / `commitHistory.ts` から一方向に参照されるコア層。
 */

import type { Stats } from "node:fs";
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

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

/** サポートするリリースサブコマンド */
export type BumpCommand = "major" | "minor" | "patch" | "pre" | "release";

/**
 * 現在バージョンとコマンドから次の SemVer バージョンを算出する
 *
 * - `major` / `minor`: 常に該当桁を繰り上げる（プレリリースからの昇格時も繰り上げ）
 * - `patch`: プレリリース版なら安定版（`X.Y.Z`）へ昇格、安定版ならパッチ桁を +1
 * - `pre`: プレリリース中かつ同タグなら番号を +1、別タグ指定なら `<tag>.1` へ切替、安定版なら次パッチの `-<tag>.1`
 * - `release`: バージョンを変更せず現在値を返す
 * - `startPrerelease` 指定時（CLI の `--pre`）: `major` / `minor` / `patch` の繰り上げ先を
 *   `-<tag>.1` 付きのプレリリースとして開始する（例: `0.1.1-pre.3` + `major --pre` → `1.0.0-pre.1`）。
 *   識別子は `preTagOverride` → 現在のプレリリース識別子 → `pre` の順に採用する
 */
function computeStartedPrereleaseVersion(
  current: string,
  v: ParsedVersion,
  command: BumpCommand,
  validatedOverride: string | undefined,
): string {
  if (command === "pre" || command === "release") {
    throw new Error(
      `--pre は major / minor / patch と組み合わせて指定してください（${command} には指定できません）`,
    );
  }
  if (command === "patch" && v.preTag !== null) {
    throw new Error(
      `プレリリース版 ${current} からの patch --pre は現在より前のバージョンになるため指定できません（pre を使用してください）`,
    );
  }
  let base = `${v.major}.${v.minor}.${v.patch + 1}`;
  if (command === "major") {
    base = `${v.major + 1}.0.0`;
  } else if (command === "minor") {
    base = `${v.major}.${v.minor + 1}.0`;
  }
  return `${base}-${validatedOverride ?? v.preTag ?? "pre"}.1`;
}

export function computeNextVersion(
  current: string,
  command: BumpCommand,
  preTagOverride?: string,
  options: { startPrerelease?: boolean } = {},
): string {
  const v = parseSemver(current);
  const validatedOverride =
    preTagOverride !== undefined
      ? assertValidPreTag(preTagOverride)
      : undefined;

  if (options.startPrerelease) {
    return computeStartedPrereleaseVersion(
      current,
      v,
      command,
      validatedOverride,
    );
  }

  switch (command) {
    case "major":
      return `${v.major + 1}.0.0`;
    case "minor":
      return `${v.major}.${v.minor + 1}.0`;
    case "patch":
      return v.preTag
        ? `${v.major}.${v.minor}.${v.patch}`
        : `${v.major}.${v.minor}.${v.patch + 1}`;
    case "pre": {
      if (v.preTag && v.preNum !== null) {
        if (validatedOverride && validatedOverride !== v.preTag) {
          return `${v.major}.${v.minor}.${v.patch}-${validatedOverride}.1`;
        }
        return `${v.major}.${v.minor}.${v.patch}-${v.preTag}.${v.preNum + 1}`;
      }
      const tag = validatedOverride || "pre";
      return `${v.major}.${v.minor}.${v.patch + 1}-${tag}.1`;
    }
    case "release":
      return current;
  }
}

/** Git 参照として危険・不正な文字パターン（空白・制御文字・範囲/グロブ/リビジョン演算子） */
const UNSAFE_GIT_REF_CHARS_RE = /[\s\u0000-\u001f\u007f~^:\\?*[]/;

/**
 * Git 参照名（タグ・ブランチ・コミットハッシュ等）がオプション注入や不正構文を含まないことを検証する
 */
export function assertSafeGitRef(ref: string, label = "Git 参照"): string {
  if (
    ref.length === 0 ||
    ref.startsWith("-") ||
    UNSAFE_GIT_REF_CHARS_RE.test(ref) ||
    ref.includes("..") ||
    ref.includes("@{") ||
    ref.includes("//") ||
    ref.startsWith("/") ||
    ref.endsWith("/") ||
    ref.startsWith(".") ||
    ref.endsWith(".") ||
    ref.includes("/.") ||
    ref.endsWith(".lock") ||
    ref === "@"
  ) {
    throw new Error(`不正な ${label} です: ${JSON.stringify(ref)}`);
  }
  return ref;
}

function tryLstat(targetPath: string): Stats | null {
  try {
    return lstatSync(targetPath);
  } catch {
    return null;
  }
}

function isOutsideRoot(relativePath: string): boolean {
  return (
    relativePath === ".." ||
    relativePath.startsWith(`..${path.sep}`) ||
    relativePath.startsWith("../") ||
    path.isAbsolute(relativePath)
  );
}

function hasGitDirSegment(relativePath: string): boolean {
  if (!relativePath) return false;
  return relativePath
    .replace(/\\/g, "/")
    .split("/")
    .some((seg) => seg.toLowerCase() === ".git");
}

function assertNoSymlinkOrRealpathEscape(
  rootDir: string,
  resolved: string,
  rawRelPath: string,
  label: string,
): void {
  if (tryLstat(rootDir) === null) return;

  const realRoot = realpathSync(rootDir);
  let current = resolved;
  let nearestExisting: string | null = null;

  while (current !== rootDir) {
    const stat = tryLstat(current);
    if (stat !== null) {
      if (stat.isSymbolicLink()) {
        throw new Error(
          `シンボリックリンクを含む ${label} は許可されていません: ${JSON.stringify(rawRelPath)}`,
        );
      }
      if (nearestExisting === null) {
        nearestExisting = current;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  if (nearestExisting !== null) {
    const realExisting = realpathSync(nearestExisting);
    const realRel = path.relative(realRoot, realExisting);
    if (isOutsideRoot(realRel) || hasGitDirSegment(realRel)) {
      throw new Error(
        `リポジトリ外または保護領域 (.git) へ解決される ${label} は許可されていません: ${JSON.stringify(rawRelPath)}`,
      );
    }
  }
}

/**
 * リポジトリルート配下に収まる安全な相対パスであることを検証し、解決済み絶対パスを返す
 *
 * - 空文字・制御文字・先頭 `-`・絶対パス・Windows ドライブ指定を拒否する
 * - `cwd` 配下外への脱出（`..` 等）および `.git` 配下へのアクセスを拒否する
 * - 既存のパス要素にシンボリックリンクが含まれる場合や実体パスがルート外へ脱出する場合も拒否する
 */
export function resolveSafeRepoPath(
  cwd: string,
  relPath: string,
  label = "パス",
): string {
  const trimmed = relPath.trim();
  if (
    trimmed.length === 0 ||
    /[\u0000-\u001f\u007f]/.test(relPath) ||
    trimmed.startsWith("-") ||
    path.isAbsolute(trimmed) ||
    /^[a-zA-Z]:/.test(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\")
  ) {
    throw new Error(
      `不正な ${label} です（リポジトリ内の安全な相対パスを指定してください）: ${JSON.stringify(relPath)}`,
    );
  }

  const rootDir = path.resolve(cwd);
  const resolved = path.resolve(rootDir, trimmed);
  const relative = path.relative(rootDir, resolved);

  if (
    relative.length === 0 ||
    isOutsideRoot(relative) ||
    hasGitDirSegment(relative)
  ) {
    throw new Error(
      `リポジトリ外または保護領域 (.git) への ${label} は許可されていません: ${JSON.stringify(relPath)}`,
    );
  }

  assertNoSymlinkOrRealpathEscape(rootDir, resolved, relPath, label);
  return resolved;
}
