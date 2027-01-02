#!/usr/bin/env bun
/**
 * リポジトリ規約・構造・品質の機械検証 CLI (`ank-verify` / `ank-dev verify`)
 *
 * ANKRED 共通規約（ドキュメント配置・ライセンス整合・パッケージ公開整合・ ファイル衛生・アーキテクチャメトリクス・4 層単方向依存・Web
 * エントリ・ 外部フォント CDN 禁止・Svelte アクセシビリティ衛生）を機械検査する。
 *
 * 使い方: ank-verify [dir] [--dir <path>] [--json] [--skip-architecture]
 * [--help|-h]
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { generateArchitectureMarkdown } from "./architecture.ts";
import { parseCliArgs } from "./cliArgs.ts";
import { loadToolkitDevConfig } from "./config.ts";
import { resolvePublicEntrySourceFiles } from "./lintConfig.ts";
import { verifyPackageJsonFiles } from "./packageVerify.ts";
import {
  hasPackageDependency,
  isIgnoredRelativePath,
  readJsonRecord,
  toPosixPath,
  walkRepositoryFiles,
} from "./repoFs.ts";
import {
  checkCargoHygiene,
  checkGitHygiene,
  checkSecretHygiene,
  checkSecurityBoundaries,
  checkStandardConfigs,
} from "./verifyManifests.ts";
import { readCargoPackageField } from "./versionFiles.ts";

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
  /** 1 ファイル行数上限（未指定時は設定値または 0＝無制限、正の整数の場合のみ検査） */
  maxFileLines?: number;
  /** Svelte `<style>` 行数上限（未指定時は設定値または 0＝無制限、正の整数の場合のみ検査） */
  maxSvelteStyleLines?: number;
  /** グローバル Cargo 設定ディレクトリ（既定: `CARGO_HOME` または `~/.cargo`、単体テスト注入用） */
  cargoHomeDir?: string;
  /** 環境変数マップ（既定: `process.env`、単体テスト注入用） */
  env?: Readonly<Record<string, string | undefined>>;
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

const AMBIGUOUS_FILENAMES: ReadonlySet<string> = new Set([
  "utils.ts",
  "helpers.ts",
  "util.ts",
  "helper.ts",
  "utils.rs",
  "helpers.rs",
]);

const FRAGMENTED_TS_FILENAME_RE =
  /^[A-Za-z0-9_-]+(?:Helpers|Utils|Ops|StepsEarly|StepsLate|Part\d+)\.(?:svelte\.)?[cm]?[jt]sx?$/;

const FRAGMENTED_RS_FILENAME_RE =
  /^[a-z0-9_]+_(?:helpers|utils|ops|part\d+)\.rs$/;

const AMBIGUOUS_COMPONENT_RE =
  /^(?:Common|Misc|Util|Helper)[A-Z][A-Za-z0-9_]*\.svelte$/;

const RELATIVE_REEXPORT_GLOBAL_RE =
  /(?:^|\n)\s*export\s+(type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][A-Za-z0-9_$]*)?|\{[^{};]*\})\s+from\s+["'](\.\.?\/[^"']+)["']/g;

