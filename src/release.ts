#!/usr/bin/env bun
/**
 * ANKRED 共通 SemVer リリース自動化ツール (`ank-release`)
 *
 * 使い方:
 *   ank-release <major|minor|patch|pre|release> [--pre] [--pre-tag <tag>] [--dry-run] [--skip-check] [--no-push] [--cwd <dir>]
 *
 * 機能:
 *   1. 未コミット変更の巻き込みを防ぐクリーンツリー検査
 *   2. プロジェクト構成（Bun / Tauri / Pure Rust）に応じた事前検証ゲート自動実行
 *   3. package.json / src-tauri/tauri.conf.json / src-tauri/Cargo.toml / Cargo.toml / Cargo.lock の一括同期
 *   4. 既存タグ重複チェック・Tauri Updater pubkey 未設定警告・注釈付きタグ作成＆push
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { generateChangelogFile } from "./changelog.ts";
import { parseCliArgs } from "./cliArgs.ts";
import { loadToolkitDevConfig, type ReleaseConfig } from "./config.ts";
import {
  assertValidPreTag,
  type ParsedVersion,
  parseSemver,
} from "./semver.ts";

export { parseSemver, type ParsedVersion };

/** サポートするリリースサブコマンド */
export type BumpCommand = "major" | "minor" | "patch" | "pre" | "release";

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
  /** major / minor / patch の繰り上げ先をプレリリース（`-<tag>.1`）として開始する */
  startPrerelease?: boolean;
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
    const base =
      command === "major"
        ? `${v.major + 1}.0.0`
        : command === "minor"
          ? `${v.major}.${v.minor + 1}.0`
          : `${v.major}.${v.minor}.${v.patch + 1}`;
    return `${base}-${validatedOverride ?? v.preTag ?? "pre"}.1`;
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

type TomlMultilineDelim = '"""' | "'''" | null;

function isUnescapedTripleDoubleQuote(line: string, idx: number): boolean {
  if (!line.startsWith('"""', idx)) return false;
  let backslashes = 0;
  let k = idx - 1;
  while (k >= 0 && line[k] === "\\") {
    backslashes++;
    k--;
  }
  return backslashes % 2 === 0;
}

