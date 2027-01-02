/**
 * 設定ファイルロック・Rust Lints・セキュリティ境界・機密混入・新規コミット規約の機械検証
 *
 * AST の自前再発明を行わず、`JSON.parse`（JSONC 対応）および `Bun.TOML.parse` による
 * 構造化設定検証と公開／非公開境界チェックのみを担う。
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  isIgnoredRelativePath,
  readJsoncRecord,
  readTomlRecord,
  toPosixPath,
  walkRepositoryFiles,
} from "./repoFs.ts";
import {
  containsPrivateKeyMaterial,
  findSecretMaterialReason,
  isForbiddenSecretPath,
} from "./securityPolicy.ts";
import type { VerifyViolation } from "./verify.ts";
import { findPrimeBranchDependencies } from "./versionFiles.ts";

const REQUIRED_TSCONFIG_BOOLEAN_FLAGS = [
  "strict",
  "noUncheckedIndexedAccess",
  "noImplicitOverride",
  "noUncheckedSideEffectImports",
  "noPropertyAccessFromIndexSignature",
  "forceConsistentCasingInFileNames",
  "noUnusedLocals",
  "noUnusedParameters",
  "erasableSyntaxOnly",
  "verbatimModuleSyntax",
] as const;

const REQUIRED_CLIPPY_DENY_LINTS = [
  "dbg_macro",
  "expect_used",
  "todo",
  "unimplemented",
  "unwrap_used",
] as const;

const REQUIRED_CLIPPY_WARN_LINTS = [
  "cognitive_complexity",
  "undocumented_unsafe_blocks",
] as const;

const BINARY_SCAN_SKIP_EXTS: ReadonlySet<string> = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".ico",
  ".icns",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".pdf",
  ".zip",
  ".gz",
  ".tar",
  ".bz2",
  ".wasm",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".lockb",
]);

const MAX_SECRET_SCAN_BYTES = 1024 * 1024;
const COMMIT_PREFIX_RE = /^(?:Add|Change|Fix|Remove|Dev): \S/;
const DIRECT_FRONTEND_TOOL_RE =
  /^(?:(?:bun|bunx)\s+(?!--bun\b))?(?:vite|svelte-check|astro)(?:\s|$)/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractLintLevel(entry: unknown): string | null {
  if (typeof entry === "string") return entry;
  const rec = asRecord(entry);
  return typeof rec?.["level"] === "string" ? rec["level"] : null;
}

function checkGitattributesAndBunfig(
  rootDir: string,
  hasGitDir: boolean,
  hasPkg: boolean,
  violations: VerifyViolation[],
): void {
  const gitattrPath = path.join(rootDir, ".gitattributes");
  if (existsSync(gitattrPath)) {
    const text = readFileSync(gitattrPath, "utf8");
    if (!/^\*\s+text=auto\s+eol=lf\b/m.test(text)) {
      violations.push({
        rule: "standard-configs",
        file: ".gitattributes",
        message: '".gitattributes" に "* text=auto eol=lf" の定義が必要です',
      });
    }
  } else if (hasGitDir) {
    violations.push({
      rule: "standard-configs",
      file: ".gitattributes",
      message: "リポジトリ直下に標準 .gitattributes が存在しません",
    });
  }

  const bunfigPath = path.join(rootDir, "bunfig.toml");
  if (existsSync(bunfigPath)) {
    const bunfig = readTomlRecord(bunfigPath);
    const fmt = asRecord(bunfig?.["fmt"]);
    const sortImports = asRecord(fmt?.["sortImports"]);
    const missing: string[] = [];
    if (fmt?.["sortPackageJson"] !== true) missing.push("sortPackageJson=true");
    if (fmt?.["jsdoc"] !== true) missing.push("jsdoc=true");
    if (sortImports?.["newlinesBetween"] !== false) {
      missing.push("sortImports.newlinesBetween=false");
    }
    if (missing.length > 0) {
      violations.push({
        rule: "standard-configs",
        file: "bunfig.toml",
        message: `bunfig.toml の必須整形設定が不足または変更されています: ${missing.join(", ")}`,
      });
    }
  } else if (hasGitDir && hasPkg) {
    violations.push({
      rule: "standard-configs",
      file: "bunfig.toml",
      message: "package.json を持つリポジトリには標準 bunfig.toml が必要です",
    });
  }
}

function checkTsconfigStrictFlags(
  rootDir: string,
  violations: VerifyViolation[],
): void {
  const tsconfigPath = path.join(rootDir, "tsconfig.json");
  if (!existsSync(tsconfigPath)) return;

  const parsed = readJsoncRecord(tsconfigPath);
  const compiler = asRecord(parsed?.["compilerOptions"]);
  if (!compiler) {
    violations.push({
      rule: "standard-configs",
      file: "tsconfig.json",
      message: "tsconfig.json に有効な compilerOptions が定義されていません",
    });
    return;
  }

  const missing: string[] = [];
  for (const key of REQUIRED_TSCONFIG_BOOLEAN_FLAGS) {
    if (compiler[key] !== true) {
      missing.push(`${key}: true`);
    }
  }
  if (compiler["moduleDetection"] !== "force") {
    missing.push('moduleDetection: "force"');
  }

  if (missing.length > 0) {
    violations.push({
      rule: "standard-configs",
      file: "tsconfig.json",
      message: `compilerOptions の必須厳格フラグが未設定または緩和されています: ${missing.join(", ")}`,
    });
  }
}

function checkPackageScriptsBunFlag(
  pkg: Record<string, unknown> | null,
  violations: VerifyViolation[],
): void {
  const scripts = asRecord(pkg?.["scripts"]);
  if (!scripts) return;

  for (const [name, rawCmd] of Object.entries(scripts)) {
    if (typeof rawCmd !== "string") continue;
    const segments = rawCmd.split(/&&|;/).map((s) => s.trim());
    if (segments.some((seg) => DIRECT_FRONTEND_TOOL_RE.test(seg))) {
      violations.push({
        rule: "standard-configs",
        file: "package.json",
        message: `scripts.${name} の vite / svelte-check / astro 実行には "bun --bun" を付与してください`,
      });
    }
  }
}

/**
 * 標準設定ファイル（`.gitattributes` / `bunfig.toml` / `tsconfig.json` / `bun
 * --bun`）の緩和・欠落を検査する
 */
