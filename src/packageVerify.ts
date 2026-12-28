/**
 * パッケージ公開物・`dist/` 同期・`package.json` 整合検証ヘルパー
 * (`@ankred/toolkit-dev/packageVerify`)
 *
 * 外部ランタイム依存を持たず、`node:fs` と `node:path` のみで以下を検証する。
 *
 * - `dist/` 成果物と最新ビルド結果の完全一致
 * - ランタイム成果物への `.ts` import・`import type`・`<script lang="ts">`・`Bun.` 残留の遮断
 * - `package.json` の `main` / `module` / `types` / `bin` / `exports` / `files`
 *   のリンク切れ・収録漏れ検証
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** `verifyDistExportsSync` の入力オプション */
export interface VerifyDistExportsSyncOptions {
  /** パッケージのルートディレクトリ */
  rootDir: string;
  /** `dist` 配下の POSIX 相対パスをキー、期待されるファイル内容を値とするマップ */
  expectedFiles: Record<string, string>;
  /** 検証対象の `dist` ディレクトリ（相対または絶対パス、既定: `"dist"`） */
  distDir?: string;
  /** `expectedFiles` に含まれない追加ファイルを `dist/` 内に許容するか（既定: `false`） */
  allowExtraDistFiles?: boolean;
  /** ランタイム成果物内の `Bun.` グローバル参照を禁止するか（既定: `false`） */
  forbidBunGlobal?: boolean;
}

/** `verifyDistExportsSync` の検証結果 */
export interface VerifyDistExportsSyncResult {
  /** 検証を通過した全ファイル一覧（POSIX 相対パス昇順） */
  files: string[];
  /** ランタイム衛生検証を通過した `.js` / `.mjs` / `.cjs` / `.svelte` ファイル一覧 */
  runtimeFiles: string[];
}

/** `verifyPackageJsonFiles` の入力オプション */
export interface VerifyPackageJsonFilesOptions {
  /** パッケージのルートディレクトリ */
  rootDir: string;
  /** `bin` のパスが先頭 `./` や `/` なしの正規化形式であることを必須とするか（既定: `true`） */
  requireNormalizedBinPaths?: boolean;
  /** `package.json#files` が配列定義されている場合、全公開ターゲットの収録を必須とするか（既定: `true`） */
  requireFilesCoverage?: boolean;
}

/** `verifyPackageJsonFiles` の検証結果 */
export interface VerifyPackageJsonFilesResult {
  /** 実在を確認した公開ターゲット一覧（POSIX 相対パス昇順） */
  checkedTargets: string[];
  /** 実在を確認した `files` エントリ一覧（正規化済み POSIX 相対パス昇順） */
  checkedFilesEntries: string[];
}

const RUNTIME_EXT_RE = /\.(?:js|mjs|cjs|svelte)$/i;
const TS_SPECIFIER_RE =
  /(?:\bfrom\s+|\bimport\s+|\bimport\s*\(\s*)["'][^"']+(?<!\.d)\.ts["']/;
const LINE_TYPE_IMPORT_EXPORT_RE = /^\s*(?:import|export)\s+type\b/m;
const INLINE_TYPE_SPECIFIER_RE =
  /\b(?:import|export)\s*\{[^}]*\btype\s+[A-Za-z_$]/;
const SVELTE_LANG_TS_RE = /<script\b[^>]*\blang\s*=\s*["']ts["']/i;
const BUN_GLOBAL_RE = /\bBun\./;

const ALWAYS_INCLUDED_PACKAGE_FILES = new Set([
  "package.json",
  "README.md",
  "LICENSE",
]);

function toPosixRelative(rootDir: string, targetPath: string): string {
  return path.relative(rootDir, targetPath).split(path.sep).join("/");
}

function normalizePosixPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function assertInsideRoot(
  rootDir: string,
  candidatePath: string,
  label: string,
): string {
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(absRoot, candidatePath);
  const rel = path.relative(absRoot, absTarget);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(
      `${label} がパッケージルート外を参照しています: ${candidatePath}`,
    );
  }
  return absTarget;
}

/** 指定ディレクトリ配下の全ファイルを POSIX `/` 相対パスの昇順配列で列挙する */
export function listFilesRecursive(dir: string, root: string = dir): string[] {
  const absDir = path.resolve(dir);
  const absRoot = path.resolve(root);
  const files: string[] = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const abs = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(abs, absRoot));
    } else {
      files.push(toPosixRelative(absRoot, abs));
    }
  }
  return files.sort();
}

