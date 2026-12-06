#!/usr/bin/env bun
/**
 * ANKRED 共通 SemVer リリース自動化ツール (`ank-release`)
 *
 * 使い方:
 *   ank-release <major|minor|patch|pre|release> [--pre-tag <tag>] [--dry-run] [--skip-check] [--no-push] [--cwd <dir>]
 *
 * 機能:
 *   1. 未コミット変更の巻き込みを防ぐクリーンツリー検査
 *   2. プロジェクト構成（Bun / Tauri / Pure Rust）に応じた事前検証ゲート自動実行
 *   3. package.json / src-tauri/tauri.conf.json / src-tauri/Cargo.toml / Cargo.toml / Cargo.lock の一括同期
 *   4. 既存タグ重複チェック・Tauri Updater pubkey 未設定警告・注釈付きタグ作成＆push
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateChangelogFile } from "./changelog.ts";
import { loadToolkitDevConfig, type ReleaseConfig } from "./config.ts";

/** サポートするリリースサブコマンド */
export type BumpCommand = "major" | "minor" | "patch" | "pre" | "release";

/** パース済み SemVer 構造 */
export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  preTag: string | null;
  preNum: number | null;
}

/** プロジェクト内で検出されたバージョン管理対象ファイル */
export interface DetectedVersionTargets {
  packageJsonPath: string | null;
  tauriConfPath: string | null;
  cargoTomlPath: string | null;
  cargoDir: string | null;
  crateName: string | null;
  isTauriProject: boolean;
}

/** リリース実行オプション */
export interface ReleaseOptions {
  command: BumpCommand;
  cwd: string;
  preTag?: string;
  dryRun: boolean;
  skipCheck: boolean;
  noPush: boolean;
}

const VALID_COMMANDS: readonly BumpCommand[] = [
  "major",
  "minor",
  "patch",
  "pre",
  "release",
];

function runCmd(
  cmd: string[],
  options: { cwd: string; capture?: boolean },
): string {
  const proc = Bun.spawnSync(cmd, {
    cwd: options.cwd,
    stdout: options.capture ? "pipe" : "inherit",
    stderr: options.capture ? "pipe" : "inherit",
  });
  if (proc.exitCode !== 0) {
    const stderr = options.capture
      ? new TextDecoder().decode(proc.stderr).trim()
      : "";
    throw new Error(
      `コマンド実行に失敗しました (${cmd.join(" ")})${stderr ? `: ${stderr}` : ""}`,
    );
  }
  return options.capture ? new TextDecoder().decode(proc.stdout).trim() : "";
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
 * 現在バージョンとコマンドから次の SemVer バージョンを算出する
 *
 * - `major` / `minor`: 常に該当桁を繰り上げる（プレリリースからの昇格時も繰り上げ）
 * - `patch`: プレリリース版なら安定版（`X.Y.Z`）へ昇格、安定版ならパッチ桁を +1
 * - `pre`: プレリリース中かつ同タグなら番号を +1、別タグ指定なら `<tag>.1` へ切替、安定版なら次パッチの `-<tag>.1`
 * - `release`: バージョンを変更せず現在値を返す
 */
export function computeNextVersion(
  current: string,
  command: BumpCommand,
  preTagOverride?: string,
): string {
  const v = parseSemver(current);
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
        if (preTagOverride && preTagOverride !== v.preTag) {
          return `${v.major}.${v.minor}.${v.patch}-${preTagOverride}.1`;
        }
        return `${v.major}.${v.minor}.${v.patch}-${v.preTag}.${v.preNum + 1}`;
      }
      const tag = preTagOverride || "pre";
      return `${v.major}.${v.minor}.${v.patch + 1}-${tag}.1`;
    }
    case "release":
      return current;
  }
}

/**
 * Cargo.toml の `[package]` セクションから指定キー（`name` / `version`）を読み取る
 */
export function readCargoPackageField(
  cargoTomlContent: string,
  field: "name" | "version",
): string | null {
  const lines = cargoTomlContent.split(/\r?\n/);
  let inPackageSection = false;
  const pattern = new RegExp(`^${field}\\s*=\\s*"([^"]+)"`);

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inPackageSection = trimmed === "[package]";
      continue;
    }
    if (inPackageSection) {
      const m = pattern.exec(trimmed);
      if (m?.[1]) return m[1];
    }
  }
  return null;
}