export function checkStandardConfigs(
  rootDir: string,
  pkg: Record<string, unknown> | null,
  violations: VerifyViolation[],
): void {
  const hasGitDir = existsSync(path.join(rootDir, ".git"));
  checkGitattributesAndBunfig(rootDir, hasGitDir, pkg !== null, violations);
  checkTsconfigStrictFlags(rootDir, violations);
  checkPackageScriptsBunFlag(pkg, violations);
}

function isRustVersionAtLeast190(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const m = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(raw.trim());
  if (!m?.[1] || !m[2]) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 1 || (major === 1 && minor >= 90);
}

function hasCargoDependency(
  manifest: Record<string, unknown>,
  depName: string,
): boolean {
  for (const sec of [
    "dependencies",
    "dev-dependencies",
    "build-dependencies",
  ]) {
    const bag = asRecord(manifest[sec]);
    if (bag && depName in bag) return true;
  }
  const wsDeps = asRecord(asRecord(manifest["workspace"])?.["dependencies"]);
  return Boolean(wsDeps && depName in wsDeps);
}

function resolveCompanionConfigRel(
  rootDir: string,
  manifestDir: string,
  fileName: string,
): string | null {
  const dirPrefix = manifestDir === rootDir ? "" : "src-tauri/";
  if (existsSync(path.join(manifestDir, fileName))) {
    return `${dirPrefix}${fileName}`;
  }
  if (existsSync(path.join(rootDir, fileName))) {
    return fileName;
  }
  return null;
}

function checkRustCompanionConfigs(
  rootDir: string,
  manifestDir: string,
  relLabel: string,
  violations: VerifyViolation[],
): void {
  const dirPrefix = manifestDir === rootDir ? "" : "src-tauri/";
  const rustfmtRel = resolveCompanionConfigRel(
    rootDir,
    manifestDir,
    "rustfmt.toml",
  );
  if (!rustfmtRel) {
    violations.push({
      rule: "cargo-hygiene",
      file: relLabel,
      message: `標準 rustfmt.toml が見つかりません (${dirPrefix}rustfmt.toml)`,
    });
  } else {
    const rf = readTomlRecord(path.join(rootDir, rustfmtRel));
    if (
      rf?.["edition"] !== "2024" ||
      rf["style_edition"] !== "2024" ||
      rf["newline_style"] !== "Unix"
    ) {
      violations.push({
        rule: "cargo-hygiene",
        file: rustfmtRel,
        message:
          'rustfmt.toml には edition = "2024", style_edition = "2024", newline_style = "Unix" が必要です',
      });
    }
  }

  const clippyRel = resolveCompanionConfigRel(
    rootDir,
    manifestDir,
    "clippy.toml",
  );
  if (!clippyRel) {
    violations.push({
      rule: "cargo-hygiene",
      file: relLabel,
      message: `標準 clippy.toml が見つかりません (${dirPrefix}clippy.toml)`,
    });
  } else {
    const cl = readTomlRecord(path.join(rootDir, clippyRel));
    if (
      cl?.["allow-unwrap-in-tests"] !== true ||
      cl["allow-expect-in-tests"] !== true
    ) {
      violations.push({
        rule: "cargo-hygiene",
        file: clippyRel,
        message:
          "clippy.toml には allow-unwrap-in-tests = true および allow-expect-in-tests = true が必要です",
      });
    }
  }
}