function assertExpectedDistFileSet(
  expectedKeys: readonly string[],
  actualFiles: readonly string[],
): void {
  const expectedSet = new Set(expectedKeys);
  const actualSet = new Set(actualFiles);
  const missing = expectedKeys.filter((f) => !actualSet.has(f));
  const extra = actualFiles.filter((f) => !expectedSet.has(f));
  if (missing.length === 0 && extra.length === 0) return;

  const details: string[] = [];
  if (missing.length > 0) details.push(`不足: ${missing.join(", ")}`);
  if (extra.length > 0) details.push(`余剰: ${extra.join(", ")}`);
  throw new Error(
    `dist 成果物のファイル構成が期待値と一致しません (${details.join(" / ")})`,
  );
}

function assertCleanRuntimeDistFile(
  rel: string,
  actualContent: string,
  forbidBunGlobal: boolean,
): void {
  if (TS_SPECIFIER_RE.test(actualContent)) {
    throw new Error(
      `ランタイム成果物に .ts モジュール参照が残っています: ${rel}`,
    );
  }
  if (
    LINE_TYPE_IMPORT_EXPORT_RE.test(actualContent) ||
    INLINE_TYPE_SPECIFIER_RE.test(actualContent)
  ) {
    throw new Error(
      `ランタイム成果物に TypeScript の型専用 import/export が残っています: ${rel}`,
    );
  }
  if (rel.endsWith(".svelte") && SVELTE_LANG_TS_RE.test(actualContent)) {
    throw new Error(
      `Svelte 成果物に <script lang="ts"> が残っています: ${rel}`,
    );
  }
  if (forbidBunGlobal && BUN_GLOBAL_RE.test(actualContent)) {
    throw new Error(
      `Node 互換ランタイム成果物に Bun. グローバル参照が残っています: ${rel}`,
    );
  }
}

/** `dist/` 配下の公開成果物が最新ビルド結果と一致し、型構文や `.ts` 参照が残留していないことを検証する */
export function verifyDistExportsSync(
  options: VerifyDistExportsSyncOptions,
): VerifyDistExportsSyncResult {
  const rootDir = path.resolve(options.rootDir);
  const distPath = path.resolve(rootDir, options.distDir ?? "dist");
  const allowExtraDistFiles = options.allowExtraDistFiles ?? false;
  const forbidBunGlobal = options.forbidBunGlobal ?? false;

  if (!existsSync(distPath) || !statSync(distPath).isDirectory()) {
    throw new Error(
      `公開成果物ディレクトリが存在しません: ${toPosixRelative(rootDir, distPath) || "."}`,
    );
  }

  const normalizedExpected = new Map<string, string>();
  for (const [rawKey, content] of Object.entries(options.expectedFiles)) {
    const key = normalizePosixPath(rawKey);
    normalizedExpected.set(key, content.replace(/\r\n/g, "\n"));
  }
  const expectedKeys = [...normalizedExpected.keys()].sort();
  const actualFiles = listFilesRecursive(distPath);

  if (!allowExtraDistFiles) {
    assertExpectedDistFileSet(expectedKeys, actualFiles);
  }

  const runtimeFiles: string[] = [];
  for (const rel of expectedKeys) {
    const absFile = assertInsideRoot(distPath, rel, `expectedFiles[${rel}]`);
    if (!existsSync(absFile) || !statSync(absFile).isFile()) {
      throw new Error(`dist 成果物ファイルが存在しません: ${rel}`);
    }

    const actualContent = readFileSync(absFile, "utf8").replace(/\r\n/g, "\n");
    const expectedContent = normalizedExpected.get(rel) ?? "";
    if (actualContent !== expectedContent) {
      throw new Error(
        `dist 成果物の内容が最新ビルド結果と一致しません: ${rel}（bun run build:exports を再実行してください）`,
      );
    }

    if (RUNTIME_EXT_RE.test(rel)) {
      runtimeFiles.push(rel);
      assertCleanRuntimeDistFile(rel, actualContent, forbidBunGlobal);
    }
  }

  return {
    files: expectedKeys,
    runtimeFiles,
  };
}

interface CollectedTarget {
  label: string;
  rawPath: string;
}

function collectExportTargets(
  value: unknown,
  label: string,
  out: CollectedTarget[],
): void {
  if (value === null || value === undefined) return;
  if (typeof value === "string") {
    out.push({ label, rawPath: value });
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      collectExportTargets(value[i], `${label}[${i}]`, out);
    }
    return;
  }
  if (typeof value === "object") {
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>,
    )) {
      collectExportTargets(nested, `${label}.${key}`, out);
    }
  }
}

function isCoveredByFilesEntries(
  relTarget: string,
  normalizedEntries: readonly string[],
): boolean {
  if (ALWAYS_INCLUDED_PACKAGE_FILES.has(relTarget)) {
    return true;
  }
  for (const entry of normalizedEntries) {
    if (relTarget === entry || relTarget.startsWith(`${entry}/`)) {
      return true;
    }
  }
  return false;
}

