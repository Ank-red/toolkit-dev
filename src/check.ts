#!/usr/bin/env bun
/**
 * 統合検証ゲート (`ank-check`) および統合フォーマッタ (`ank-fmt`) エンジン
 * (`@ankred/toolkit-dev/check`)
 *
 * リポジトリの技術スタック（Bun / TypeScript / Svelte / Astro / Tauri / Rust）を自動判定し、 `&&`
 * 連結や `bun -e` インラインスクリプトを一切使わずに単一コマンドで検証・整形を完結させる。
 */

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  generateArchitectureMarkdown,
  isExcludedScanDir,
} from "./architecture.ts";
import { parseCliArgs } from "./cliArgs.ts";
import { loadToolkitDevConfig } from "./config.ts";
import { sortRepositoryConfigs } from "./configSort.ts";
import { sortRepositoryCss } from "./cssSort.ts";
import {
  buildBunLintConfig,
  resolveBunLintIgnorePatterns,
  resolvePublicEntrySourceFiles,
} from "./lintConfig.ts";
import type { CommandRunner } from "./processRunner.ts";
import { defaultRunCommand } from "./processRunner.ts";
import { verifyRepository } from "./verify.ts";

/** `runCheck` の実行オプション */
export interface RunCheckOptions {
  /** 対象リポジトリのルートディレクトリ（既定: カレント） */
  readonly dir?: string;
  /** `bun lint` をスキップするか */
  readonly skipLint?: boolean;
  /** `knip` をスキップするか */
  readonly skipKnip?: boolean;
  /** `ank-verify` をスキップするか */
  readonly skipVerify?: boolean;
  /** `bun fmt --check` をスキップするか */
  readonly skipFormat?: boolean;
  /** 設定・CSS プロパティ順序チェックをスキップするか */
  readonly skipSort?: boolean;
  /** `cargo fmt` / `cargo clippy` をスキップするか */
  readonly skipRust?: boolean;
  /** `README/ARCHITECTURE.md` の差分検査をスキップするか */
  readonly skipArchitecture?: boolean;
  /** 外部コマンド実行関数（テスト DI 用） */
  readonly runCommand?: CommandRunner;
}

/** `runCheck` の実行結果 */
export interface RunCheckResult {
  /** 検証対象リポジトリの絶対パス */
  readonly rootDir: string;
  /** 実行された検証ステップ名の一覧 */
  readonly executedSteps: string[];
}

/** `runFmt` の実行オプション */
export interface RunFmtOptions {
  /** 対象リポジトリのルートディレクトリ（既定: カレント） */
  readonly dir?: string;
  /** `build:exports` の実行をスキップするか */
  readonly skipExports?: boolean;
  /** 設定・CSS プロパティ自動ソートをスキップするか */
  readonly skipSort?: boolean;
  /** `README/ARCHITECTURE.md` の再生成をスキップするか */
  readonly skipArchitecture?: boolean;
  /** `cargo fmt` をスキップするか */
  readonly skipRust?: boolean;
  /** 外部コマンド実行関数（テスト DI 用） */
  readonly runCommand?: CommandRunner;
}

/** `runFmt` の実行結果 */
export interface RunFmtResult {
  /** 対象リポジトリの絶対パス */
  readonly rootDir: string;
  /** 実行された整形ステップ名の一覧 */
  readonly executedSteps: string[];
}

const LINTABLE_EXT_RE = /\.(?:[cm]?[jt]sx?)$/i;

function readPackageJson(rootDir: string): Record<string, unknown> | null {
  const pkgPath = path.join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function hasPackageDependency(
  pkg: Record<string, unknown> | null,
  depName: string,
): boolean {
  if (!pkg) return false;
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    const bag = pkg[field];
    if (bag && typeof bag === "object" && depName in bag) {
      return true;
    }
  }
  return false;
}