/**
 * Cargo.toml の `[package]` セクション内 `version` 行を書き換えた文字列を返す
 */
export function replaceCargoTomlVersion(
  cargoTomlContent: string,
  nextVersion: string,
): string {
  const lines = cargoTomlContent.split(/\r?\n/);
  let inPackageSection = false;
  let replaced = false;

  const updatedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inPackageSection = trimmed === "[package]";
      return line;
    }
    if (
      inPackageSection &&
      !replaced &&
      /^version\s*=\s*"[^"]+"/.test(trimmed)
    ) {
      replaced = true;
      return `version = "${nextVersion}"`;
    }
    return line;
  });

  if (!replaced) {
    throw new Error("Cargo.toml の [package] version 行が見つかりません");
  }
  const eol = cargoTomlContent.includes("\r\n") ? "\r\n" : "\n";
  return updatedLines.join(eol);
}

function findJsonStringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') {
      return i + 1;
    }
    i++;
  }
  throw new Error("JSON 文字列リテラルが閉じられていません");
}

function skipWhitespace(text: string, start: number): number {
  let i = start;
  while (i < text.length && /\s/.test(text[i] ?? "")) {
    i++;
  }
  return i;
}

/**
 * JSON テキスト内のトップレベル `"version"` 文字列値のみを、
 * 既存のインデント・改行コード・配列フォーマットを崩さずに置換する
 */
export function replaceJsonTopLevelVersion(
  jsonContent: string,
  nextVersion: string,
): string {
  const parsed: unknown = JSON.parse(jsonContent);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("JSON のルートはオブジェクトである必要があります");
  }

  let depth = 0;
  let i = 0;
  while (i < jsonContent.length) {
    const ch = jsonContent[i];
    if (ch === "{" || ch === "[") {
      depth++;
      i++;
      continue;
    }
    if (ch === "}" || ch === "]") {
      depth--;
      i++;
      continue;
    }
    if (ch === '"') {
      const strEnd = findJsonStringEnd(jsonContent, i);
      if (depth === 1) {
        const colonIdx = skipWhitespace(jsonContent, strEnd);
        if (jsonContent[colonIdx] === ":") {
          const key = JSON.parse(jsonContent.slice(i, strEnd)) as string;
          if (key === "version") {
            const valStart = skipWhitespace(jsonContent, colonIdx + 1);
            if (jsonContent[valStart] !== '"') {
              throw new Error(
                'JSON のトップレベル "version" は文字列である必要があります',
              );
            }
            const valEnd = findJsonStringEnd(jsonContent, valStart);
            return (
              jsonContent.slice(0, valStart) +
              JSON.stringify(nextVersion) +
              jsonContent.slice(valEnd)
            );
          }
        }
      }
      i = strEnd;
      continue;
    }
    i++;
  }

  throw new Error('JSON のトップレベル "version" フィールドが見つかりません');
}

/**
 * 対象ディレクトリ内のバージョン管理ファイルを自動検出する
 */
export function detectVersionTargets(
  cwd: string,
  config?: ReleaseConfig,
): DetectedVersionTargets {
  const pkgCandidate = path.resolve(cwd, "package.json");
  const packageJsonPath = existsSync(pkgCandidate) ? pkgCandidate : null;

  const tauriConfCandidate = path.resolve(cwd, "src-tauri", "tauri.conf.json");
  const tauriConfPath = existsSync(tauriConfCandidate)
    ? tauriConfCandidate
    : null;

  const tauriCargoCandidate = path.resolve(cwd, "src-tauri", "Cargo.toml");
  const rootCargoCandidate = path.resolve(cwd, "Cargo.toml");

  let cargoTomlPath: string | null = null;
  let cargoDir: string | null = null;
  if (existsSync(tauriCargoCandidate)) {
    cargoTomlPath = tauriCargoCandidate;
    cargoDir = path.resolve(cwd, "src-tauri");
  } else if (existsSync(rootCargoCandidate)) {
    cargoTomlPath = rootCargoCandidate;
    cargoDir = path.resolve(cwd);
  }

  let crateName: string | null = config?.crateName ?? null;
  if (!crateName && cargoTomlPath) {
    crateName = readCargoPackageField(
      readFileSync(cargoTomlPath, "utf8"),
      "name",
    );
  }

  return {
    packageJsonPath,
    tauriConfPath,
    cargoTomlPath,
    cargoDir,
    crateName,
    isTauriProject: tauriConfPath !== null,
  };
}