const STALE_AGENTS_DOC_PATH_RE =
  /(?:\.\.\/)?ankred-handler-one\/(?:COMMON_AGENTS\.md|standards\/)|(?:^|[\s`(/])COMMON_AGENTS\.md\b/m;

const LAYER_ORDER: Readonly<Record<string, number>> = {
  views: 0,
  components: 1,
  states: 2,
  core: 3,
};

const EXTERNAL_FONT_CDN_RE =
  /(?:https?:)?\/\/(?:fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|use\.typekit\.net)(?:\/|["'\s)>]|$)/i;

const NATIVE_DIALOG_CALL_RE = /\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/;

function readCargoPackageFieldFromFile(
  cargoPath: string,
  field: "name" | "version" | "license",
): string | null {
  if (!existsSync(cargoPath)) return null;
  const raw = readCargoPackageField(readFileSync(cargoPath, "utf8"), field);
  return raw ? raw.trim() : null;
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

  const agentsPath = path.join(rootDir, "AGENTS.md");
  if (
    existsSync(agentsPath) &&
    path.basename(rootDir) !== "ankred-handler-one"
  ) {
    const agentsContent = readFileSync(agentsPath, "utf8");
    if (STALE_AGENTS_DOC_PATH_RE.test(agentsContent)) {
      violations.push({
        rule: "repo-docs",
        file: "AGENTS.md",
        message:
          "廃止済みの旧規約パス（COMMON_AGENTS.md または ankred-handler-one/standards/）が参照されています（../ankred-handler-one/README/ 配下へ更新してください）",
      });
    }
  }
}

function checkLicenseTextAndPrivacy(
  primaryLicense: string,
  pkg: Record<string, unknown> | null,
  licenseText: string,
  violations: VerifyViolation[],
): void {
  if (primaryLicense === "UNLICENSED") {
    if (pkg && pkg["private"] !== true) {
      violations.push({
        rule: "license-consistency",
        file: "package.json",
        message:
          'license が "UNLICENSED" の場合、"private": true を設定する必要があります',
      });
    }
    if (licenseText && !/all rights reserved/i.test(licenseText)) {
      violations.push({
        rule: "license-consistency",
        file: "LICENSE",
        message:
          'UNLICENSED リポジトリの LICENSE には "All Rights Reserved" の表記が必要です',
      });
    }
    return;
  }
  if (!licenseText) return;
  if (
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

function readCargoLicenseFileField(cargoPath: string): string | null {
  if (!existsSync(cargoPath)) return null;
  try {
    const parsed = Bun.TOML.parse(readFileSync(cargoPath, "utf8")) as Record<
      string,
      unknown
    >;
    const pkg = parsed["package"];
    if (pkg && typeof pkg === "object" && !Array.isArray(pkg)) {
      const lf = (pkg as Record<string, unknown>)["license-file"];
      return typeof lf === "string" && lf.trim().length > 0 ? lf.trim() : null;
    }
  } catch {
    return null;
  }
  return null;
}

function validateCargoLicenseFileTarget(
  rootDir: string,
  cargoPath: string,
  relLabel: string,
  violations: VerifyViolation[],
): boolean {
  const licenseFile = readCargoLicenseFileField(cargoPath);
  if (!licenseFile) return false;
  const resolvedLicense = path.resolve(path.dirname(cargoPath), licenseFile);
  const relToRoot = path.relative(path.resolve(rootDir), resolvedLicense);
  if (
    relToRoot.startsWith("..") ||
    path.isAbsolute(relToRoot) ||
    !existsSync(resolvedLicense)
  ) {
    violations.push({
      rule: "license-consistency",
      file: relLabel,
      message: `${relLabel} の license-file (${licenseFile}) がリポジトリ内の有効な LICENSE を指していません`,
    });
  }
  return true;
}

function checkCargoManifestConsistency(
  cargoPath: string,
  relLabel: string,
  pkg: Record<string, unknown>,
  violations: VerifyViolation[],
): void {
  const rootDir =
    relLabel === "Cargo.toml"
      ? path.dirname(cargoPath)
      : path.resolve(path.dirname(cargoPath), "..");
  const rawVersion = pkg["version"];
  const pkgVersion = typeof rawVersion === "string" ? rawVersion.trim() : null;
  const rawLicense = pkg["license"];
  const pkgLicense = typeof rawLicense === "string" ? rawLicense.trim() : null;

  const cargoVersion = readCargoPackageFieldFromFile(cargoPath, "version");
  if (pkgVersion && cargoVersion && pkgVersion !== cargoVersion) {
    violations.push({
      rule: "license-consistency",
      file: relLabel,
      message: `バージョン不一致: package.json (${pkgVersion}) と ${relLabel} (${cargoVersion}) が一致していません`,
    });
  }
  const cargoLicense = readCargoPackageFieldFromFile(cargoPath, "license");
  if (pkgLicense && cargoLicense && pkgLicense !== cargoLicense) {
    violations.push({
      rule: "license-consistency",
      file: relLabel,
      message: `ライセンス不一致: package.json (${pkgLicense}) と ${relLabel} (${cargoLicense}) が一致していません`,
    });
  } else if (pkgLicense && !cargoLicense) {
    const ok =
      pkgLicense === "UNLICENSED" &&
      validateCargoLicenseFileTarget(rootDir, cargoPath, relLabel, violations);
    if (!ok) {
      violations.push({
        rule: "license-consistency",
        file: relLabel,
        message: `${relLabel} に license（UNLICENSED 時は license または license-file）が明示されていません`,
      });
    }
  }
}

function checkTauriConfVersionConsistency(
  tauriConfPath: string,
  pkg: Record<string, unknown>,
  violations: VerifyViolation[],
): void {
  const rawPkgVersion = pkg["version"];
  const pkgVersion =
    typeof rawPkgVersion === "string" ? rawPkgVersion.trim() : null;
  const conf = readJsonRecord(tauriConfPath);
  const rawConfVersion = conf?.["version"];
  const confVersion =
    typeof rawConfVersion === "string" ? rawConfVersion.trim() : null;
  if (pkgVersion && confVersion && pkgVersion !== confVersion) {
    violations.push({
      rule: "license-consistency",
      file: "src-tauri/tauri.conf.json",
      message: `バージョン不一致: package.json (${pkgVersion}) と src-tauri/tauri.conf.json (${confVersion}) が一致していません`,
    });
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
  const tauriConfPath = path.join(rootDir, "src-tauri", "tauri.conf.json");
  const licensePath = path.join(rootDir, "LICENSE");
  const licenseText = existsSync(licensePath)
    ? readFileSync(licensePath, "utf8")
    : "";

  const rawLicense = pkg?.["license"];
  const pkgLicense = typeof rawLicense === "string" ? rawLicense.trim() : null;
  const rootCargoLicense = readCargoPackageFieldFromFile(
    rootCargoPath,
    "license",
  );
  const hasRootLicenseFile =
    !pkg &&
    !rootCargoLicense &&
    validateCargoLicenseFileTarget(
      rootDir,
      rootCargoPath,
      "Cargo.toml",
      violations,
    );
  const primaryLicense =
    pkgLicense ??
    rootCargoLicense ??
    (hasRootLicenseFile ? "UNLICENSED" : null);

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
  } else {
    checkLicenseTextAndPrivacy(primaryLicense, pkg, licenseText, violations);
  }

  if (pkg) {
    if (existsSync(rootCargoPath)) {
      checkCargoManifestConsistency(
        rootCargoPath,
        "Cargo.toml",
        pkg,
        violations,
      );
    }
    if (existsSync(tauriCargoPath)) {
      checkCargoManifestConsistency(
        tauriCargoPath,
        "src-tauri/Cargo.toml",
        pkg,
        violations,
      );
    }
    if (existsSync(tauriConfPath)) {
      checkTauriConfVersionConsistency(tauriConfPath, pkg, violations);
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
    pkg["exports"] !== undefined ||
    pkg["files"] !== undefined ||
    pkg["bin"] !== undefined;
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
  const srcFiles = walkRepositoryFiles(rootDir, path.join(rootDir, "src"));
  const tauriSrcFiles = walkRepositoryFiles(
    rootDir,
    path.join(rootDir, "src-tauri", "src"),
  );

  for (const rel of [...srcFiles, ...tauriSrcFiles]) {
    if (isIgnoredRelativePath(rel, ignorePaths)) continue;
    const rawBase = path.posix.basename(rel);
    const base = rawBase.toLowerCase();
    if (AMBIGUOUS_FILENAMES.has(base)) {
      violations.push({
        rule: "file-hygiene",
        file: rel,
        message: `曖昧なファイル名 "${rawBase}" は禁止されています（役割を表す具体的な名前へ変更してください）`,
      });
    } else if (
      FRAGMENTED_TS_FILENAME_RE.test(rawBase) ||
      FRAGMENTED_RS_FILENAME_RE.test(rawBase)
    ) {
      violations.push({
        rule: "file-hygiene",
        file: rel,
        message: `断片化・便宜分割ファイル名 "${rawBase}" (*Helpers / *Utils / *Ops / *StepsEarly / *StepsLate / *PartN) は禁止されています（責務単位のドメインモジュールまたはクラスへ凝集させてください）`,
      });
    }
    if (
      rel.startsWith("src/components/") &&
      AMBIGUOUS_COMPONENT_RE.test(rawBase)
    ) {
      violations.push({
        rule: "file-hygiene",
        file: rel,
        message: `曖昧なコンポーネント接頭辞 "${rawBase}" (Common* / Misc* / Util* / Helper*) は禁止されています`,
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

function checkNoInternalBarrels(params: {
  rootDir: string;
  pkg: Record<string, unknown> | null;
  ignorePaths: readonly string[];
  allowInternalBarrels: readonly string[];
  violations: VerifyViolation[];
}): void {
  const { rootDir, pkg, ignorePaths, allowInternalBarrels, violations } =
    params;
  const allowed = new Set<string>([
    ...resolvePublicEntrySourceFiles(rootDir, pkg),
    ...allowInternalBarrels.map((p) => toPosixPath(p).replace(/^\.\//, "")),
  ]);

  const srcFiles = walkRepositoryFiles(rootDir, path.join(rootDir, "src"));

  for (const rel of srcFiles) {
    if (isIgnoredRelativePath(rel, ignorePaths) || allowed.has(rel)) continue;
    if (rel.endsWith(".d.ts") || !/\.(?:[cm]?[jt]sx?)$/.test(rel)) continue;

    const stripped = stripScriptComments(
      readFileSync(path.join(rootDir, rel), "utf8"),
    );
    const fromDir = path.posix.dirname(rel);
    for (const match of stripped.matchAll(RELATIVE_REEXPORT_GLOBAL_RE)) {
      const isTypeOnly = Boolean(match[1]);
      const spec = match[2] ?? "";
      const resolvedRel = path.posix.normalize(path.posix.join(fromDir, spec));
      // src/ 外（scripts/types.ts 等）との境界における src/core/types.ts の型専用ブリッジは許容する
      if (isTypeOnly && !resolvedRel.startsWith("src/")) {
        continue;
      }
      violations.push({
        rule: "no-internal-barrel",
        file: rel,
        message:
          "内部モジュールでの相対バレル再エクスポート (export ... from './...') は禁止されています（定義元モジュールから直接 import してください）",
      });
      break;
    }
  }
}

function checkStateHygiene(
  rootDir: string,
  ignorePaths: readonly string[],
  violations: VerifyViolation[],
): void {
  const stateFiles = walkRepositoryFiles(
    rootDir,
    path.join(rootDir, "src", "states"),
  );

  for (const rel of stateFiles) {
    if (isIgnoredRelativePath(rel, ignorePaths) || rel.endsWith(".d.ts")) {
      continue;
    }
    const base = path.posix.basename(rel);
    if (
      rel.endsWith(".svelte.ts") &&
      !/^[A-Za-z][A-Za-z0-9]*State\.svelte\.ts$/.test(base)
    ) {
      violations.push({
        rule: "state-hygiene",
        file: rel,
        message: `src/states/ 配下の Runes モジュール名 "${base}" は *State.svelte.ts に統一してください（*Store.svelte.ts 等との混在禁止）`,
      });
    }
    if (/\.(?:ts|js|svelte)$/.test(rel)) {
      const stripped = stripScriptComments(
        readFileSync(path.join(rootDir, rel), "utf8"),
      );
      if (/\bgetOpsContext\s*\(/.test(stripped)) {
        violations.push({
          rule: "state-hygiene",
          file: rel,
          message:
            "getOpsContext() によるプロキシ転送パターンは禁止されています（ドメイン State クラスのメソッドまたは src/core/ へ凝集させてください）",
        });
      }
    }
  }
}

function findBalancedCloseParen(code: string, openParenIdx: number): number {
  let depth = 1;
  let j = openParenIdx + 1;
  let innerQuote: '"' | "'" | "`" | null = null;

  while (j < code.length && depth > 0) {
    const c = code[j] ?? "";
    if (innerQuote) {
      j += c === "\\" ? 2 : 1;
      if (c === innerQuote) innerQuote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      innerQuote = c;
    } else if (c === "(") {
      depth += 1;
    } else if (c === ")") {
      depth -= 1;
    }
    j += 1;
  }
  return j;
}

function extractRealCallArgSlices(code: string, fnName: string): string[] {
  const results: string[] = [];
  let i = 0;
  let quote: '"' | "'" | "`" | null = null;

  while (i < code.length) {
    const ch = code[i] ?? "";
    if (quote) {
      i += ch === "\\" ? 2 : 1;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i += 1;
      continue;
    }

    const isMatch =
      code.startsWith(fnName, i) &&
      !/[A-Za-z0-9_$]/.test(code[i - 1] ?? "") &&
      !/[A-Za-z0-9_$]/.test(code[i + fnName.length] ?? "");
    if (!isMatch) {
      i += 1;
      continue;
    }

    let openIdx = i + fnName.length;
    while (openIdx < code.length && /\s/.test(code[openIdx] ?? "")) {
      openIdx += 1;
    }
    if (code[openIdx] !== "(") {
      i = openIdx;
      continue;
    }

    const endIdx = findBalancedCloseParen(code, openIdx);
    results.push(code.slice(openIdx + 1, endIdx - 1));
    i = endIdx;
  }

  return results;
}

function hasImplementationSourceRead(strippedTestCode: string): boolean {
  const readCalls = extractRealCallArgSlices(strippedTestCode, "readFileSync");
  if (readCalls.length === 0) return false;

  for (const argText of readCalls) {
    if (/["'`](?:\.\.\/)?src\/[^"'`]*\.(?:ts|svelte)["'`]/.test(argText)) {
      return true;
    }
    if (
      /["'`]src["'`]\s*,[\s\S]*?["'`][^"'`]+\.(?:ts|svelte)["'`]/.test(argText)
    ) {
      return true;
    }
  }

  return /\b(?:read|load)[A-Za-z0-9_]*\s*\(\s*["'`](?:\.\.\/)?src\/[^"'`]+\.(?:ts|svelte)["'`]/.test(
    strippedTestCode,
  );
}

function checkTestHygiene(
  rootDir: string,
  ignorePaths: readonly string[],
  violations: VerifyViolation[],
): void {
  const testFiles = walkRepositoryFiles(rootDir, path.join(rootDir, "tests"));

  for (const rel of testFiles) {
    if (isIgnoredRelativePath(rel, ignorePaths)) continue;
    const base = path.posix.basename(rel);
    if (/^op\d+/i.test(base)) {
      violations.push({
        rule: "test-hygiene",
        file: rel,
        message: `作業番号付きのテストファイル名 "${base}" は禁止されています（検証対象のドメイン・振る舞い名で表してください）`,
      });
    }
    if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(base)) continue;
    const stripped = stripScriptComments(
      readFileSync(path.join(rootDir, rel), "utf8"),
    );
    if (hasImplementationSourceRead(stripped)) {
      violations.push({
        rule: "test-hygiene",
        file: rel,
        message:
          "テストから src/ 配下の実装ファイル (.ts / .svelte) を文字列として readFileSync 検査する実装凍結テストは禁止されています（公開関数の入出力テストまたは ank-verify へ移行してください）",
      });
    }
  }

  const rustSrcFiles = [
    ...walkRepositoryFiles(rootDir, path.join(rootDir, "src")),
    ...walkRepositoryFiles(rootDir, path.join(rootDir, "src-tauri", "src")),
  ];
  for (const rel of rustSrcFiles) {
    if (isIgnoredRelativePath(rel, ignorePaths) || !rel.endsWith(".rs")) {
      continue;
    }
    const base = path.posix.basename(rel);
    if (/^op\d+/i.test(base)) {
      violations.push({
        rule: "test-hygiene",
        file: rel,
        message: `作業番号付きのテスト／モジュール名 "${base}" は禁止されています（検証対象のドメイン・振る舞い名で表してください）`,
      });
    }
  }
}

function checkArchitectureMetrics(
  rootDir: string,
  enforcedMaxFileLines: number,
  skipArchitectureDocCheck: boolean,
  violations: VerifyViolation[],
): void {
  const archPath = path.join(rootDir, "README", "ARCHITECTURE.md");
  const hasArchDoc = existsSync(archPath);
  const result = generateArchitectureMarkdown({
    dir: rootDir,
    check: true,
    ...(enforcedMaxFileLines > 0 ? { maxFileLines: enforcedMaxFileLines } : {}),
  });

  if (enforcedMaxFileLines > 0) {
    for (const item of result.metrics.oversizedFiles) {
      violations.push({
        rule: "architecture-metrics",
        file: item.relPath,
        message: `ファイル行数が設定上限 (${enforcedMaxFileLines} 行) を超えています: ${item.lines} 行`,
      });
    }
  }

  if (!skipArchitectureDocCheck && result.modules.length > 0) {
    if (!hasArchDoc) {
      violations.push({
        rule: "architecture-metrics",
        file: "README/ARCHITECTURE.md",
        message:
          "README/ARCHITECTURE.md が生成されていません（ank-fmt または ank-architecture を実行してください）",
      });
    } else if (result.hasDiff) {
      violations.push({
        rule: "architecture-metrics",
        file: "README/ARCHITECTURE.md",
        message:
          "README/ARCHITECTURE.md が最新ソースと一致しません（ank-fmt または ank-architecture で再生成してください）",
      });
    }
    for (const item of result.metrics.undocumentedExports) {
      violations.push({
        rule: "architecture-metrics",
        file: item.file,
        message: `公開要素 \`${item.kind} ${item.name}\` に日本語 JSDoc / Rustdoc がありません`,
      });
    }
  }
}