function findUncommentedClippyAllows(
  cargoRawText: string,
  clippyLints: Record<string, unknown> | null,
): string[] {
  if (!clippyLints) return [];
  const allowKeys = new Set(
    Object.entries(clippyLints)
      .filter(([, val]) => extractLintLevel(val) === "allow")
      .map(([key]) => key),
  );
  if (allowKeys.size === 0) return [];

  const lines = cargoRawText.split(/\r?\n/);
  let inClippyLints = false;
  let hasActiveReasonComment = false;
  const uncommented: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === "") {
      hasActiveReasonComment = false;
      continue;
    }
    if (trimmed.startsWith("#")) {
      if (inClippyLints) hasActiveReasonComment = true;
      continue;
    }
    if (trimmed.startsWith("[")) {
      inClippyLints = /^\[(?:workspace\.)?lints\.clippy\](?:\s*#.*)?$/.test(
        trimmed,
      );
      hasActiveReasonComment = false;
      continue;
    }
    if (!inClippyLints) continue;

    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed
      .slice(0, eqIdx)
      .trim()
      .replace(/^["']|["']$/g, "");
    const rhs = trimmed.slice(eqIdx + 1);
    const hasInlineComment = /#\s*\S/.test(rhs);

    if (allowKeys.has(key)) {
      if (!hasActiveReasonComment && !hasInlineComment) {
        uncommented.push(key);
      }
    } else {
      hasActiveReasonComment = false;
    }
  }
  return uncommented;
}

interface LintRequirementSpec {
  readonly key: string;
  readonly allowed: ReadonlySet<string>;
  readonly label: string;
}

const DENY_LEVELS: ReadonlySet<string> = new Set(["deny", "forbid"]);
const WARN_OR_DENY_LEVELS: ReadonlySet<string> = new Set([
  "warn",
  "deny",
  "forbid",
]);

const BASE_RUST_LINT_SPECS: readonly LintRequirementSpec[] = [
  { key: "unsafe_code", allowed: DENY_LEVELS, label: 'unsafe_code = "deny"' },
  {
    key: "unsafe_op_in_unsafe_fn",
    allowed: DENY_LEVELS,
    label: 'unsafe_op_in_unsafe_fn = "deny"',
  },
];

const CLIPPY_LINT_SPECS: readonly LintRequirementSpec[] = [
  {
    key: "pedantic",
    allowed: WARN_OR_DENY_LEVELS,
    label: 'pedantic = { level = "warn", priority = -1 }',
  },
  ...REQUIRED_CLIPPY_DENY_LINTS.map((key) => ({
    key,
    allowed: DENY_LEVELS,
    label: `${key} = "deny"`,
  })),
  ...REQUIRED_CLIPPY_WARN_LINTS.map((key) => ({
    key,
    allowed: WARN_OR_DENY_LEVELS,
    label: `${key} = "warn"`,
  })),
];

function collectMissingLintSpecs(
  table: Record<string, unknown> | null,
  specs: readonly LintRequirementSpec[],
): string[] {
  const missing: string[] = [];
  for (const spec of specs) {
    const lv = extractLintLevel(table?.[spec.key]);
    if (!lv || !spec.allowed.has(lv)) {
      missing.push(spec.label);
    }
  }
  return missing;
}

function checkCargoLintsTable(params: {
  manifest: Record<string, unknown>;
  rawText: string;
  relLabel: string;
  requireMissingDocs: boolean;
  violations: VerifyViolation[];
}): void {
  const { manifest, rawText, relLabel, requireMissingDocs, violations } =
    params;
  const lints =
    asRecord(manifest["lints"]) ??
    asRecord(asRecord(manifest["workspace"])?.["lints"]);
  const rustSpecs: readonly LintRequirementSpec[] = requireMissingDocs
    ? [
        ...BASE_RUST_LINT_SPECS,
        {
          key: "missing_docs",
          allowed: WARN_OR_DENY_LEVELS,
          label: 'missing_docs = "warn"',
        },
      ]
    : BASE_RUST_LINT_SPECS;

  const missingRust = collectMissingLintSpecs(
    asRecord(lints?.["rust"]),
    rustSpecs,
  );
  if (missingRust.length > 0) {
    violations.push({
      rule: "cargo-hygiene",
      file: relLabel,
      message: `[lints.rust] の必須設定が不足または緩和されています: ${missingRust.join(", ")}`,
    });
  }

  const clippyTable = asRecord(lints?.["clippy"]);
  const missingClippy = collectMissingLintSpecs(clippyTable, CLIPPY_LINT_SPECS);
  if (missingClippy.length > 0) {
    violations.push({
      rule: "cargo-hygiene",
      file: relLabel,
      message: `[lints.clippy] の必須設定が不足または緩和されています: ${missingClippy.join(", ")}`,
    });
  }

  const uncommentedAllows = findUncommentedClippyAllows(rawText, clippyTable);
  if (uncommentedAllows.length > 0) {
    violations.push({
      rule: "cargo-hygiene",
      file: relLabel,
      message: `[lints.clippy] で個別 "allow" を指定する際は直前に理由コメント (# ...) を記載してください: ${uncommentedAllows.join(", ")}`,
    });
  }
}

const LOCAL_CARGO_CONFIG_CANDIDATES: readonly string[] = [
  ".cargo/config.toml",
  ".cargo/config",
  "src-tauri/.cargo/config.toml",
  "src-tauri/.cargo/config",
];

