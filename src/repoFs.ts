/**
 * リポジトリ走査・生成物除外判定・POSIX パス正規化・設定ファイル安全読取の共通基盤
 *
 * `architecture.ts` / `check.ts` / `files.ts` / `verify.ts` /
 * `verifyManifests.ts` / `cssSort.ts` で重複していたディレクトリ走査とマニフェスト読取を一元化する。
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { stripJsonCommentsAndTrailingCommas } from "./configSort.ts";
import { isSafePlainRecord } from "./security.ts";

/** リポジトリ走査から既定で除外する生成物・キャッシュディレクトリ名集合 */
export const EXCLUDED_ARCHITECTURE_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  "target",
  "dist",
  "dist-astro",
  "dist-playground",
  "dist-site",
  "dist-worker",
  "resources",
  "build",
  ".svelte-kit",
  ".svelte-check",
  ".astro",
  ".wrangler",
  ".git",
  ".worktrees",
  "context",
]);

/** リポジトリ走査から除外すべき生成物・キャッシュディレクトリ名かどうかを判定する */
export function isExcludedScanDir(dirName: string): boolean {
  return (
    EXCLUDED_ARCHITECTURE_DIRS.has(dirName) ||
    dirName.startsWith("dist-") ||
    dirName === ".cargo-target"
  );
}

/** パス区切り文字を POSIX `/` 形式へ統一する */
export function toPosixPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

/** 指定パスが除外プレフィックス一覧のいずれかに一致（または配下に該当）するか判定する */
export function isIgnoredRelativePath(
  relPath: string,
  ignorePaths: readonly string[],
): boolean {
  if (ignorePaths.length === 0) return false;
  const norm = toPosixPath(relPath).replace(/^\.\//, "");
  return ignorePaths.some((prefix) => {
    const clean = toPosixPath(prefix).replace(/^\.\//, "").replace(/\/+$/, "");
    return clean.length > 0 && (norm === clean || norm.startsWith(`${clean}/`));
  });
}

/**
 * `rootDir` 内の `targetDir`（省略時は `rootDir`）を再帰走査し、 シンボリックリンクと生成物ディレクトリを除外した
 * `rootDir` 基準の POSIX 相対ファイルパス一覧を昇順で返す
 */
export function walkRepositoryFiles(
  rootDir: string,
  targetDir: string = rootDir,
  extraExcludedDirs?: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  const walk = (currentDir: string): void => {
    if (!existsSync(currentDir) || !statSync(currentDir).isDirectory()) return;
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (
        entry.isSymbolicLink() ||
        isExcludedScanDir(entry.name) ||
        extraExcludedDirs?.has(entry.name)
      ) {
        continue;
      }
      const abs = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        out.push(toPosixPath(path.relative(rootDir, abs)));
      }
    }
  };
  walk(targetDir);
  return out;
}

/** JSON ファイルを安全なプレーンレコードとして読み取る（不在・構文エラー時は `null`） */
export function readJsonRecord(
  filePath: string,
): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return isSafePlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** JSONC ファイル（コメント・末尾カンマ許容）を安全なプレーンレコードとして読み取る */
export function readJsoncRecord(
  filePath: string,
): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const cleaned = stripJsonCommentsAndTrailingCommas(
      readFileSync(filePath, "utf8"),
    );
    const parsed: unknown = JSON.parse(cleaned);
    return isSafePlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** TOML ファイルをプレーンレコードとして読み取る（不在・構文エラー時は `null`） */
export function readTomlRecord(
  filePath: string,
): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed: unknown = Bun.TOML.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** `package.json` レコードの依存セクションに指定パッケージが含まれるか判定する */
export function hasPackageDependency(
  pkg: Record<string, unknown> | null,
  depName: string,
  sections: readonly string[] = [
    "dependencies",
    "devDependencies",
    "peerDependencies",
  ],
): boolean {
  if (!pkg) return false;
  for (const field of sections) {
    const bag = pkg[field];
    if (
      bag &&
      typeof bag === "object" &&
      !Array.isArray(bag) &&
      depName in bag
    ) {
      return true;
    }
  }
  return false;
}