function advanceTomlMultilineState(
  line: string,
  current: TomlMultilineDelim,
): TomlMultilineDelim {
  let state = current;
  let i = 0;

  while (i < line.length) {
    if (state === '"""') {
      if (isUnescapedTripleDoubleQuote(line, i)) {
        // 連続する 4〜5 個の `"` は末尾 3 個が閉じデリミタ
        let runEnd = i + 3;
        while (runEnd < line.length && line[runEnd] === '"') runEnd++;
        state = null;
        i = runEnd;
        continue;
      }
      i++;
      continue;
    }

    if (state === "'''") {
      if (line.startsWith("'''", i)) {
        let runEnd = i + 3;
        while (runEnd < line.length && line[runEnd] === "'") runEnd++;
        state = null;
        i = runEnd;
        continue;
      }
      i++;
      continue;
    }

    const ch = line[i];
    if (ch === "#") {
      break;
    }
    if (line.startsWith('"""', i)) {
      state = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      state = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < line.length) {
        if (line[i] === "\\") {
          i += 2;
          continue;
        }
        if (line[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "'") {
      i++;
      while (i < line.length && line[i] !== "'") {
        i++;
      }
      if (i < line.length) i++;
      continue;
    }
    i++;
  }

  return state;
}

function isTomlPackageSectionHeader(trimmed: string): boolean {
  return /^\[package\](?:\s*#.*)?$/.test(trimmed);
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
  let multilineState: TomlMultilineDelim = null;
  const pattern = new RegExp(`^${field}\\s*=\\s*(["'])([^"']+)\\1`);

  for (const line of lines) {
    const wasInMultiline = multilineState !== null;
    multilineState = advanceTomlMultilineState(line, multilineState);
    if (wasInMultiline) continue;

    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("[")) {
      inPackageSection = isTomlPackageSectionHeader(trimmed);
      continue;
    }
    if (inPackageSection) {
      const m = pattern.exec(trimmed);
      if (m?.[2]) return m[2];
    }
  }
  return null;
}

/**
 * Cargo.toml の `[package]` セクション内 `version` 行を書き換えた文字列を返す
 *
 * 元のインデント・引用符（`"` / `'`）・末尾インラインコメントを保持し、
 * 複数行文字列リテラル内の擬似セクション／擬似キーを誤置換しない。
 */
export function replaceCargoTomlVersion(
  cargoTomlContent: string,
  nextVersion: string,
): string {
  const lines = cargoTomlContent.split(/\r?\n/);
  let inPackageSection = false;
  let multilineState: TomlMultilineDelim = null;
  let replaced = false;
  const versionLineRe = /^(\s*version\s*=\s*)(["'])([^"']+)\2(.*)$/;

  const updatedLines = lines.map((line) => {
    const wasInMultiline = multilineState !== null;
    multilineState = advanceTomlMultilineState(line, multilineState);
    if (wasInMultiline) return line;

    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inPackageSection = isTomlPackageSectionHeader(trimmed);
      return line;
    }
    if (inPackageSection && !replaced && !trimmed.startsWith("#")) {
      const match = versionLineRe.exec(line);
      if (match) {
        replaced = true;
        return `${match[1]}${match[2]}${nextVersion}${match[2]}${match[4] ?? ""}`;
      }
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

/**
 * 存在するすべてのバージョンファイル間でバージョン文字列が一致していることを検証する
 */
export function assertConsistentVersions(
  targets: DetectedVersionTargets,
): string {
  const entries: { label: string; version: string }[] = [];

  if (targets.packageJsonPath) {
    const pkg = JSON.parse(readFileSync(targets.packageJsonPath, "utf8")) as {
      version?: unknown;
    };
    if (typeof pkg.version !== "string" || !pkg.version.trim()) {
      throw new Error("package.json の version フィールドが不正です");
    }
    entries.push({ label: "package.json", version: pkg.version.trim() });
  }

  if (targets.tauriConfPath) {
    const conf = JSON.parse(readFileSync(targets.tauriConfPath, "utf8")) as {
      version?: unknown;
    };
    if (typeof conf.version !== "string" || !conf.version.trim()) {
      throw new Error(
        "src-tauri/tauri.conf.json の version フィールドが不正です",
      );
    }
    entries.push({
      label: "src-tauri/tauri.conf.json",
      version: conf.version.trim(),
    });
  }

  if (targets.cargoTomlPath) {
    const version = readCargoPackageField(
      readFileSync(targets.cargoTomlPath, "utf8"),
      "version",
    );
    if (!version) {
      throw new Error("Cargo.toml の [package] version が見つかりません");
    }
    entries.push({
      label: targets.isTauriProject ? "src-tauri/Cargo.toml" : "Cargo.toml",
      version: version.trim(),
    });
  }

  if (entries.length === 0) {
    throw new Error(
      "現在のバージョン定義が見つかりません（package.json または Cargo.toml が必要です）",
    );
  }

  const expected = entries[0] as { label: string; version: string };
  const mismatched = entries.filter((e) => e.version !== expected.version);
  if (mismatched.length > 0) {
    const detail = entries.map((e) => `${e.label}=${e.version}`).join(", ");
    throw new Error(
      `バージョンファイル間でバージョンが一致しません（${detail}）。先にバージョンを同期してからリリースしてください。`,
    );
  }

  return expected.version;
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

function ensureAttachedBranch(cwd: string): string {
  const proc = Bun.spawnSync(["git", "symbolic-ref", "--short", "-q", "HEAD"], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const branch = new TextDecoder().decode(proc.stdout).trim();
  if (proc.exitCode !== 0 || !branch) {
    throw new Error(
      "detached HEAD 状態ではリリースを実行できません。ブランチをチェックアウトしてから実行してください。",
    );
  }
  return branch;
}

function ensureNoRemoteTag(cwd: string, tag: string): void {
  const hasOrigin = Bun.spawnSync(["git", "remote", "get-url", "origin"], {
    cwd,
    stdout: "ignore",
    stderr: "ignore",
  });
  if (hasOrigin.exitCode !== 0) return;

  const proc = Bun.spawnSync(
    ["git", "ls-remote", "--tags", "origin", `refs/tags/${tag}`],
    {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    console.warn(
      `[release][警告] リモート origin のタグ重複確認をスキップしました: ${stderr || `exitCode=${proc.exitCode}`}`,
    );
    return;
  }
  const stdout = new TextDecoder().decode(proc.stdout).trim();
  if (stdout.length > 0) {
    throw new Error(
      `リモート origin にタグ ${tag} は既に存在します。先にバージョンを上げてからリリースしてください。`,
    );
  }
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

/** 事前検証ステップ定義 */
export interface PreflightStep {
  cmd: string[];
  cwd: string;
}

/**
 * プロジェクト構成に応じた事前検証コマンド一覧を構築する
 */
export function buildPreflightSteps(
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
      steps.push({ cmd: ["cargo", "test", "--lib"], cwd: targets.cargoDir });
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

/** バージョン更新後の整形・検証ステップ定義 */
export interface PostBumpStep {
  cmd: string[];
  cwd: string;
  description: string;
}

/** ロールバック用の単一ファイルスナップショット */
export interface FileSnapshot {
  filePath: string;
  existed: boolean;
  content: Buffer | null;
  /** スナップショット取得時点で存在しなかった作成対象ディレクトリ（子から親の順） */
  createdDirs: string[];
}

function collectMissingParentDirs(filePath: string): string[] {
  const missing: string[] = [];
  let current = path.dirname(path.resolve(filePath));
  while (!existsSync(current)) {
    missing.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return missing;
}

/**
 * 書き換え・新規生成される可能性があるファイル群の実行前状態をメモリへ保存する
 */
export function captureFileSnapshots(
  filePaths: readonly (string | null | undefined)[],
): FileSnapshot[] {
  const seen = new Set<string>();
  const snapshots: FileSnapshot[] = [];

  for (const rawPath of filePaths) {
    if (!rawPath) continue;
    const filePath = path.resolve(rawPath);
    if (seen.has(filePath)) continue;
    seen.add(filePath);

    const existed = existsSync(filePath);
    snapshots.push({
      filePath,
      existed,
      content: existed ? readFileSync(filePath) : null,
      createdDirs: existed ? [] : collectMissingParentDirs(filePath),
    });
  }

  return snapshots;
}

/**
 * 保存したスナップショットから全対象ファイルを元状態へ復元（または新規ファイルを削除）する
 */
export function restoreFileSnapshots(snapshots: readonly FileSnapshot[]): void {
  const errors: Error[] = [];
  const dirsToCleanup: string[] = [];

  for (const snapshot of snapshots) {
    try {
      if (snapshot.existed) {
        mkdirSync(path.dirname(snapshot.filePath), { recursive: true });
        writeFileSync(snapshot.filePath, snapshot.content ?? Buffer.alloc(0));
      } else {
        if (existsSync(snapshot.filePath)) {
          rmSync(snapshot.filePath, { force: true });
        }
        dirsToCleanup.push(...snapshot.createdDirs);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err : new Error(String(err)));
    }
  }

  // 深い階層のディレクトリから順に、空の場合のみ安全に削除する
  const seenDirs = new Set<string>();
  const sortedDirs = dirsToCleanup
    .filter((dir) => {
      if (seenDirs.has(dir)) return false;
      seenDirs.add(dir);
      return true;
    })
    .sort((a, b) => b.length - a.length);

  for (const dir of sortedDirs) {
    try {
      if (existsSync(dir) && readdirSync(dir).length === 0) {
        rmdirSync(dir);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err : new Error(String(err)));
    }
  }

  if (errors.length > 0) {
    const detail = errors.map((e) => e.message).join("; ");
    throw new Error(`ファイルロールバック中にエラーが発生しました: ${detail}`);
  }
}

function unstageFilesQuietly(cwd: string, relPaths: readonly string[]): void {
  if (relPaths.length === 0) return;
  const hasHead =
    Bun.spawnSync(["git", "rev-parse", "--verify", "HEAD"], {
      cwd,
      stdout: "ignore",
      stderr: "ignore",
    }).exitCode === 0;
  const cmd = hasHead
    ? ["git", "reset", "-q", "HEAD", "--", ...relPaths]
    : ["git", "rm", "--cached", "-q", "--ignore-unmatch", "--", ...relPaths];
  Bun.spawnSync(cmd, {
    cwd,
    stdout: "ignore",
    stderr: "ignore",
  });
}

/**
 * バージョン更新・CHANGELOG 生成後に実行するフォーマット・検証コマンド一覧を構築する
 */
export function buildPostBumpSteps(
  cwd: string,
  targets: DetectedVersionTargets,
  stagedFiles: readonly string[],
  skipCheck: boolean,
): PostBumpStep[] {
  if (!targets.packageJsonPath) return [];

  const steps: PostBumpStep[] = [];
  const fmtTargets = stagedFiles.filter((file) =>
    /\.(?:json|md|ts|tsx|js|jsx|mjs|cjs|yml|yaml|css|scss|html)$/i.test(file),
  );
  if (fmtTargets.length > 0) {
    steps.push({
      cmd: ["bun", "fmt", "--", ...fmtTargets],
      cwd,
      description: `更新ファイルのフォーマットを整形しています (${fmtTargets.join(", ")})...`,
    });
  }

  if (skipCheck) return steps;

  const pkg = JSON.parse(readFileSync(targets.packageJsonPath, "utf8")) as {
    scripts?: Record<string, string>;
  };
  const scripts = pkg.scripts ?? {};
  if (scripts["check:ci"]) {
    steps.push({
      cmd: ["bun", "run", "check:ci"],
      cwd,
      description: "更新後の最終検証: bun run check:ci...",
    });
  } else if (fmtTargets.length > 0) {
    steps.push({
      cmd: ["bun", "fmt", "--check", "--", ...fmtTargets],
      cwd,
      description: "更新後の最終検証: bun fmt --check...",
    });
  }

  return steps;
}

function runPostBumpFormatAndCheck(
  cwd: string,
  targets: DetectedVersionTargets,
  stagedFiles: readonly string[],
  skipCheck: boolean,
): void {
  const steps = buildPostBumpSteps(cwd, targets, stagedFiles, skipCheck);
  for (const step of steps) {
    console.log(`[release] ${step.description}`);
    runCmd(step.cmd, { cwd: step.cwd });
  }
}

function isGitTracked(cwd: string, relPath: string): boolean {
  const proc = Bun.spawnSync(
    ["git", "ls-files", "--error-unmatch", "--", relPath],
    {
      cwd,
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  return proc.exitCode === 0;
}

/**
 * 出力ファイルパスが `cwd` 配下の安全な相対パス（`.git` 外・先頭 `-` 禁止）であることを検証して解決する
 */
export function resolveSafeOutputPath(
  cwd: string,
  relPath: string,
): { absPath: string; relPath: string } {
  const trimmed = relPath.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error(`不正な出力ファイルパスです: ${relPath}`);
  }
  if (trimmed.startsWith("-")) {
    throw new Error(
      `先頭がハイフン (-) の出力ファイルパスは指定できません: ${relPath}`,
    );
  }
  if (path.isAbsolute(trimmed)) {
    throw new Error(`出力ファイルに絶対パスは指定できません: ${relPath}`);
  }

  const normalizedInput = trimmed.replace(/\\/g, "/");
  const rawSegments = normalizedInput.split("/");
  if (rawSegments.some((seg) => seg === ".." || seg === ".git")) {
    throw new Error(
      `出力ファイルパスに禁止されたセグメント (.. / .git) が含まれています: ${relPath}`,
    );
  }

  const resolvedCwd = path.resolve(cwd);
  const absPath = path.resolve(resolvedCwd, normalizedInput);
  const rel = path.relative(resolvedCwd, absPath).replace(/\\/g, "/");

  if (
    !rel ||
    rel === "." ||
    rel === ".." ||
    rel.startsWith("../") ||
    path.isAbsolute(rel) ||
    rel === ".git" ||
    rel.startsWith(".git/") ||
    rel.startsWith("-")
  ) {
    throw new Error(
      `出力ファイルパスがリポジトリ配下の安全な範囲外です: ${relPath}`,
    );
  }

  if (existsSync(resolvedCwd)) {
    const realCwd = realpathSync(resolvedCwd);
    let checkTarget = absPath;
    while (!existsSync(checkTarget)) {
      const parent = path.dirname(checkTarget);
      if (parent === checkTarget) break;
      checkTarget = parent;
    }
    if (existsSync(checkTarget)) {
      const realCheck = realpathSync(checkTarget);
      const realRel = path.relative(realCwd, realCheck).replace(/\\/g, "/");
      if (
        realRel === ".." ||
        realRel.startsWith("../") ||
        path.isAbsolute(realRel) ||
        realRel === ".git" ||
        realRel.startsWith(".git/")
      ) {
        throw new Error(
          `シンボリックリンクによりリポジトリ外または .git 配下を参照しています: ${relPath}`,
        );
      }
    }
  }

  return { absPath, relPath: rel };
}

/**
 * Cargo.lock の場所を解決する（`cargoDir/Cargo.lock` 優先、無ければ Cargo Workspace ルート `cwd/Cargo.lock` へフォールバック）
 */
export function resolveCargoLockPath(
  cwd: string,
  cargoDir: string | null,
): string | null {
  if (cargoDir) {
    const directLock = path.resolve(cargoDir, "Cargo.lock");
    if (existsSync(directLock)) return directLock;
  }
  const rootLock = path.resolve(cwd, "Cargo.lock");
  if (existsSync(rootLock)) return rootLock;
  return null;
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
  const currentParsed = parseSemver(currentVersion);
  // 現在が既にプレリリースかつ CLI で --pre-tag 未指定なら既存識別子を維持する
  const preTag =
    options.preTag !== undefined
      ? assertValidPreTag(options.preTag)
      : currentParsed.preTag !== null
        ? undefined
        : config?.defaultPreTag;
  const nextVersion = computeNextVersion(
    currentVersion,
    options.command,
    preTag,
    { startPrerelease: options.startPrerelease },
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
    ensureAttachedBranch(cwd);
  }

  if (options.command === "release") {
    if (options.dryRun) {
      ensureAttachedBranch(cwd);
    }
    assertConsistentVersions(targets);
  }

  if (options.dryRun) {
    console.log(
      "[release] --dry-run 指定のため事前チェックの実行をスキップしました。",
    );
  } else if (!options.skipCheck) {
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

    ensureNoRemoteTag(cwd, tag);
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

  const cargoLockPath = resolveCargoLockPath(cwd, targets.cargoDir);
  const cargoLockRel = cargoLockPath
    ? path.relative(cwd, cargoLockPath).replace(/\\/g, "/")
    : null;

  const rawChangelogRel =
    typeof config?.changelogFile === "string"
      ? config.changelogFile
      : config?.changelogFile === true
        ? "README/CHANGELOG.md"
        : null;
  const safeChangelog = rawChangelogRel
    ? resolveSafeOutputPath(cwd, rawChangelogRel)
    : null;
  const changelogRel = safeChangelog?.relPath ?? null;

  const shouldSyncCargoLock = Boolean(
    targets.cargoDir &&
    targets.crateName &&
    cargoLockPath &&
    cargoLockRel &&
    existsSync(cargoLockPath) &&
    isGitTracked(cwd, cargoLockRel),
  );
  const changelogPath = safeChangelog?.absPath ?? null;

  const filesToStage = [...targetRelPaths];
  if (shouldSyncCargoLock && cargoLockRel) {
    filesToStage.push(cargoLockRel);
  }
  if (changelogRel) {
    filesToStage.push(changelogRel);
  }

  if (options.dryRun) {
    console.log(
      `[release][dry-run] 更新予定ファイル: ${filesToStage.join(", ")} (${currentVersion} -> ${nextVersion})`,
    );
    return;
  }

  const snapshots = captureFileSnapshots([
    targets.packageJsonPath,
    targets.tauriConfPath,
    targets.cargoTomlPath,
    shouldSyncCargoLock ? cargoLockPath : null,
    changelogPath,
  ]);

  let staged = false;
  try {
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

    if (shouldSyncCargoLock && targets.cargoDir && targets.crateName) {
      console.log(
        `[release] Cargo.lock (${targets.crateName}) を同期しています...`,
      );
      runCmd(["cargo", "update", "-p", targets.crateName], {
        cwd: targets.cargoDir,
      });
    }

    if (changelogRel) {
      console.log(`[release] ${changelogRel} を最新化しています...`);
      generateChangelogFile({
        cwd,
        outputFile: changelogRel,
        pendingReleaseTag: `v${nextVersion}`,
      });
    }

    runPostBumpFormatAndCheck(cwd, targets, filesToStage, options.skipCheck);

    runCmd(["git", "add", "--", ...filesToStage], { cwd });
    staged = true;
    runCmd(
      ["git", "commit", "-m", `Dev: バージョンを v${nextVersion} へ更新`],
      {
        cwd,
      },
    );
  } catch (err) {
    if (staged) {
      unstageFilesQuietly(cwd, filesToStage);
    }
    try {
      restoreFileSnapshots(snapshots);
      console.error(
        "[release] 処理中にエラーが発生したため、変更したファイルを元の状態へロールバックしました。",
      );
    } catch (rollbackErr) {
      console.error(
        `[release][警告] ロールバックに失敗しました: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
      );
    }
    throw err;
  }
  console.log(
    `[release] バージョン更新コミット v${nextVersion} を作成しました。`,
  );

  if (!options.noPush) {
    runCmd(["git", "push", "origin", "HEAD"], { cwd });
    console.log("[release] 変更を origin へ push しました。");
  } else {
    console.log(
      "[release] --no-push 指定のため push をスキップしました。PR を prime へマージすると、プレリリース版は GitHub Actions により自動でタグ作成・GitHub Release 公開されます。",
    );
  }

  console.log(
    "[release] 完了！手動でタグ作成・公開する場合は `bun run release:r`（または `ank-release release`）を実行してください。",
  );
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
        "  --pre            major / minor / patch の繰り上げ先をプレリリースとして開始（例: 0.1.1-pre.3 → major --pre → 1.0.0-pre.1）",
        "  --pre-tag <TAG>  プレリリース識別子（既定: pre。alpha / beta / rc / canary 等も指定可）",
        "  --cwd <DIR>      対象リポジトリディレクトリ（既定: カレントディレクトリ）",
        "  --dry-run        ファイル更新・コミット・タグ作成・push を行わず確認のみ実行",
        "  --skip-check     事前検証ゲートをスキップ",
        "  --no-push        origin への push をスキップ",
      ].join("\n"),
    );
    return;
  }

  const parsed = parseCliArgs(argv, {
    booleanFlags: [
      "--pre",
      "--dry-run",
      "--skip-check",
      "--no-push",
      "--help",
      "-h",
    ],
    valueFlags: ["--pre-tag", "--cwd"],
  });

  if (parsed.positionals.length !== 1) {
    throw new Error(
      "使い方: ank-release <major|minor|patch|pre|release> [--pre] [--pre-tag <tag>] [--dry-run] [--skip-check] [--no-push] [--cwd <dir>]",
    );
  }

  const command = parsed.positionals[0] as BumpCommand | undefined;
  if (!command || !VALID_COMMANDS.includes(command)) {
    throw new Error(
      `未対応のコマンドです: ${String(command)}（major / minor / patch / pre / release を指定してください）`,
    );
  }

  const preTagRaw = parsed.values.get("--pre-tag");
  const preTag =
    preTagRaw !== undefined ? assertValidPreTag(preTagRaw) : undefined;
  const cwd = parsed.values.get("--cwd") ?? process.cwd();

  runRelease({
    command,
    cwd,
    preTag,
    startPrerelease: parsed.flags.has("--pre"),
    dryRun: parsed.flags.has("--dry-run"),
    skipCheck: parsed.flags.has("--skip-check"),
    noPush: parsed.flags.has("--no-push"),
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