function getPackageScript(
  pkg: Record<string, unknown> | null,
  scriptName: string,
): string | null {
  const scripts = pkg?.["scripts"];
  if (!scripts || typeof scripts !== "object") return null;
  const val = (scripts as Record<string, unknown>)[scriptName];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

const DEFAULT_SVELTE_COMPILER_WARNINGS =
  "class_directive_deprecated:ignore,const_tag_deprecated:ignore";

function extractCompilerWarningsFromCheckScript(
  pkg: Record<string, unknown> | null,
): string | undefined {
  for (const scriptName of ["check", "check:svelte"]) {
    const script = getPackageScript(pkg, scriptName);
    if (!script) continue;
    const match = /--compiler-warnings\s+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(
      script,
    );
    const value = match?.[1] ?? match?.[2] ?? match?.[3];
    if (value !== undefined) return value;
  }
  return undefined;
}

function hasLintableJsTsFiles(rootDir: string, currentDir = rootDir): boolean {
  if (!existsSync(currentDir) || !statSync(currentDir).isDirectory()) {
    return false;
  }
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (isExcludedScanDir(entry.name)) continue;
    const abs = path.join(currentDir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (hasLintableJsTsFiles(rootDir, abs)) return true;
      continue;
    }
    if (entry.isFile() && LINTABLE_EXT_RE.test(entry.name)) {
      return true;
    }
  }
  return false;
}

function detectCargoManifests(rootDir: string): string[] {
  const manifests: string[] = [];
  if (existsSync(path.join(rootDir, "Cargo.toml"))) {
    manifests.push("Cargo.toml");
  }
  if (existsSync(path.join(rootDir, "src-tauri", "Cargo.toml"))) {
    manifests.push("src-tauri/Cargo.toml");
  }
  return manifests;
}

function executeStepCommand(
  runner: CommandRunner,
  rootDir: string,
  stepName: string,
  cmd: string[],
): void {
  const res = runner(cmd, { cwd: rootDir });
  if (res.exitCode !== 0) {
    const out = [res.stdout.trim(), res.stderr.trim()]
      .filter((s) => s.length > 0)
      .join("\n");
    throw new Error(
      `[${stepName}] 失敗 (exit ${res.exitCode})${out ? `:\n${out}` : ""}`,
    );
  }
}

interface StepExecutionContext {
  runner: CommandRunner;
  rootDir: string;
  pkg: Record<string, unknown> | null;
  executedSteps: string[];
}

function runSvelteAndTsChecks(
  ctx: StepExecutionContext,
  checkCfg: ReturnType<typeof loadToolkitDevConfig>["check"],
): void {
  const { runner, rootDir, pkg, executedSteps } = ctx;
  if (hasPackageDependency(pkg, "@astrojs/check")) {
    executedSteps.push("astro-check");
    executeStepCommand(runner, rootDir, "astro-check", [
      "bun",
      "--bun",
      "astro",
      "check",
    ]);
  }

  if (hasPackageDependency(pkg, "svelte-check")) {
    rmSync(path.join(rootDir, ".svelte-check"), {
      recursive: true,
      force: true,
    });
    const useTsgo =
      checkCfg?.tsgo ?? hasPackageDependency(pkg, "@typescript/native");
    const warnings =
      checkCfg?.svelteCompilerWarnings ??
      extractCompilerWarningsFromCheckScript(pkg) ??
      DEFAULT_SVELTE_COMPILER_WARNINGS;
    const args = [
      "bun",
      "--bun",
      "svelte-check",
      "--tsconfig",
      "./tsconfig.json",
    ];
    if (useTsgo) args.push("--tsgo");
    args.push("--fail-on-warnings");
    if (warnings.length > 0) {
      args.push("--compiler-warnings", warnings);
    }
    executedSteps.push("svelte-check");
    executeStepCommand(runner, rootDir, "svelte-check", args);
  }

  if (existsSync(path.join(rootDir, "tsconfig.json"))) {
    executedSteps.push("bun-check");
    executeStepCommand(runner, rootDir, "bun-check", [
      "bun",
      "check",
      "--no-script",
    ]);
  }
}