const SCRIPT_TARGET_DIR_OVERRIDE_RE =
  /(?:^|[\s"'=])--target-dir(?:\s|=|$)|\bCARGO_TARGET_DIR\b/;

function isPathInsideDir(targetPath: string, parentDir: string): boolean {
  const isWin = process.platform === "win32";
  const normTarget = isWin
    ? path.win32.resolve(targetPath).toLowerCase()
    : path.resolve(targetPath);
  const normParent = isWin
    ? path.win32.resolve(parentDir).toLowerCase()
    : path.resolve(parentDir);
  if (normTarget === normParent) return true;
  const rel = isWin
    ? path.win32.relative(normParent, normTarget)
    : path.relative(normParent, normTarget);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function resolveExternalSharedCargoTargetDir(
  rootDir: string,
  cargoHomeDir: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  if (env["CI"] === "true" || env["GITHUB_ACTIONS"] === "true") {
    return null;
  }
  const envCargoHome = env["CARGO_HOME"]?.trim();
  const resolvedCargoHome = path.resolve(
    cargoHomeDir ??
      (envCargoHome && envCargoHome.length > 0
        ? envCargoHome
        : path.join(homedir(), ".cargo")),
  );

  for (const fileName of ["config.toml", "config"]) {
    const cfgPath = path.join(resolvedCargoHome, fileName);
    if (!existsSync(cfgPath)) continue;
    const parsed = readTomlRecord(cfgPath);
    const rawTargetDir = asRecord(parsed?.["build"])?.["target-dir"];
    if (typeof rawTargetDir !== "string" || rawTargetDir.trim().length === 0) {
      return null;
    }
    const resolvedTarget = path.resolve(
      path.dirname(resolvedCargoHome),
      rawTargetDir.trim(),
    );
    return isPathInsideDir(resolvedTarget, rootDir)
      ? null
      : toPosixPath(resolvedTarget);
  }
  return null;
}

function checkCargoTargetDirLock(params: {
  readonly rootDir: string;
  readonly pkg: Record<string, unknown> | null;
  readonly hasCargoManifest: boolean;
  readonly cargoHomeDir: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly violations: VerifyViolation[];
}): void {
  const { rootDir, pkg, hasCargoManifest, cargoHomeDir, env, violations } =
    params;

  for (const rel of LOCAL_CARGO_CONFIG_CANDIDATES) {
    const abs = path.join(rootDir, rel);
    if (!existsSync(abs)) continue;
    const cfg = readTomlRecord(abs);
    if (!cfg) {
      violations.push({
        rule: "cargo-hygiene",
        file: rel,
        message: `${rel} の TOML 構文解析に失敗しました`,
      });
      continue;
    }
    const hasBuildTarget = asRecord(cfg["build"])?.["target-dir"] !== undefined;
    const hasEnvTarget =
      asRecord(cfg["env"])?.["CARGO_TARGET_DIR"] !== undefined;
    if (hasBuildTarget || hasEnvTarget) {
      violations.push({
        rule: "cargo-hygiene",
        file: rel,
        message:
          "リポジトリ内の Cargo 設定で build.target-dir または env.CARGO_TARGET_DIR を個別指定することは禁止されています（~/.cargo/config.toml の共有 target-dir に従わせてください）",
      });
    }
  }

  const scripts = asRecord(pkg?.["scripts"]);
  if (scripts) {
    for (const [name, rawCmd] of Object.entries(scripts)) {
      if (
        typeof rawCmd === "string" &&
        SCRIPT_TARGET_DIR_OVERRIDE_RE.test(rawCmd)
      ) {
        violations.push({
          rule: "cargo-hygiene",
          file: "package.json",
          message: `scripts.${name} で --target-dir または CARGO_TARGET_DIR によるビルド出力先の個別上書きは禁止されています`,
        });
      }
    }
  }

  if (!hasCargoManifest) return;

  const sharedTargetDir = resolveExternalSharedCargoTargetDir(
    rootDir,
    cargoHomeDir,
    env,
  );
  if (!sharedTargetDir) return;

  const rawEnvTarget = env["CARGO_TARGET_DIR"]?.trim();
  if (
    rawEnvTarget &&
    isPathInsideDir(path.resolve(rootDir, rawEnvTarget), rootDir)
  ) {
    violations.push({
      rule: "cargo-hygiene",
      file: ".",
      message: `CARGO_TARGET_DIR (${rawEnvTarget}) により共有ビルド出力先 (${sharedTargetDir}) がリポジトリ内フォルダへ上書きされています`,
    });
  }

  for (const relTarget of ["target", "src-tauri/target"]) {
    if (existsSync(path.join(rootDir, relTarget))) {
      violations.push({
        rule: "cargo-hygiene",
        file: relTarget,
        message: `共有ビルド出力先 (${sharedTargetDir}) が有効な環境で個別フォルダ "${relTarget}/" が生成されています（--target-dir 等での個別出力は禁止です。該当フォルダを削除してください）`,
      });
    }
  }
}

/** `checkCargoHygiene` の入力パラメータ */
export interface CargoHygieneParams {
  /** 検査対象リポジトリのルートディレクトリ */
  readonly rootDir: string;
  /** `package.json` のパース結果（存在しない場合は `null`） */
  readonly pkg: Record<string, unknown> | null;
  /** リポジトリの主ライセンス種別 */
  readonly primaryLicense: string | null;
  /** グローバル Cargo 設定ディレクトリ（既定: `CARGO_HOME` または `~/.cargo`） */
  readonly cargoHomeDir?: string;
  /** 環境変数マップ（既定: `process.env`） */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 違反格納先配列 */
  readonly violations: VerifyViolation[];
}

/**
 * `Cargo.toml` / `rustfmt.toml` / `clippy.toml` の厳格基準・公開クレート `missing_docs`・ 共有
 * `target-dir` 上書き禁止を検査する
 */
export function checkCargoHygiene(params: CargoHygieneParams): void {
  const {
    rootDir,
    pkg,
    primaryLicense,
    cargoHomeDir,
    env = process.env,
    violations,
  } = params;
  const candidates: Array<{ rel: string; isTauri: boolean }> = [
    { rel: "Cargo.toml", isTauri: false },
    { rel: "src-tauri/Cargo.toml", isTauri: true },
  ];
  const hasCargoManifest = candidates.some((c) =>
    existsSync(path.join(rootDir, c.rel)),
  );

  checkCargoTargetDirLock({
    rootDir,
    pkg,
    hasCargoManifest,
    cargoHomeDir,
    env,
    violations,
  });

  for (const item of candidates) {
    const absPath = path.join(rootDir, item.rel);
    if (!existsSync(absPath)) continue;

    const rawText = readFileSync(absPath, "utf8");
    const manifest = readTomlRecord(absPath);
    if (!manifest) {
      violations.push({
        rule: "cargo-hygiene",
        file: item.rel,
        message: "Cargo.toml の TOML 構文解析に失敗しました",
      });
      continue;
    }

    const pkgSec = asRecord(manifest["package"]);
    if (pkgSec) {
      if (pkgSec["edition"] !== "2024") {
        violations.push({
          rule: "cargo-hygiene",
          file: item.rel,
          message: '[package] edition は "2024" に統一してください',
        });
      }
      if (!isRustVersionAtLeast190(pkgSec["rust-version"])) {
        violations.push({
          rule: "cargo-hygiene",
          file: item.rel,
          message: '[package] rust-version には "1.90" 以上を明示してください',
        });
      }
      const mustDisablePublish =
        item.isTauri || primaryLicense === "UNLICENSED";
      if (mustDisablePublish && pkgSec["publish"] !== false) {
        violations.push({
          rule: "cargo-hygiene",
          file: item.rel,
          message:
            "非公開リポジトリおよび Tauri 内部クレートでは [package] publish = false を設定してください",
        });
      }
    }

    if (hasCargoDependency(manifest, "lazy_static")) {
      violations.push({
        rule: "cargo-hygiene",
        file: item.rel,
        message:
          "lazy_static クレートは禁止されています（std::sync::OnceLock / LazyLock を使用してください）",
      });
    }

    checkRustCompanionConfigs(
      rootDir,
      path.dirname(absPath),
      item.rel,
      violations,
    );

    const isPublicLibCrate =
      !item.isTauri &&
      primaryLicense !== "UNLICENSED" &&
      pkgSec !== null &&
      pkgSec["publish"] !== false;

    checkCargoLintsTable({
      manifest,
      rawText,
      relLabel: item.rel,
      requireMissingDocs: isPublicLibCrate,
      violations,
    });
  }
}

const FORBIDDEN_CSP_TOKENS: ReadonlySet<string> = new Set([
  "*",
  "http:",
  "https:",
  "ws:",
  "wss:",
  "'unsafe-eval'",
]);

function checkTauriCspString(
  csp: unknown,
  violations: VerifyViolation[],
): void {
  if (typeof csp !== "string" || csp.trim().length === 0) {
    violations.push({
      rule: "security-boundaries",
      file: "src-tauri/tauri.conf.json",
      message: "app.security.csp に最小権限の CSP 文字列を明示してください",
    });
    return;
  }

  for (const rawDir of csp.split(";")) {
    const tokens = rawDir
      .trim()
      .split(/\s+/)
      .filter((t) => t.length > 0);
    const name = (tokens[0] ?? "").toLowerCase();
    if (!name) continue;
    const values = tokens.slice(1).map((v) => v.toLowerCase());

    if (values.some((v) => FORBIDDEN_CSP_TOKENS.has(v))) {
      violations.push({
        rule: "security-boundaries",
        file: "src-tauri/tauri.conf.json",
        message: `CSP (${name}) に禁止された単独ワイルドカードまたは 'unsafe-eval' が含まれています`,
      });
      return;
    }
    if (
      (name === "script-src" || name === "default-src") &&
      values.includes("'unsafe-inline'")
    ) {
      violations.push({
        rule: "security-boundaries",
        file: "src-tauri/tauri.conf.json",
        message: `CSP (${name}) に 'unsafe-inline' は指定できません`,
      });
      return;
    }
  }
}

function checkPrivateTauriNoUpdater(
  rootDir: string,
  conf: Record<string, unknown> | null,
  pkg: Record<string, unknown> | null,
  violations: VerifyViolation[],
): void {
  if (asRecord(conf?.["plugins"])?.["updater"] !== undefined) {
    violations.push({
      rule: "security-boundaries",
      file: "src-tauri/tauri.conf.json",
      message:
        "非公開 (UNLICENSED) Tauri アプリでは plugins.updater を設定できません",
    });
  }
  if (asRecord(conf?.["bundle"])?.["createUpdaterArtifacts"] === true) {
    violations.push({
      rule: "security-boundaries",
      file: "src-tauri/tauri.conf.json",
      message:
        "非公開 (UNLICENSED) Tauri アプリでは bundle.createUpdaterArtifacts: true を設定できません",
    });
  }

  const hasJsUpdater = ["dependencies", "devDependencies"].some((sec) => {
    const bag = asRecord(pkg?.[sec]);
    return Boolean(bag && "@tauri-apps/plugin-updater" in bag);
  });
  if (hasJsUpdater) {
    violations.push({
      rule: "security-boundaries",
      file: "package.json",
      message:
        "非公開 (UNLICENSED) Tauri アプリでは @tauri-apps/plugin-updater を導入できません",
    });
  }

  const tauriCargo = readTomlRecord(
    path.join(rootDir, "src-tauri", "Cargo.toml"),
  );
  if (tauriCargo && hasCargoDependency(tauriCargo, "tauri-plugin-updater")) {
    violations.push({
      rule: "security-boundaries",
      file: "src-tauri/Cargo.toml",
      message:
        "非公開 (UNLICENSED) Tauri アプリでは tauri-plugin-updater を導入できません",
    });
  }
}

function checkTauriSecurityBoundaries(
  rootDir: string,
  pkg: Record<string, unknown> | null,
  isUnlicensed: boolean,
  violations: VerifyViolation[],
): void {
  const confPath = path.join(rootDir, "src-tauri", "tauri.conf.json");
  if (!existsSync(confPath)) return;

  const conf = readJsoncRecord(confPath);
  const security = asRecord(asRecord(conf?.["app"])?.["security"]);
  checkTauriCspString(security?.["csp"], violations);

  if (isUnlicensed) {
    checkPrivateTauriNoUpdater(rootDir, conf, pkg, violations);
  }
}

const MAX_ARTIFACT_RETENTION_DAYS = 14;
const MAX_PAGES_ROUTES_RULES = 100;
const MAX_PAGES_ROUTE_RULE_LENGTH = 100;

function checkUploadArtifactRetention(
  content: string,
  rel: string,
  violations: VerifyViolation[],
): void {
  const stepBlocks = content.split(/\n\s*-\s+(?:name|uses):/);
  for (const block of stepBlocks) {
    if (!/\bactions\/upload-artifact@/i.test(block)) continue;
    const match = /\bretention-days:\s*(\d+)\b/.exec(block);
    const days = match?.[1] ? Number(match[1]) : NaN;
    if (
      !Number.isInteger(days) ||
      days < 1 ||
      days > MAX_ARTIFACT_RETENTION_DAYS
    ) {
      violations.push({
        rule: "security-boundaries",
        file: rel,
        message: `actions/upload-artifact を使用する場合は 500MB 共有ストレージ保護のため短い retention-days（1〜${MAX_ARTIFACT_RETENTION_DAYS} 日以内）を明示してください`,
      });
      return;
    }
  }
}

function checkWorkflowFilesBoundaries(
  rootDir: string,
  isUnlicensed: boolean,
  violations: VerifyViolation[],
): void {
  const wfDir = path.join(rootDir, ".github", "workflows");
  if (!existsSync(wfDir) || !statSync(wfDir).isDirectory()) return;

  for (const entry of readdirSync(wfDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:yml|yaml)$/i.test(entry.name)) continue;
    const rel = `.github/workflows/${entry.name}`;
    const content = readFileSync(path.join(wfDir, entry.name), "utf8");

    if (/\bbun\s+-e\b/.test(content)) {
      violations.push({
        rule: "security-boundaries",
        file: rel,
        message:
          'CI ワークフロー内での "bun -e" インラインスクリプトは禁止されています（ank-check / ank-verify へ集約してください）',
      });
    }
    if (/@ankred\/toolkit-dev@latest\b/.test(content)) {
      violations.push({
        rule: "security-boundaries",
        file: rel,
        message:
          '"@ankred/toolkit-dev@latest" ではなくロックファイル管理下の "@ankred/toolkit-dev" を実行してください',
      });
    }
    checkUploadArtifactRetention(content, rel, violations);
    if (isUnlicensed) {
      const blocks = content.split(/\n\s*-\s+name:/);
      for (const block of blocks) {
        if (
          /\b(?:toolkit-dev(?:@[^\s"']+)?|ank-dev)\s+ci-release\b|\bank-ci-release\b/.test(
            block,
          ) &&
          !/--publish-crates-only\b/.test(block) &&
          !/--require-private\b/.test(block)
        ) {
          violations.push({
            rule: "security-boundaries",
            file: rel,
            message:
              "非公開 (UNLICENSED) リポジトリの ci-release 呼び出しにはすべて --require-private を付与してください",
          });
          break;
        }
      }
    }
  }
}

function hasPagesFunctionSourceFiles(dirPath: string): boolean {
  if (!existsSync(dirPath) || !statSync(dirPath).isDirectory()) return false;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (hasPagesFunctionSourceFiles(full)) return true;
    } else if (entry.isFile() && /\.(?:[cm]?[jt]s)$/i.test(entry.name)) {
      return true;
    }
  }
  return false;
}

function isValidPagesRouteRuleList(
  value: unknown,
  requireNonEmpty: boolean,
): value is string[] {
  if (!Array.isArray(value)) return false;
  if (requireNonEmpty && value.length === 0) return false;
  return value.every(
    (item) =>
      typeof item === "string" &&
      item.startsWith("/") &&
      item.length <= MAX_PAGES_ROUTE_RULE_LENGTH,
  );
}

function checkPagesFunctionsRoutes(
  rootDir: string,
  violations: VerifyViolation[],
): void {
  if (!hasPagesFunctionSourceFiles(path.join(rootDir, "functions"))) return;

  const routesRel = "public/_routes.json";
  const routesAbs = path.join(rootDir, routesRel);
  if (!existsSync(routesAbs)) {
    violations.push({
      rule: "security-boundaries",
      file: routesRel,
      message:
        'Pages Functions ("functions/") を使用する場合は "public/_routes.json" を配置し、Functions 起動パスを明示制限してください',
    });
    return;
  }

  const parsed = readJsoncRecord(routesAbs);
  const inc = parsed?.["include"];
  const exc = parsed?.["exclude"];
  if (
    parsed?.["version"] !== 1 ||
    !isValidPagesRouteRuleList(inc, true) ||
    !isValidPagesRouteRuleList(exc, false) ||
    inc.length + exc.length > MAX_PAGES_ROUTES_RULES
  ) {
    violations.push({
      rule: "security-boundaries",
      file: routesRel,
      message: `public/_routes.json は version: 1・"/" 始まりの include（1件以上）/ exclude 配列（合計 ${MAX_PAGES_ROUTES_RULES} 件以内）で定義してください`,
    });
    return;
  }

  if (inc.includes("/*") && exc.length === 0) {
    violations.push({
      rule: "security-boundaries",
      file: routesRel,
      message:
        'public/_routes.json で include に "/*" を指定する場合は、静的バンドル（"/assets/*" 等）を exclude に追加して不要な Functions 実行を除外してください',
    });
  }
}

function checkWranglerBoundaries(
  rootDir: string,
  violations: VerifyViolation[],
): void {
  checkPagesFunctionsRoutes(rootDir, violations);

  const candidates = [
    "wrangler.toml",
    "wrangler.json",
    "wrangler.jsonc",
    "cloudflare/wrangler.toml",
    "cloudflare/wrangler.json",
    "cloudflare/wrangler.jsonc",
  ];

  for (const rel of candidates) {
    const abs = path.join(rootDir, rel);
    if (!existsSync(abs)) continue;
    const cfg = rel.endsWith(".toml")
      ? readTomlRecord(abs)
      : readJsoncRecord(abs);
    if (!cfg) {
      violations.push({
        rule: "security-boundaries",
        file: rel,
        message: `${rel} の構文解析に失敗しました`,
      });
      continue;
    }

    if ("pages_build_output_dir" in cfg) {
      const outDir = cfg["pages_build_output_dir"];
      if (typeof outDir !== "string" || outDir.trim().length === 0) {
        violations.push({
          rule: "security-boundaries",
          file: rel,
          message:
            'Cloudflare Pages 設定には pages_build_output_dir（例: "./dist"）を明記してください',
        });
      }
    } else if ("main" in cfg || "assets" in cfg) {
      if (cfg["workers_dev"] !== false) {
        violations.push({
          rule: "security-boundaries",
          file: rel,
          message:
            "Cloudflare Workers 設定には workers_dev = false を明記してください",
        });
      }
      const assets = asRecord(cfg["assets"]);
      if ("main" in cfg && assets?.["run_worker_first"] === true) {
        violations.push({
          rule: "security-boundaries",
          file: rel,
          message:
            "Workers Static Assets と main Worker を併用する場合、assets.run_worker_first = true（全静的アセットでの Worker 起動）は禁止です。対象パス配列のみを指定してください",
        });
      }
    }
  }
}

function stripMarkdownCodeSpans(md: string): string {
  return md.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]+`/g, "");
}

function checkPublicMarkdownHandlerLinks(
  rootDir: string,
  primaryLicense: string | null,
  violations: VerifyViolation[],
): void {
  if (primaryLicense !== "GPL-3.0-only" && primaryLicense !== "MPL-2.0") {
    return;
  }
  const mdTargets = ["AGENTS.md", "README.md"];
  const readmeDir = path.join(rootDir, "README");
  if (existsSync(readmeDir) && statSync(readmeDir).isDirectory()) {
    for (const entry of readdirSync(readmeDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".md")) {
        mdTargets.push(`README/${entry.name}`);
      }
    }
  }

  for (const rel of mdTargets) {
    const abs = path.join(rootDir, rel);
    if (!existsSync(abs)) continue;
    const stripped = stripMarkdownCodeSpans(readFileSync(abs, "utf8"));
    if (/\]\(\s*(?:\.\.\/|\.\/)?ankred-handler-one\//.test(stripped)) {
      violations.push({
        rule: "security-boundaries",
        file: rel,
        message:
          "公開リポジトリの文書から ../ankred-handler-one/ を Markdown リンクにしないでください（インラインコード表記を使用してください）",
      });
    }
  }
}

/** Tauri CSP・非公開隔離・CI ワークフロー・Cloudflare・公開文書リンク境界を検査する */
export function checkSecurityBoundaries(
  rootDir: string,
  pkg: Record<string, unknown> | null,
  primaryLicense: string | null,
  violations: VerifyViolation[],
): void {
  const isUnlicensed = primaryLicense === "UNLICENSED";
  checkTauriSecurityBoundaries(rootDir, pkg, isUnlicensed, violations);
  checkWorkflowFilesBoundaries(rootDir, isUnlicensed, violations);
  checkWranglerBoundaries(rootDir, violations);
  checkPublicMarkdownHandlerLinks(rootDir, primaryLicense, violations);
}

function listTrackedOrWorktreeFiles(rootDir: string): string[] {
  if (existsSync(path.join(rootDir, ".git"))) {
    const proc = Bun.spawnSync(
      ["git", "-c", "core.quotePath=false", "ls-files", "-z", "--"],
      { cwd: rootDir, stdout: "pipe", stderr: "pipe" },
    );
    if (proc.exitCode === 0) {
      return new TextDecoder()
        .decode(proc.stdout)
        .split("\0")
        .map((s) => toPosixPath(s.trim()))
        .filter((s) => s.length > 0);
    }
  }
  return walkRepositoryFiles(rootDir);
}

/** Git 追跡・ステージング済みファイルへの機密パス・`*.local.json`・秘密鍵／トークン混入を検査する */
export function checkSecretHygiene(
  rootDir: string,
  ignorePaths: readonly string[],
  violations: VerifyViolation[],
): void {
  for (const rel of listTrackedOrWorktreeFiles(rootDir)) {
    if (isIgnoredRelativePath(rel, ignorePaths)) continue;
    if (isForbiddenSecretPath(rel) || /\.local\.json$/i.test(rel)) {
      violations.push({
        rule: "secret-hygiene",
        file: rel,
        message: `機密ファイルまたはローカル設定ファイル "${rel}" がリポジトリに含まれています`,
      });
      continue;
    }

    const ext = path.posix.extname(rel).toLowerCase();
    if (BINARY_SCAN_SKIP_EXTS.has(ext)) continue;

    const abs = path.join(rootDir, rel);
    if (!existsSync(abs)) continue;
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size === 0 || st.size > MAX_SECRET_SCAN_BYTES) {
      continue;
    }

    const content = readFileSync(abs, "utf8");
    if (content.includes("\u0000")) continue;

    if (containsPrivateKeyMaterial(content)) {
      violations.push({
        rule: "secret-hygiene",
        file: rel,
        message:
          "ファイル内に秘密鍵マテリアル（PEM / OpenSSH / age 秘密鍵）が検出されました",
      });
      continue;
    }

    if (rel.startsWith("tests/")) continue;
    const tokenReason = findSecretMaterialReason(content);
    if (tokenReason) {
      violations.push({
        rule: "secret-hygiene",
        file: rel,
        message: `ファイル内に秘密トークン（${tokenReason}）が検出されました`,
      });
    }
  }
}

function runGitText(rootDir: string, args: string[]): string | null {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd: rootDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) return null;
  return new TextDecoder().decode(proc.stdout).trim();
}

/** `lts/v*` ブランチでの `#prime` 依存残留および `prime` 未マージ新規コミットの 5 プレフィックス形式を検査する */
export function checkGitHygiene(
  rootDir: string,
  violations: VerifyViolation[],
): void {
  if (!existsSync(path.join(rootDir, ".git"))) return;

  const branch = runGitText(rootDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch?.startsWith("lts/v")) {
    for (const dep of findPrimeBranchDependencies(rootDir)) {
      violations.push({
        rule: "git-hygiene",
        file: dep.startsWith("package.json") ? "package.json" : "Cargo.toml",
        message: `LTS ブランチ (${branch}) では #prime 追従依存を残せません: ${dep}`,
      });
    }
  }

  const baseRef =
    runGitText(rootDir, [
      "rev-parse",
      "--verify",
      "--quiet",
      "refs/remotes/origin/prime^{commit}",
    ]) ??
    runGitText(rootDir, [
      "rev-parse",
      "--verify",
      "--quiet",
      "refs/heads/prime^{commit}",
    ]);
  if (!baseRef) return;

  const logOut = runGitText(rootDir, [
    "log",
    "--no-merges",
    "--format=%h%x1f%s",
    "--end-of-options",
    `${baseRef}..HEAD`,
    "--",
  ]);
  if (!logOut) return;

  for (const line of logOut.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [hash, ...rest] = trimmed.split("\x1f");
    const subject = rest.join("\x1f");
    if (hash && subject && !COMMIT_PREFIX_RE.test(subject)) {
      violations.push({
        rule: "git-hygiene",
        file: ".",
        message: `未マージコミット ${hash} ("${subject}") が 5 プレフィックス規約 (Add: / Change: / Fix: / Remove: / Dev: ) に従っていません`,
      });
    }
  }
}