function collectVerifiedFilesFieldEntries(
  rootDir: string,
  pkgFiles: readonly unknown[],
): string[] {
  const checkedFilesEntries: string[] = [];
  for (const rawEntry of pkgFiles) {
    if (typeof rawEntry !== "string" || rawEntry.trim().length === 0) {
      throw new Error(
        "package.json#files に空または非文字列エントリがあります",
      );
    }
    const trimmed = rawEntry.trim();
    if (trimmed.startsWith("!") || trimmed.includes("*")) {
      continue;
    }
    if (path.isAbsolute(trimmed)) {
      throw new Error(
        `package.json#files に絶対パスは指定できません: ${trimmed}`,
      );
    }
    const absEntry = assertInsideRoot(
      rootDir,
      trimmed,
      `package.json#files(${trimmed})`,
    );
    if (!existsSync(absEntry)) {
      throw new Error(
        `package.json#files のエントリが存在しません: ${trimmed}`,
      );
    }
    checkedFilesEntries.push(
      normalizePosixPath(toPosixRelative(rootDir, absEntry)),
    );
  }
  return checkedFilesEntries;
}

function collectPackageBinTargets(
  rawBin: unknown,
  requireNormalizedBinPaths: boolean,
): CollectedTarget[] {
  const binEntries: [string, string][] = [];
  if (typeof rawBin === "string" && rawBin.trim().length > 0) {
    binEntries.push(["package.json#bin", rawBin.trim()]);
  } else if (rawBin && typeof rawBin === "object" && !Array.isArray(rawBin)) {
    for (const [cmd, rel] of Object.entries(
      rawBin as Record<string, unknown>,
    )) {
      if (typeof rel !== "string" || rel.trim().length === 0) {
        throw new Error(
          `package.json#bin.${cmd} が有効なパス文字列ではありません`,
        );
      }
      binEntries.push([`package.json#bin.${cmd}`, rel.trim()]);
    }
  }

  return binEntries.map(([label, binPath]) => {
    if (
      requireNormalizedBinPaths &&
      (binPath.startsWith("./") ||
        binPath.startsWith("/") ||
        binPath.startsWith("\\") ||
        binPath.includes(".."))
    ) {
      throw new Error(
        `${label} は先頭 "./" なしの正規化済み相対パスで記述してください: ${binPath}`,
      );
    }
    return { label, rawPath: binPath };
  });
}

/**
 * `package.json` の `main` / `module` / `types` / `bin` / `exports` / `files`
 * のリンク切れと公開収録漏れを検証する
 */
export function verifyPackageJsonFiles(
  options: VerifyPackageJsonFilesOptions,
): VerifyPackageJsonFilesResult {
  const rootDir = path.resolve(options.rootDir);
  const requireNormalizedBinPaths = options.requireNormalizedBinPaths ?? true;
  const requireFilesCoverage = options.requireFilesCoverage ?? true;

  const pkgPath = path.join(rootDir, "package.json");
  if (!existsSync(pkgPath)) {
    throw new Error(`package.json が見つかりません: ${pkgPath}`);
  }

  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<
    string,
    unknown
  >;

  const filesField = pkg["files"];
  const hasFilesField = Array.isArray(filesField);
  const checkedFilesEntries = hasFilesField
    ? collectVerifiedFilesFieldEntries(rootDir, filesField as unknown[])
    : [];

  const targets: CollectedTarget[] = [];
  for (const field of ["main", "module", "types", "typings"] as const) {
    const val = pkg[field];
    if (typeof val === "string" && val.trim().length > 0) {
      targets.push({ label: `package.json#${field}`, rawPath: val.trim() });
    }
  }
  targets.push(
    ...collectPackageBinTargets(pkg["bin"], requireNormalizedBinPaths),
  );

  const exportsField = pkg["exports"];
  if (exportsField !== undefined) {
    collectExportTargets(exportsField, "package.json#exports", targets);
  }

  const checkedTargetSet = new Set<string>();
  for (const target of targets) {
    if (target.rawPath.includes("*")) continue;
    if (path.isAbsolute(target.rawPath)) {
      throw new Error(
        `${target.label} に絶対パスは指定できません: ${target.rawPath}`,
      );
    }
    const absTarget = assertInsideRoot(rootDir, target.rawPath, target.label);
    if (!existsSync(absTarget) || !statSync(absTarget).isFile()) {
      throw new Error(
        `${target.label} の参照先ファイルが存在しません: ${target.rawPath}`,
      );
    }
    const relPosix = toPosixRelative(rootDir, absTarget);
    if (
      hasFilesField &&
      requireFilesCoverage &&
      !isCoveredByFilesEntries(relPosix, checkedFilesEntries)
    ) {
      throw new Error(
        `${target.label} (${relPosix}) が package.json#files の公開対象に含まれていません`,
      );
    }
    checkedTargetSet.add(relPosix);
  }

  return {
    checkedTargets: [...checkedTargetSet].sort(),
    checkedFilesEntries: [...new Set(checkedFilesEntries)].sort(),
  };
}
