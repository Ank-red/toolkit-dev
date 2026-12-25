#!/usr/bin/env bun
/**
 * リポジトリ規約・構造・品質の機械検証 CLI (`ank-verify` / `ank-dev verify`)
 *
 * ANKRED 共通規約（ドキュメント配置・ライセンス整合・パッケージ公開整合・
 * ファイル衛生・アーキテクチャメトリクス・4 層単方向依存・Web エントリ・
 * 外部フォント CDN 禁止・Svelte アクセシビリティ衛生）を機械検査する。
 *
 * 使い方:
 *   ank-verify [dir] [--dir <path>] [--json] [--skip-architecture] [--help|-h]
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { generateArchitectureMarkdown } from "./architecture.ts";
import { parseCliArgs } from "./cliArgs.ts";
import { loadToolkitDevConfig } from "./config.ts";
import { verifyPackageJsonFiles } from "./packageVerify.ts";

/** 単一の規約違反レコード */
export interface VerifyViolation {
  /** ルール識別子 */
  rule: string;
  /** 対象ファイルの相対パス（`/` 区切り、ルート全体は `"."`） */
  file: string;
  /** 日本語での違反理由・是正ヒント */
  message: string;
}

/** `verifyRepository` の入力オプション */
export interface VerifyRepoOptions {
  /** 検査対象リポジトリのルートディレクトリ（既定: カレント） */
  dir?: string;
  /** `README/ARCHITECTURE.md` の差分および doc 未記載チェックをスキップするか */
  skipArchitecture?: boolean;
  /** 追加でスキップするルール ID 一覧 */
  skipRules?: readonly string[];
  /** 1 ファイル行数上限（未指定時は設定値または 800） */
  maxFileLines?: number;
}

/** `verifyRepository` の実行結果 */
export interface VerifyRepoResult {
  /** 検査対象リポジトリの絶対パス */
  rootDir: string;
  /** 実行したルール ID 一覧 */
  executedRules: string[];
  /** 検出された違反一覧（0 件で合格） */
  violations: VerifyViolation[];
}