function readCurrentVersion(targets: DetectedVersionTargets): string {
  if (targets.packageJsonPath) {
    const pkg = JSON.parse(readFileSync(targets.packageJsonPath, "utf8")) as {
      version?: string;
    };
    if (typeof pkg.version === "string" && pkg.version.trim()) {
      return pkg.version.trim();
    }
  }
  if (targets.cargoTomlPath) {
    const version = readCargoPackageField(
      readFileSync(targets.cargoTomlPath, "utf8"),
      "version",
    );
    if (version) return version;
  }
  throw new Error(
    "現在のバージョン定義が見つかりません（package.json または Cargo.toml が必要です）",
  );
}

function ensureCleanWorkingTree(cwd: string): void {
  const status = runCmd(["git", "status", "--porcelain"], {
    cwd,
    capture: true,
  });
  if (status.length > 0) {
    throw new Error(
      "未コミットの変更が残っています。先に変更をコミットまたは退避してから実行してください。\n" +
        status,
    );
  }
}

interface PreflightStep {
  cmd: string[];
  cwd: string;
}

function buildPreflightSteps(
  cwd: string,
  targets: DetectedVersionTargets,
  config?: ReleaseConfig,
): PreflightStep[] {
  if (config?.preflight) {
    return config.preflight.map((cmd) => ({ cmd, cwd }));
  }

  const steps: PreflightStep[] = [];

  if (config?.preflightBefore) {
    for (const cmd of config.preflightBefore) {
      steps.push({ cmd, cwd });
    }
  }

  if (targets.packageJsonPath) {
    const pkg = JSON.parse(readFileSync(targets.packageJsonPath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    const scripts = pkg.scripts ?? {};
    if (scripts["check:ci"]) {
      steps.push({ cmd: ["bun", "run", "check:ci"], cwd });
    } else if (scripts.check) {
      steps.push({ cmd: ["bun", "run", "check"], cwd });
    }
    if (scripts.test) {
      steps.push({ cmd: ["bun", "run", "test"], cwd });
    }
  }

  if (targets.cargoTomlPath && targets.cargoDir) {
    steps.push({ cmd: ["cargo", "fmt", "--check"], cwd: targets.cargoDir });
    if (targets.isTauriProject) {
      steps.push({
        cmd: ["cargo", "clippy", "--", "-D", "warnings"],
        cwd: targets.cargoDir,
      });
    } else {
      steps.push({
        cmd: ["cargo", "clippy", "--all-targets", "--", "-D", "warnings"],
        cwd: targets.cargoDir,
      });
      steps.push({ cmd: ["cargo", "test"], cwd: targets.cargoDir });
    }
  }

  if (config?.preflightAfter) {
    for (const cmd of config.preflightAfter) {
      steps.push({ cmd, cwd });
    }
  }

  return steps;
}

function runPreflightChecks(
  cwd: string,
  targets: DetectedVersionTargets,
  config?: ReleaseConfig,
): void {
  const steps = buildPreflightSteps(cwd, targets, config);
  const total = steps.length;
  for (let i = 0; i < total; i++) {
    const step = steps[i];
    if (!step) continue;
    const relCwd = path.relative(cwd, step.cwd) || ".";
    console.log(
      `[release] ${i + 1}/${total} 事前検証 (${relCwd}): ${step.cmd.join(" ")}...`,
    );
    runCmd(step.cmd, { cwd: step.cwd });
  }
}

function isGitIgnored(cwd: string, relPath: string): boolean {
  const proc = Bun.spawnSync(["git", "check-ignore", "-q", relPath], {
    cwd,
    stdout: "ignore",
    stderr: "ignore",
  });
  return proc.exitCode === 0;
}

function warnIfUpdaterPubkeyMissing(tauriConfPath: string | null): void {
  if (!tauriConfPath) return;
  const raw = readFileSync(tauriConfPath, "utf8");
  const conf = JSON.parse(raw) as {
    plugins?: { updater?: { pubkey?: string } };
  };
  if (conf.plugins?.updater && !(conf.plugins.updater.pubkey?.trim() ?? "")) {
    console.warn(
      "[release][警告] src-tauri/tauri.conf.json の plugins.updater.pubkey が未設定です。" +
        "署名付き自動更新を有効にする場合は事前に鍵ペアを生成し pubkey を設定してください。",
    );
  }
}

/**
 * SemVer バージョン更新またはリリース用タグ作成を実行する
 */
export function runRelease(options: ReleaseOptions): void {
  const cwd = path.resolve(options.cwd);
  const config = loadToolkitDevConfig(cwd).release;
  const targets = detectVersionTargets(cwd, config);
  const currentVersion = readCurrentVersion(targets);
  const preTag = options.preTag ?? config?.defaultPreTag;
  const nextVersion = computeNextVersion(
    currentVersion,
    options.command,
    preTag,
  );

  console.log(
    `[release] コマンド: ${options.command} / 現在バージョン: v${currentVersion} → 対象: v${nextVersion}`,
  );
  if (options.dryRun) {
    console.log(
      "[release] --dry-run モードのため変更・コミット・push は行いません。",
    );
  }

  if (!options.dryRun) {
    ensureCleanWorkingTree(cwd);
  }

  if (!options.skipCheck) {
    runPreflightChecks(cwd, targets, config);
  } else {
    console.log(
      "[release] --skip-check により事前チェックをスキップしました。",
    );
  }

  if (options.command === "release") {
    const tag = `v${currentVersion}`;
    const existingTag = runCmd(["git", "tag", "-l", tag], {
      cwd,
      capture: true,
    });
    if (existingTag === tag) {
      throw new Error(
        `タグ ${tag} は既に存在します。先にバージョンを上げてからリリースしてください。`,
      );
    }

    warnIfUpdaterPubkeyMissing(targets.tauriConfPath);

    if (options.dryRun) {
      console.log(`[release][dry-run] タグ作成予定: ${tag}`);
      return;
    }

    runCmd(["git", "tag", "-a", tag, "-m", `Release ${tag}`], { cwd });
    console.log(`[release] 注釈付きタグ ${tag} を作成しました。`);

    if (!options.noPush) {
      runCmd(["git", "push", "origin", "HEAD"], { cwd });
      runCmd(["git", "push", "origin", tag], { cwd });
      console.log(
        `[release] ${tag} を origin へ push しました。GitHub Actions が開始されます。`,
      );
    } else {
      console.log("[release] --no-push 指定のため push をスキップしました。");
    }
    return;
  }

  const targetRelPaths: string[] = [];
  if (targets.packageJsonPath) {
    targetRelPaths.push(
      path.relative(cwd, targets.packageJsonPath).replace(/\\/g, "/"),
    );
  }
  if (targets.tauriConfPath) {
    targetRelPaths.push(
      path.relative(cwd, targets.tauriConfPath).replace(/\\/g, "/"),
    );
  }
  if (targets.cargoTomlPath) {
    targetRelPaths.push(
      path.relative(cwd, targets.cargoTomlPath).replace(/\\/g, "/"),
    );
  }

  const cargoLockPath = targets.cargoDir
    ? path.resolve(targets.cargoDir, "Cargo.lock")
    : null;
  const cargoLockRel = cargoLockPath
    ? path.relative(cwd, cargoLockPath).replace(/\\/g, "/")
    : null;

  const changelogRel =
    typeof config?.changelogFile === "string"
      ? config.changelogFile.replace(/\\/g, "/")
      : config?.changelogFile === true
        ? "README/CHANGELOG.md"
        : null;

  if (options.dryRun) {
    const planned = [...targetRelPaths];
    if (
      cargoLockPath &&
      cargoLockRel &&
      existsSync(cargoLockPath) &&
      !isGitIgnored(cwd, cargoLockRel)
    ) {
      planned.push(cargoLockRel);
    }
    if (changelogRel) {
      planned.push(changelogRel);
    }
    console.log(
      `[release][dry-run] 更新予定ファイル: ${planned.join(", ")} (${currentVersion} -> ${nextVersion})`,
    );
    return;
  }

  if (targets.packageJsonPath) {
    const raw = readFileSync(targets.packageJsonPath, "utf8");
    writeFileSync(
      targets.packageJsonPath,
      replaceJsonTopLevelVersion(raw, nextVersion),
      "utf8",
    );
  }

  if (targets.tauriConfPath) {
    const raw = readFileSync(targets.tauriConfPath, "utf8");
    writeFileSync(
      targets.tauriConfPath,
      replaceJsonTopLevelVersion(raw, nextVersion),
      "utf8",
    );
  }

  if (targets.cargoTomlPath) {
    const raw = readFileSync(targets.cargoTomlPath, "utf8");
    writeFileSync(
      targets.cargoTomlPath,
      replaceCargoTomlVersion(raw, nextVersion),
      "utf8",
    );
  }

  const filesToStage = [...targetRelPaths];
  if (
    targets.cargoDir &&
    targets.crateName &&
    cargoLockPath &&
    cargoLockRel &&
    existsSync(cargoLockPath) &&
    !isGitIgnored(cwd, cargoLockRel)
  ) {
    console.log(
      `[release] Cargo.lock (${targets.crateName}) を同期しています...`,
    );
    runCmd(["cargo", "update", "-p", targets.crateName], {
      cwd: targets.cargoDir,
    });
    filesToStage.push(cargoLockRel);
  }

  if (changelogRel) {
    console.log(`[release] ${changelogRel} を最新化しています...`);
    generateChangelogFile({ cwd, outputFile: changelogRel });
    filesToStage.push(changelogRel);
  }

  runCmd(["git", "add", ...filesToStage], { cwd });
  runCmd(["git", "commit", "-m", `Dev: バージョンを v${nextVersion} へ更新`], {
    cwd,
  });
  console.log(
    `[release] バージョン更新コミット v${nextVersion} を作成しました。`,
  );

  if (!options.noPush) {
    runCmd(["git", "push", "origin", "HEAD"], { cwd });
    console.log("[release] 変更を origin へ push しました。");
  } else {
    console.log("[release] --no-push 指定のため push をスキップしました。");
  }

  console.log(
    "[release] 完了！リリースを公開するには続けて `bun run release:r`（または `ank-release release`）を実行してください。",
  );
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx < 0) return undefined;
  return args[idx + 1];
}

/**
 * CLI 引数をパースして `runRelease` を実行する
 */
export function runReleaseCli(argv: string[]): void {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "使い方: ank-release <major|minor|patch|pre|release> [オプション]",
        "",
        "オプション:",
        "  --pre-tag <TAG>  プレリリース識別子（既定: pre。alpha / beta / rc / canary 等も指定可）",
        "  --cwd <DIR>      対象リポジトリディレクトリ（既定: カレントディレクトリ）",
        "  --dry-run        ファイル更新・コミット・タグ作成・push を行わず確認のみ実行",
        "  --skip-check     事前検証ゲートをスキップ",
        "  --no-push        origin への push をスキップ",
      ].join("\n"),
    );
    return;
  }

  const command = argv[0] as BumpCommand | undefined;
  if (!command || !VALID_COMMANDS.includes(command)) {
    throw new Error(
      "使い方: ank-release <major|minor|patch|pre|release> [--pre-tag <tag>] [--dry-run] [--skip-check] [--no-push] [--cwd <dir>]",
    );
  }

  const preTag = getFlagValue(argv, "--pre-tag");
  const cwd = getFlagValue(argv, "--cwd") ?? process.cwd();

  runRelease({
    command,
    cwd,
    preTag,
    dryRun: argv.includes("--dry-run"),
    skipCheck: argv.includes("--skip-check"),
    noPush: argv.includes("--no-push"),
  });
}

if (import.meta.main) {
  try {
    runReleaseCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[release][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