function getLayerOfRelPath(relPath: string): string | null {
  const parts = relPath.split("/");
  if (parts[0] !== "src" || parts.length < 3) return null;
  const layer = parts[1];
  if (!layer || !Object.hasOwn(LAYER_ORDER, layer)) {
    return null;
  }
  return layer;
}

function extractRuntimeRelativeImports(
  relPath: string,
  rawContent: string,
): string[] {
  const scriptSource = relPath.endsWith(".svelte")
    ? Array.from(
        rawContent.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi),
        (m) => m[1] ?? "",
      ).join("\n")
    : rawContent;
  const stripped = stripScriptComments(scriptSource);
  const specs: string[] = [];

  const staticRe =
    /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;
  for (const m of stripped.matchAll(staticRe)) {
    if (m[1]) specs.push(m[1]);
  }
  const dynamicRe = /\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/g;
  for (const m of stripped.matchAll(dynamicRe)) {
    if (m[1]) specs.push(m[1]);
  }
  return specs;
}

function checkLayerDirection(
  rootDir: string,
  ignorePaths: readonly string[],
  violations: VerifyViolation[],
): void {
  const srcFiles = walkRepositoryFiles(rootDir, path.join(rootDir, "src"));

  for (const rel of srcFiles) {
    if (isIgnoredRelativePath(rel, ignorePaths)) continue;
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

    for (const spec of extractRuntimeRelativeImports(rel, content)) {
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

function hasBeerCssFontSanitizerConfigured(configSource: string): boolean {
  return (
    configSource.includes("beerCssFontSanitizerPlugin") ||
    configSource.includes("ankredCssPlugin")
  );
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
  const srcFiles = walkRepositoryFiles(rootDir, path.join(rootDir, "src"));
  for (const rel of srcFiles) {
    if (rel === "src/main.ts" || /\.(?:html|css|svelte|astro)$/i.test(rel)) {
      targets.push(rel);
    }
  }

  for (const rel of targets) {
    if (isIgnoredRelativePath(rel, ignorePaths)) continue;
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

  const isLibraryPackage = pkg?.["exports"] !== undefined;
  if (!isLibraryPackage && hasPackageDependency(pkg, "beercss")) {
    for (const configFile of ["vite.config.ts", "astro.config.mjs"]) {
      const configPath = path.join(rootDir, configFile);
      if (!existsSync(configPath)) continue;
      const configContent = readFileSync(configPath, "utf8");
      if (!hasBeerCssFontSanitizerConfigured(configContent)) {
        violations.push({
          rule: "no-external-font-cdn",
          file: configFile,
          message: `beercss 依存アプリでは ${configFile} に ankredCssPlugin または beerCssFontSanitizerPlugin を組み込んでください`,
        });
      }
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

function collectExportedCssTargets(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    const normalized = toPosixPath(value.trim()).replace(/^\.\//, "");
    if (normalized.endsWith(".css") && !normalized.includes("*")) {
      out.push(normalized);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectExportedCssTargets(item, out);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      collectExportedCssTargets(nested, out);
    }
  }
}

function resolveExportedCssReportEntry(
  rootDir: string,
  pkg: Record<string, unknown> | null,
  cssFiles: readonly string[],
): string | null {
  const exportedCss: string[] = [];
  if (pkg?.["exports"] !== undefined) {
    collectExportedCssTargets(pkg["exports"], exportedCss);
  }
  for (const target of exportedCss) {
    if (target.startsWith("dist/")) {
      const srcCandidate = `src/${target.slice("dist/".length)}`;
      if (existsSync(path.join(rootDir, srcCandidate))) return srcCandidate;
    }
    if (existsSync(path.join(rootDir, target))) return target;
  }
  if (exportedCss.length > 0) {
    return cssFiles[0] ?? exportedCss[0] ?? "src/styles.css";
  }
  return null;
}

function resolveA11yRequiredCssEntry(
  rootDir: string,
  pkg: Record<string, unknown> | null,
  cssFiles: readonly string[],
): string | null {
  if (
    existsSync(path.join(rootDir, "src", "views")) &&
    existsSync(path.join(rootDir, "src", "app.css"))
  ) {
    return "src/app.css";
  }

  const fromExports = resolveExportedCssReportEntry(rootDir, pkg, cssFiles);
  if (fromExports !== null) return fromExports;

  const libraryCssFiles = cssFiles.filter((rel) => rel !== "src/app.css");
  if (hasPackageDependency(pkg, "svelte") && libraryCssFiles.length > 0) {
    return libraryCssFiles.includes("src/styles.css")
      ? "src/styles.css"
      : (libraryCssFiles[0] ?? null);
  }

  return null;
}

function checkSvelteA11yHygiene(params: {
  readonly rootDir: string;
  readonly pkg: Record<string, unknown> | null;
  readonly ignorePaths: readonly string[];
  readonly maxSvelteStyleLines: number;
  readonly violations: VerifyViolation[];
}): void {
  const { rootDir, pkg, ignorePaths, maxSvelteStyleLines, violations } = params;
  const srcFiles = walkRepositoryFiles(rootDir, path.join(rootDir, "src"));
  const svelteFiles = srcFiles.filter(
    (rel) =>
      rel.endsWith(".svelte") && !isIgnoredRelativePath(rel, ignorePaths),
  );
  const svelteStyleChunks: string[] = [];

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

    // 3. <style> ブロック収集および明示設定時のみの行数上限検査
    for (const styleMatch of source.matchAll(
      /<style\b[^>]*>([\s\S]*?)<\/style>/gi,
    )) {
      const styleBody = styleMatch[1] ?? "";
      svelteStyleChunks.push(styleBody);
      if (maxSvelteStyleLines > 0) {
        const styleLines = styleBody.split(/\r?\n/).length;
        if (styleLines > maxSvelteStyleLines) {
          violations.push({
            rule: "svelte-a11y-hygiene",
            file: rel,
            message: `<style> ブロックが上限 (${maxSvelteStyleLines} 行) を超えています (${styleLines} 行): 共通トークンまたは app.css / 子コンポーネントへ整理してください`,
          });
        }
      }
    }
  }

  // アプリ（src/views/ + src/app.css）または公開 CSS / Svelte CSS を持つ UI ライブラリパッケージで
  // :focus-visible と prefers-reduced-motion を必須確認する
  const cssFiles = srcFiles.filter(
    (rel) => rel.endsWith(".css") && !isIgnoredRelativePath(rel, ignorePaths),
  );
  const reportCssFile = resolveA11yRequiredCssEntry(rootDir, pkg, cssFiles);
  if (reportCssFile !== null) {
    const combinedCss = [
      ...cssFiles.map((rel) => readFileSync(path.join(rootDir, rel), "utf8")),
      ...svelteStyleChunks,
    ].join("\n");
    if (!combinedCss.includes(":focus-visible")) {
      violations.push({
        rule: "svelte-a11y-hygiene",
        file: reportCssFile,
        message: "CSS 内に :focus-visible フォーカスリング定義が見つかりません",
      });
    }
    if (!combinedCss.includes("prefers-reduced-motion")) {
      violations.push({
        rule: "svelte-a11y-hygiene",
        file: reportCssFile,
        message:
          "CSS 内に @media (prefers-reduced-motion: reduce) 配慮が見つかりません",
      });
    }
  }
}

function resolvePrimaryLicense(
  rootDir: string,
  pkg: Record<string, unknown> | null,
): string | null {
  const rawPkgLicense = pkg?.["license"];
  if (typeof rawPkgLicense === "string" && rawPkgLicense.trim().length > 0) {
    return rawPkgLicense.trim();
  }
  const rootCargoPath = path.join(rootDir, "Cargo.toml");
  const cargoLicense = readCargoPackageFieldFromFile(rootCargoPath, "license");
  if (cargoLicense) return cargoLicense;
  return readCargoLicenseFileField(rootCargoPath) ? "UNLICENSED" : null;
}

/** 指定リポジトリに対して ANKRED 共通規約の機械検証を実行する */
export function verifyRepository(
  options: VerifyRepoOptions = {},
): VerifyRepoResult {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const config = loadToolkitDevConfig(rootDir);
  const verifyCfg = config.verify;
  const skipSet = new Set([
    ...(verifyCfg?.skipRules ?? []),
    ...(options.skipRules ?? []),
  ]);
  const ignorePaths = verifyCfg?.ignorePaths ?? [];
  const allowInternalBarrels = verifyCfg?.allowInternalBarrels ?? [];
  const enforcedMaxFileLines =
    options.maxFileLines ?? verifyCfg?.maxFileLines ?? 0;
  const maxSvelteStyleLines =
    options.maxSvelteStyleLines ?? verifyCfg?.maxSvelteStyleLines ?? 0;
  const skipArch = Boolean(
    options.skipArchitecture ?? config.check?.skipArchitecture,
  );
  const pkg = readJsonRecord(path.join(rootDir, "package.json"));
  const primaryLicense = resolvePrimaryLicense(rootDir, pkg);

  const executedRules: string[] = [];
  const violations: VerifyViolation[] = [];

  const rules: ReadonlyArray<readonly [string, () => void]> = [
    ["repo-docs", () => checkRepoDocs(rootDir, violations)],
    [
      "license-consistency",
      () => checkLicenseConsistency(rootDir, pkg, violations),
    ],
    ["package-files", () => checkPackageFiles(rootDir, pkg, violations)],
    ["standard-configs", () => checkStandardConfigs(rootDir, pkg, violations)],
    [
      "cargo-hygiene",
      () =>
        checkCargoHygiene({
          rootDir,
          pkg,
          primaryLicense,
          cargoHomeDir: options.cargoHomeDir,
          env: options.env,
          violations,
        }),
    ],
    [
      "security-boundaries",
      () => checkSecurityBoundaries(rootDir, pkg, primaryLicense, violations),
    ],
    [
      "secret-hygiene",
      () => checkSecretHygiene(rootDir, ignorePaths, violations),
    ],
    ["git-hygiene", () => checkGitHygiene(rootDir, violations)],
    ["file-hygiene", () => checkFileHygiene(rootDir, ignorePaths, violations)],
    [
      "no-internal-barrel",
      () =>
        checkNoInternalBarrels({
          rootDir,
          pkg,
          ignorePaths,
          allowInternalBarrels,
          violations,
        }),
    ],
    [
      "state-hygiene",
      () => checkStateHygiene(rootDir, ignorePaths, violations),
    ],
    ["test-hygiene", () => checkTestHygiene(rootDir, ignorePaths, violations)],
    [
      "architecture-metrics",
      () =>
        checkArchitectureMetrics(
          rootDir,
          enforcedMaxFileLines,
          skipArch,
          violations,
        ),
    ],
    [
      "layer-direction",
      () => checkLayerDirection(rootDir, ignorePaths, violations),
    ],
    ["web-entry", () => checkWebEntry(rootDir, violations)],
    [
      "no-external-font-cdn",
      () => checkNoExternalFontCdn(rootDir, pkg, ignorePaths, violations),
    ],
    [
      "svelte-a11y-hygiene",
      () =>
        checkSvelteA11yHygiene({
          rootDir,
          pkg,
          ignorePaths,
          maxSvelteStyleLines,
          violations,
        }),
    ],
  ];

  for (const [ruleId, fn] of rules) {
    if (skipSet.has(ruleId)) continue;
    executedRules.push(ruleId);
    fn();
  }

  return {
    rootDir,
    executedRules,
    violations,
  };
}

/** `ank-verify` / `ank-dev verify` CLI エントリポイント */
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