function runBunNativeLint(
  ctx: StepExecutionContext,
  lintCfg: ReturnType<typeof loadToolkitDevConfig>["lint"],
): void {
  const { runner, rootDir, pkg, executedSteps } = ctx;
  if (!hasLintableJsTsFiles(rootDir)) return;

  const publicEntryFiles = resolvePublicEntrySourceFiles(rootDir, pkg);
  const configObj = buildBunLintConfig({
    lint: lintCfg,
    publicEntryFiles,
  });
  const ignorePatterns = resolveBunLintIgnorePatterns(lintCfg);

  const tempDir = mkdtempSync(path.join(tmpdir(), "ank-bun-lint-"));
  const tempConfigPath = path.join(tempDir, "oxlint.json");
  try {
    writeFileSync(tempConfigPath, JSON.stringify(configObj, null, 2), "utf8");
    const args = [
      "bun",
      "lint",
      "--no-script",
      "-c",
      tempConfigPath,
      "--type-aware",
      "--deny-warnings",
      "--format=agent",
      ...ignorePatterns.map((p) => `--ignore-pattern=${p}`),
    ];
    executedSteps.push("bun-lint");
    executeStepCommand(runner, rootDir, "bun-lint", args);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function runRustVerification(
  runner: CommandRunner,
  rootDir: string,
  executedSteps: string[],
): void {
  for (const manifestRel of detectCargoManifests(rootDir)) {
    const manifestPath = path.join(rootDir, manifestRel);
    executedSteps.push(`cargo-fmt:${manifestRel}`);
    executeStepCommand(runner, rootDir, `cargo fmt (${manifestRel})`, [
      "cargo",
      "fmt",
      "--manifest-path",
      manifestPath,
      "--all",
      "--",
      "--check",
    ]);

    executedSteps.push(`cargo-clippy:${manifestRel}`);
    executeStepCommand(runner, rootDir, `cargo clippy (${manifestRel})`, [
      "cargo",
      "clippy",
      "--manifest-path",
      manifestPath,
      "--all-targets",
      "--",
      "-D",
      "warnings",
    ]);
  }
}

function resolveExportsSyncScript(rootDir: string): string | null {
  if (existsSync(path.join(rootDir, "src", "buildExports.ts"))) {
    return "./src/buildExports.ts";
  }
  const scriptsBuildPath = path.join(rootDir, "scripts", "buildExports.ts");
  if (
    existsSync(scriptsBuildPath) &&
    readFileSync(scriptsBuildPath, "utf8").includes("--check")
  ) {
    return "./scripts/buildExports.ts";
  }
  return null;
}

function runExportsSyncIfPresent(ctx: StepExecutionContext): void {
  const { runner, rootDir, pkg, executedSteps } = ctx;
  if (!getPackageScript(pkg, "build:exports")) return;
  const scriptRel = resolveExportsSyncScript(rootDir);
  if (!scriptRel) return;

  executedSteps.push("exports-sync");
  executeStepCommand(runner, rootDir, "exports-sync", [
    "bun",
    "run",
    scriptRel,
    "--check",
  ]);
}

function runRepositoryHygieneVerify(
  rootDir: string,
  skipArchitecture: boolean | undefined,
  executedSteps: string[],
): void {
  executedSteps.push("ank-verify");
  const verifyRes = verifyRepository({
    dir: rootDir,
    skipArchitecture,
  });
  if (verifyRes.violations.length > 0) {
    const lines = verifyRes.violations.map(
      (v) => `  - [${v.rule}] ${v.file}: ${v.message}`,
    );
    throw new Error(
      `[ank-verify] 規約違反が ${verifyRes.violations.length} 件検出されました:\n${lines.join("\n")}`,
    );
  }
}

function resolveCheckSkipFlags(
  options: RunCheckOptions,
  checkCfg: ReturnType<typeof loadToolkitDevConfig>["check"],
): {
  skipLint: boolean;
  skipKnip: boolean;
  skipFormat: boolean;
  skipSort: boolean;
  skipVerify: boolean;
  skipRust: boolean;
} {
  return {
    skipLint: Boolean(options.skipLint ?? checkCfg?.skipLint),
    skipKnip: Boolean(options.skipKnip ?? checkCfg?.skipKnip),
    skipFormat: Boolean(options.skipFormat ?? checkCfg?.skipFormat),
    skipSort: Boolean(options.skipSort ?? checkCfg?.skipSort),
    skipVerify: Boolean(options.skipVerify ?? checkCfg?.skipVerify),
    skipRust: Boolean(options.skipRust ?? checkCfg?.skipRust),
  };
}

function runSortVerification(
  rootDir: string,
  ignorePaths: readonly string[] | undefined,
  executedSteps: string[],
): void {
  executedSteps.push("sort-check");
  const configRes = sortRepositoryConfigs({ dir: rootDir, check: true });
  const cssRes = sortRepositoryCss({
    dir: rootDir,
    check: true,
    ignorePaths,
  });
  const unsorted = [...configRes.changedFiles, ...cssRes.changedFiles];
  if (unsorted.length > 0) {
    throw new Error(
      `[sort-check] 設定キーまたは CSS プロパティが未整列のファイルが ${unsorted.length} 件あります（ank-fmt を実行してください）:\n${unsorted.map((f) => `  - ${f}`).join("\n")}`,
    );
  }
}

/** 読み取り専用の統合検証ゲートを実行する (`ank-check` / `ank-dev check`) */
export function runCheck(options: RunCheckOptions = {}): RunCheckResult {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const runner = options.runCommand ?? defaultRunCommand;
  const config = loadToolkitDevConfig(rootDir);
  const checkCfg = config.check;
  const pkg = readPackageJson(rootDir);
  const executedSteps: string[] = [];
  const skips = resolveCheckSkipFlags(options, checkCfg);

  const stepCtx: StepExecutionContext = {
    runner,
    rootDir,
    pkg,
    executedSteps,
  };
  runExportsSyncIfPresent(stepCtx);
  runSvelteAndTsChecks(stepCtx, checkCfg);

  if (!skips.skipLint) {
    runBunNativeLint(stepCtx, config.lint);
  }

  if (!skips.skipKnip && hasPackageDependency(pkg, "knip")) {
    executedSteps.push("knip");
    executeStepCommand(runner, rootDir, "knip", ["bunx", "knip"]);
  }

  if (!skips.skipFormat && !skips.skipSort) {
    runSortVerification(rootDir, config.verify?.ignorePaths, executedSteps);
  }

  if (!skips.skipFormat && pkg !== null) {
    executedSteps.push("bun-fmt-check");
    executeStepCommand(runner, rootDir, "bun-fmt-check", [
      "bun",
      "fmt",
      "--no-script",
      "--check",
    ]);
  }

  if (!skips.skipVerify) {
    runRepositoryHygieneVerify(
      rootDir,
      options.skipArchitecture,
      executedSteps,
    );
  }

  if (!skips.skipRust) {
    runRustVerification(runner, rootDir, executedSteps);
  }

  return { rootDir, executedSteps };
}

/** 書き込みモードの統合整形・同期を実行する (`ank-fmt` / `ank-dev fmt`) */
export function runFmt(options: RunFmtOptions = {}): RunFmtResult {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const runner = options.runCommand ?? defaultRunCommand;
  const config = loadToolkitDevConfig(rootDir);
  const pkg = readPackageJson(rootDir);
  const executedSteps: string[] = [];
  const skipSort = Boolean(options.skipSort ?? config.check?.skipSort);

  if (!skipSort) {
    executedSteps.push("sort");
    sortRepositoryConfigs({ dir: rootDir, check: false });
    sortRepositoryCss({
      dir: rootDir,
      check: false,
      ignorePaths: config.verify?.ignorePaths,
    });
  }

  if (pkg !== null) {
    executedSteps.push("bun-fmt");
    executeStepCommand(runner, rootDir, "bun-fmt", [
      "bun",
      "fmt",
      "--no-script",
    ]);
  }

  if (!options.skipExports && getPackageScript(pkg, "build:exports")) {
    executedSteps.push("build:exports");
    executeStepCommand(runner, rootDir, "build:exports", [
      "bun",
      "run",
      "build:exports",
    ]);
  }

  if (!options.skipRust) {
    for (const manifestRel of detectCargoManifests(rootDir)) {
      executedSteps.push(`cargo-fmt:${manifestRel}`);
      executeStepCommand(runner, rootDir, `cargo fmt (${manifestRel})`, [
        "cargo",
        "fmt",
        "--manifest-path",
        path.join(rootDir, manifestRel),
        "--all",
      ]);
    }
  }

  if (
    !options.skipArchitecture &&
    existsSync(path.join(rootDir, "README", "ARCHITECTURE.md"))
  ) {
    executedSteps.push("ank-architecture");
    generateArchitectureMarkdown({ dir: rootDir });
  }

  return { rootDir, executedSteps };
}

/** `ank-check` / `ank-dev check` CLI エントリポイント */
export function runCheckCli(argv: string[]): void {
  const parsed = parseCliArgs(argv, {
    booleanFlags: [
      "--skip-lint",
      "--skip-knip",
      "--skip-verify",
      "--skip-format",
      "--skip-sort",
      "--skip-rust",
      "--skip-architecture",
      "--help",
      "-h",
    ],
    valueFlags: ["--dir"],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方:",
        "  ank-check [dir] [--dir <path>] [--skip-lint] [--skip-knip] [--skip-verify] [--skip-format] [--skip-sort] [--skip-rust] [--skip-architecture]",
        "",
        "対象リポジトリの技術スタックを自動判定し、読み取り専用の統合検証ゲートを一括実行します。",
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
  const result = runCheck({
    dir,
    skipLint: parsed.flags.has("--skip-lint") ? true : undefined,
    skipKnip: parsed.flags.has("--skip-knip") ? true : undefined,
    skipVerify: parsed.flags.has("--skip-verify") ? true : undefined,
    skipFormat: parsed.flags.has("--skip-format") ? true : undefined,
    skipSort: parsed.flags.has("--skip-sort") ? true : undefined,
    skipRust: parsed.flags.has("--skip-rust") ? true : undefined,
    skipArchitecture: parsed.flags.has("--skip-architecture"),
  });

  console.log(
    `[ank-check] 合格: ${result.rootDir} (${result.executedSteps.join(" -> ")})`,
  );
}

/** `ank-fmt` / `ank-dev fmt` CLI エントリポイント */
export function runFmtCli(argv: string[]): void {
  const parsed = parseCliArgs(argv, {
    booleanFlags: [
      "--skip-exports",
      "--skip-sort",
      "--skip-architecture",
      "--skip-rust",
      "--help",
      "-h",
    ],
    valueFlags: ["--dir"],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方:",
        "  ank-fmt [dir] [--dir <path>] [--skip-exports] [--skip-sort] [--skip-architecture] [--skip-rust]",
        "",
        "対象リポジトリの公開成果物同期・コード整形・ARCHITECTURE.md 更新を一括実行します。",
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
  const result = runFmt({
    dir,
    skipExports: parsed.flags.has("--skip-exports"),
    skipSort: parsed.flags.has("--skip-sort") ? true : undefined,
    skipArchitecture: parsed.flags.has("--skip-architecture"),
    skipRust: parsed.flags.has("--skip-rust"),
  });

  console.log(
    `[ank-fmt] 完了: ${result.rootDir} (${result.executedSteps.join(" -> ")})`,
  );
}

if (import.meta.main) {
  try {
    runCheckCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[ank-check][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