const EXCLUDED_WALK_DIRS: ReadonlySet<string> = new Set([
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

const AMBIGUOUS_FILENAMES: ReadonlySet<string> = new Set([
  "utils.ts",
  "helpers.ts",
  "util.ts",
  "helper.ts",
  "utils.rs",
  "helpers.rs",
]);

const LAYER_ORDER: Readonly<Record<string, number>> = {
  views: 0,
  components: 1,
  states: 2,
  core: 3,
};

const EXTERNAL_FONT_CDN_RE =
  /(?:https?:)?\/\/(?:fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|use\.typekit\.net)(?:\/|["'\s)>]|$)/i;

const NATIVE_DIALOG_CALL_RE = /\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/;

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function isIgnoredPath(
  relPath: string,
  ignorePaths: readonly string[],
): boolean {
  const norm = toPosix(relPath).replace(/^\.\//, "");
  return ignorePaths.some((prefix) => {
    const clean = toPosix(prefix).replace(/^\.\//, "").replace(/\/+$/, "");
    return clean.length > 0 && (norm === clean || norm.startsWith(`${clean}/`));
  });
}

function walkFiles(rootDir: string, currentDir: string, out: string[]): void {
  if (!existsSync(currentDir) || !statSync(currentDir).isDirectory()) return;
  const entries = readdirSync(currentDir, { withFileTypes: true }).sort(
    (a, b) => a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (EXCLUDED_WALK_DIRS.has(entry.name)) continue;
    const abs = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(rootDir, abs, out);
    } else if (entry.isFile()) {
      out.push(toPosix(path.relative(rootDir, abs)));
    }
  }
}

function readJsonRecord(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readCargoPackageField(
  cargoPath: string,
  field: string,
): string | null {
  if (!existsSync(cargoPath)) return null;
  const lines = readFileSync(cargoPath, "utf8").split(/\r?\n/);
  let inPackage = false;
  const fieldRe = new RegExp(`^\\s*${field}\\s*=\\s*"([^"]*)"`);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      inPackage = trimmed === "[package]";
      continue;
    }
    if (!inPackage || trimmed.startsWith("#")) continue;
    const match = fieldRe.exec(line);
    if (match?.[1] !== undefined) {
      return match[1].trim();
    }
  }
  return null;
}

function checkRepoDocs(rootDir: string, violations: VerifyViolation[]): void {
  for (const required of ["AGENTS.md", "README.md", "LICENSE"]) {
    if (!existsSync(path.join(rootDir, required))) {
      violations.push({
        rule: "repo-docs",
        file: required,
        message: `必須ファイル ${required} がリポジトリ直下に存在しません`,
      });
    }
  }
  for (const forbidden of ["CLAUDE.md", "GEMINI.md"]) {
    if (existsSync(path.join(rootDir, forbidden))) {
      violations.push({
        rule: "repo-docs",
        file: forbidden,
        message: `重複規約ファイル ${forbidden} は禁止されています（AGENTS.md へ一本化してください）`,
      });
    }
  }
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isFile() && /^context.*\.md$/i.test(entry.name)) {
      violations.push({
        rule: "repo-docs",
        file: entry.name,
        message:
          "リポジトリ直下の野良 context*.md は禁止されています（ankred-handler-one へ一元化してください）",
      });
    }
  }
}

function checkLicenseConsistency(
  rootDir: string,
  pkg: Record<string, unknown> | null,
  violations: VerifyViolation[],
): void {
  const allowedLicenses = new Set(["GPL-3.0-only", "MPL-2.0", "UNLICENSED"]);
  const rootCargoPath = path.join(rootDir, "Cargo.toml");
  const tauriCargoPath = path.join(rootDir, "src-tauri", "Cargo.toml");
  const licensePath = path.join(rootDir, "LICENSE");
  const licenseText = existsSync(licensePath)
    ? readFileSync(licensePath, "utf8")
    : "";

  const pkgLicense =
    pkg && typeof pkg.license === "string" ? pkg.license.trim() : null;
  const rootCargoLicense = readCargoPackageField(rootCargoPath, "license");
  const primaryLicense = pkgLicense ?? rootCargoLicense;

  if (!primaryLicense) {
    violations.push({
      rule: "license-consistency",
      file: pkg ? "package.json" : "Cargo.toml",
      message: "ライセンス（license）が明示されていません",
    });
    return;
  }

  if (!allowedLicenses.has(primaryLicense)) {
    violations.push({
      rule: "license-consistency",
      file: pkgLicense !== null ? "package.json" : "Cargo.toml",
      message: `ライセンス "${primaryLicense}" は共通規約の 3 原則（GPL-3.0-only / MPL-2.0 / UNLICENSED）外です`,
    });
  } else if (licenseText) {
    if (primaryLicense === "UNLICENSED") {
      if (pkg && pkg.private !== true) {
        violations.push({
          rule: "license-consistency",
          file: "package.json",
          message:
            'license が "UNLICENSED" の場合、"private": true を設定する必要があります',
        });
      }
      if (!/all rights reserved/i.test(licenseText)) {
        violations.push({
          rule: "license-consistency",
          file: "LICENSE",
          message:
            'UNLICENSED リポジトリの LICENSE には "All Rights Reserved" の表記が必要です',
        });
      }
    } else if (
      primaryLicense === "MPL-2.0" &&
      !/mozilla public license/i.test(licenseText)
    ) {
      violations.push({
        rule: "license-consistency",
        file: "LICENSE",
        message:
          'license が "MPL-2.0" ですが LICENSE に Mozilla Public License 本文が見当たりません',
      });
    } else if (
      primaryLicense === "GPL-3.0-only" &&
      !/gnu general public license/i.test(licenseText)
    ) {
      violations.push({
        rule: "license-consistency",
        file: "LICENSE",
        message:
          'license が "GPL-3.0-only" ですが LICENSE に GNU GENERAL PUBLIC LICENSE 本文が見当たりません',
      });
    }
  }

  if (pkg && existsSync(tauriCargoPath)) {
    const pkgVersion =
      typeof pkg.version === "string" ? pkg.version.trim() : null;
    const tauriVersion = readCargoPackageField(tauriCargoPath, "version");
    if (pkgVersion && tauriVersion && pkgVersion !== tauriVersion) {
      violations.push({
        rule: "license-consistency",
        file: "src-tauri/Cargo.toml",
        message: `バージョン不一致: package.json (${pkgVersion}) と src-tauri/Cargo.toml (${tauriVersion}) が一致していません`,
      });
    }
    const tauriLicense = readCargoPackageField(tauriCargoPath, "license");
    if (pkgLicense && tauriLicense && pkgLicense !== tauriLicense) {
      violations.push({
        rule: "license-consistency",
        file: "src-tauri/Cargo.toml",
        message: `ライセンス不一致: package.json (${pkgLicense}) と src-tauri/Cargo.toml (${tauriLicense}) が一致していません`,
      });
    }
  }
}

function checkPackageFiles(
  rootDir: string,
  pkg: Record<string, unknown> | null,
  violations: VerifyViolation[],
): void {
  if (!pkg) return;
  const hasTargetField =
    pkg.exports !== undefined ||
    pkg.files !== undefined ||
    pkg.bin !== undefined;
  if (!hasTargetField) return;
  try {
    verifyPackageJsonFiles({ rootDir });
  } catch (err) {
    violations.push({
      rule: "package-files",
      file: "package.json",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function checkFileHygiene(
  rootDir: string,
  ignorePaths: readonly string[],
  violations: VerifyViolation[],
): void {
  const srcFiles: string[] = [];
  walkFiles(rootDir, path.join(rootDir, "src"), srcFiles);
  const tauriSrcFiles: string[] = [];
  walkFiles(rootDir, path.join(rootDir, "src-tauri", "src"), tauriSrcFiles);

  for (const rel of [...srcFiles, ...tauriSrcFiles]) {
    if (isIgnoredPath(rel, ignorePaths)) continue;
    const base = path.posix.basename(rel).toLowerCase();
    if (AMBIGUOUS_FILENAMES.has(base)) {
      violations.push({
        rule: "file-hygiene",
        file: rel,
        message: `曖昧なファイル名 "${base}" は禁止されています（役割を表す具体的な名前へ変更してください）`,
      });
    }
    if (
      rel.startsWith("src/") &&
      /\.test\.[cm]?[jt]sx?$|\.spec\.[cm]?[jt]sx?$/.test(base)
    ) {
      violations.push({
        rule: "file-hygiene",
        file: rel,
        message:
          "テストファイルは src/ 内に置かずルート tests/ 配下へ一括集約してください",
      });
    }
  }
}

function checkArchitectureMetrics(
  rootDir: string,
  maxFileLines: number,
  skipArchitectureDocCheck: boolean,
  violations: VerifyViolation[],
): void {
  const archPath = path.join(rootDir, "README", "ARCHITECTURE.md");
  const hasArchDoc = existsSync(archPath);
  const result = generateArchitectureMarkdown({
    dir: rootDir,
    check: true,
    maxFileLines,
  });

  for (const item of result.metrics.oversizedFiles) {
    violations.push({
      rule: "architecture-metrics",
      file: item.relPath,
      message: `ファイル行数が上限 (${maxFileLines} 行) を超えています: ${item.lines} 行`,
    });
  }

  if (hasArchDoc && !skipArchitectureDocCheck) {
    for (const item of result.metrics.undocumentedExports) {
      violations.push({
        rule: "architecture-metrics",
        file: item.file,
        message: `公開要素 \`${item.kind} ${item.name}\` に日本語 JSDoc / Rustdoc がありません`,
      });
    }
    if (result.hasDiff) {
      violations.push({
        rule: "architecture-metrics",
        file: "README/ARCHITECTURE.md",
        message:
          "README/ARCHITECTURE.md が最新ソースと一致しません（ank-architecture で再生成してください）",
      });
    }
  }
}

function getLayerOfRelPath(relPath: string): string | null {
  const parts = relPath.split("/");
  if (parts[0] !== "src" || parts.length < 3) return null;
  const layer = parts[1];
  if (!layer || !Object.prototype.hasOwnProperty.call(LAYER_ORDER, layer)) {
    return null;
  }
  return layer;
}

function checkLayerDirection(
  rootDir: string,
  ignorePaths: readonly string[],
  violations: VerifyViolation[],
): void {
  const srcFiles: string[] = [];
  walkFiles(rootDir, path.join(rootDir, "src"), srcFiles);
  const importRe =
    /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;

  for (const rel of srcFiles) {
    if (isIgnoredPath(rel, ignorePaths)) continue;
    const layer = getLayerOfRelPath(rel);
    if (!layer) continue;

    if (
      layer === "states" &&
      rel.endsWith(".ts") &&
      !rel.endsWith(".d.ts") &&
      !rel.endsWith(".svelte.ts")
    ) {
      violations.push({
        rule: "layer-direction",
        file: rel,
        message:
          "src/states/ 配下の TS ファイルは Svelte 5 Runes モジュール（*.svelte.ts）に限定してください（純粋 TS は src/core/ へ移動）",
      });
    }

    if (!/\.(?:ts|tsx|js|mjs|svelte)$/.test(rel)) continue;
    const fromRank = LAYER_ORDER[layer] ?? 0;
    const content = readFileSync(path.join(rootDir, rel), "utf8");
    const fromDir = path.posix.dirname(rel);

    for (const match of content.matchAll(importRe)) {
      const spec = match[1];
      if (!spec) continue;
      const targetRel = path.posix.normalize(path.posix.join(fromDir, spec));
      const targetLayer = getLayerOfRelPath(targetRel);
      if (!targetLayer) continue;
      const targetRank = LAYER_ORDER[targetLayer] ?? 0;
      if (targetRank < fromRank) {
        violations.push({
          rule: "layer-direction",
          file: rel,
          message: `層方向違反: src/${layer}/ から上位層 src/${targetLayer}/ (${spec}) を値 import しています（型のみの場合は import type を使用してください）`,
        });
      }
    }
  }
}

function checkWebEntry(rootDir: string, violations: VerifyViolation[]): void {
  const indexPath = path.join(rootDir, "index.html");
  const mainPath = path.join(rootDir, "src", "main.ts");
  if (!existsSync(indexPath) || !existsSync(mainPath)) return;

  const indexHtml = readFileSync(indexPath, "utf8");
  const mainTs = readFileSync(mainPath, "utf8");

  if (/\bid\s*=\s*["']app["']/i.test(indexHtml)) {
    violations.push({
      rule: "web-entry",
      file: "index.html",
      message:
        'index.html に id="app" ラッパー要素が残っています（document.body 直下へマウントしてください）',
    });
  }
  if (!mainTs.includes("document.body")) {
    violations.push({
      rule: "web-entry",
      file: "src/main.ts",
      message:
        "src/main.ts が document.body へ直接マウントしていません（target: document.body を使用してください）",
    });
  }
}

function checkNoExternalFontCdn(
  rootDir: string,
  pkg: Record<string, unknown> | null,
  ignorePaths: readonly string[],
  violations: VerifyViolation[],
): void {
  const targets: string[] = [];
  if (existsSync(path.join(rootDir, "index.html"))) {
    targets.push("index.html");
  }
  const srcFiles: string[] = [];
  walkFiles(rootDir, path.join(rootDir, "src"), srcFiles);
  for (const rel of srcFiles) {
    if (rel === "src/main.ts" || /\.(?:html|css|svelte|astro)$/i.test(rel)) {
      targets.push(rel);
    }
  }

  for (const rel of targets) {
    if (isIgnoredPath(rel, ignorePaths)) continue;
    const content = readFileSync(path.join(rootDir, rel), "utf8");
    const match = EXTERNAL_FONT_CDN_RE.exec(content);
    if (match) {
      violations.push({
        rule: "no-external-font-cdn",
        file: rel,
        message: `禁止された外部フォント / CSS CDN 参照が含まれています: ${match[0]}`,
      });
    }
  }

  const pkgName = typeof pkg?.name === "string" ? pkg.name : "";
  const deps =
    pkg?.dependencies && typeof pkg.dependencies === "object"
      ? (pkg.dependencies as Record<string, unknown>)
      : null;
  const viteConfigPath = path.join(rootDir, "vite.config.ts");
  if (
    pkgName !== "@ankred/toolkit-ui" &&
    deps &&
    "beercss" in deps &&
    existsSync(viteConfigPath)
  ) {
    const viteConfig = readFileSync(viteConfigPath, "utf8");
    if (!viteConfig.includes("beerCssFontSanitizerPlugin")) {
      violations.push({
        rule: "no-external-font-cdn",
        file: "vite.config.ts",
        message:
          "beercss 依存アプリでは vite.config.ts に @ankred/toolkit-ui/vite の beerCssFontSanitizerPlugin を組み込んでください",
      });
    }
  }
}

function stripScriptComments(scriptCode: string): string {
  return scriptCode
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\r\n]*/g, "");
}

function stripSvelteTemplateNonMarkup(source: string): string {
  return source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

function checkSvelteA11yHygiene(
  rootDir: string,
  ignorePaths: readonly string[],
  violations: VerifyViolation[],
): void {
  const srcFiles: string[] = [];
  walkFiles(rootDir, path.join(rootDir, "src"), srcFiles);
  const svelteFiles = srcFiles.filter(
    (rel) => rel.endsWith(".svelte") && !isIgnoredPath(rel, ignorePaths),
  );

  for (const rel of svelteFiles) {
    const source = readFileSync(path.join(rootDir, rel), "utf8");

    // 1. 見出し階層飛び越し検査（単一ファイル内）
    const markup = stripSvelteTemplateNonMarkup(source);
    const levels: number[] = [];
    for (const m of markup.matchAll(/<h([1-6])\b/gi)) {
      levels.push(Number(m[1]));
    }
    for (let i = 1; i < levels.length; i += 1) {
      const prev = levels[i - 1] ?? 1;
      const curr = levels[i] ?? 1;
      if (curr - prev > 1) {
        violations.push({
          rule: "svelte-a11y-hygiene",
          file: rel,
          message: `見出し階層が飛び越しています: h${prev} → h${curr}`,
        });
        break;
      }
    }

    // 2. ネイティブ alert / confirm / prompt 禁止（<script> 内のコメント除去後）
    for (const scriptMatch of source.matchAll(
      /<script\b[^>]*>([\s\S]*?)<\/script>/gi,
    )) {
      const body = stripScriptComments(scriptMatch[1] ?? "");
      const dialogMatch = NATIVE_DIALOG_CALL_RE.exec(body);
      if (dialogMatch) {
        violations.push({
          rule: "svelte-a11y-hygiene",
          file: rel,
          message: `ネイティブダイアログ呼び出し (${dialogMatch[0].trim()}) は禁止されています（<dialog> またはインライン確認 UI を使用してください）`,
        });
        break;
      }
    }
  }

  // アプリ（src/views/ を持つ）では :focus-visible と prefers-reduced-motion を必須確認
  const viewsDir = path.join(rootDir, "src", "views");
  const appCssPath = path.join(rootDir, "src", "app.css");
  if (existsSync(viewsDir) && existsSync(appCssPath)) {
    const cssFiles = srcFiles.filter(
      (rel) => rel.endsWith(".css") && !isIgnoredPath(rel, ignorePaths),
    );
    const combinedCss = cssFiles
      .map((rel) => readFileSync(path.join(rootDir, rel), "utf8"))
      .join("\n");
    if (!combinedCss.includes(":focus-visible")) {
      violations.push({
        rule: "svelte-a11y-hygiene",
        file: "src/app.css",
        message: "CSS 内に :focus-visible フォーカスリング定義が見つかりません",
      });
    }
    if (!combinedCss.includes("prefers-reduced-motion")) {
      violations.push({
        rule: "svelte-a11y-hygiene",
        file: "src/app.css",
        message:
          "CSS 内に @media (prefers-reduced-motion: reduce) 配慮が見つかりません",
      });
    }
  }
}

/**
 * 指定リポジトリに対して ANKRED 共通規約の機械検証を実行する
 */
export function verifyRepository(
  options: VerifyRepoOptions = {},
): VerifyRepoResult {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const config = loadToolkitDevConfig(rootDir).verify;
  const skipSet = new Set([
    ...(config?.skipRules ?? []),
    ...(options.skipRules ?? []),
  ]);
  const ignorePaths = config?.ignorePaths ?? [];
  const maxFileLines = options.maxFileLines ?? config?.maxFileLines ?? 800;
  const pkg = readJsonRecord(path.join(rootDir, "package.json"));

  const executedRules: string[] = [];
  const violations: VerifyViolation[] = [];

  const runRule = (ruleId: string, fn: () => void): void => {
    if (skipSet.has(ruleId)) return;
    executedRules.push(ruleId);
    fn();
  };

  runRule("repo-docs", () => checkRepoDocs(rootDir, violations));
  runRule("license-consistency", () =>
    checkLicenseConsistency(rootDir, pkg, violations),
  );
  runRule("package-files", () => checkPackageFiles(rootDir, pkg, violations));
  runRule("file-hygiene", () =>
    checkFileHygiene(rootDir, ignorePaths, violations),
  );
  runRule("architecture-metrics", () =>
    checkArchitectureMetrics(
      rootDir,
      maxFileLines,
      Boolean(options.skipArchitecture),
      violations,
    ),
  );
  runRule("layer-direction", () =>
    checkLayerDirection(rootDir, ignorePaths, violations),
  );
  runRule("web-entry", () => checkWebEntry(rootDir, violations));
  runRule("no-external-font-cdn", () =>
    checkNoExternalFontCdn(rootDir, pkg, ignorePaths, violations),
  );
  runRule("svelte-a11y-hygiene", () =>
    checkSvelteA11yHygiene(rootDir, ignorePaths, violations),
  );

  return {
    rootDir,
    executedRules,
    violations,
  };
}

/**
 * `ank-verify` / `ank-dev verify` CLI エントリポイント
 */
export function runVerifyCli(argv: string[]): void {
  const parsed = parseCliArgs(argv, {
    booleanFlags: ["--json", "--skip-architecture", "--help", "-h"],
    valueFlags: ["--dir"],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方:",
        "  ank-verify [dir] [--dir <path>] [--json] [--skip-architecture]",
        "",
        "オプション:",
        "  --dir <path>         検証対象リポジトリ（位置引数または既定: .）",
        "  --json               検証結果を JSON 形式で標準出力へ返す",
        "  --skip-architecture  README/ARCHITECTURE.md の差分・doc 未記載チェックをスキップ",
      ].join("\n"),
    );
    return;
  }

  if (parsed.positionals.length > 1) {
    throw new Error(
      `予期しない位置引数です: ${parsed.positionals.slice(1).join(" ")}`,
    );
  }

  const dir = parsed.values.get("--dir") ?? parsed.positionals[0] ?? ".";
  const asJson = parsed.flags.has("--json");
  const skipArchitecture = parsed.flags.has("--skip-architecture");

  const result = verifyRepository({ dir, skipArchitecture });

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.violations.length === 0) {
    console.log(
      `[ank-verify] 合格: ${result.rootDir} (${result.executedRules.length} ルール違反なし)`,
    );
    return;
  } else {
    console.error(
      `[ank-verify] 違反が ${result.violations.length} 件見つかりました (${result.rootDir}):`,
    );
    for (const v of result.violations) {
      console.error(`  - [${v.rule}] ${v.file}: ${v.message}`);
    }
  }

  if (result.violations.length > 0) {
    throw new Error(
      `規約機械検証に失敗しました（違反 ${result.violations.length} 件）`,
    );
  }
}

if (import.meta.main) {
  try {
    runVerifyCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[ank-verify][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
