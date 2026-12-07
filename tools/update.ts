#!/usr/bin/env bun
/**
 * ANKRED 共通依存更新自動化ツール (`ank-update`)
 *
 * 使い方:
 *   ank-update [--dry-run] [--pre] [--major] [--internal-only] [--cwd <dir>]
 *
 * 機能:
 *   1. package.json / Cargo.toml から Git タグ固定依存（github:<owner>/<repo>#v... 等）を検出
 *   2. git ls-remote --tags --refs で最新互換タグ（チャネル・メジャー境界準拠）を解決
 *   3. 既存フォーマットを維持したまま対象タグのみをピンポイント更新
 *   4. bun update / bun install / cargo update によりロックファイルおよび外部依存を同期
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseCliArgs } from "./cliArgs.ts";
import { compareSemver, parseSemver } from "./semver.ts";

export { compareSemver };

/** 互換タグ選択オプション */
export interface SelectLatestTagOptions {
  /** 安定版からでもプレリリースタグを候補に含めるか */
  includePrerelease?: boolean;
  /** メジャーバージョンを跨ぐ更新を許可するか */
  allowMajor?: boolean;
}

/** package.json 内で検出されたタグ固定 Git 依存 */
export interface PinnedPackageJsonDep {
  section: string;
  name: string;
  spec: string;
  gitUrl: string;
  currentTag: string;
}

/** Cargo.toml 内で検出されたタグ固定 Git 依存 */
export interface PinnedCargoDep {
  name: string;
  gitUrl: string;
  currentTag: string;
}

/** 依存更新実行オプション */
export interface UpdateOptions {
  cwd: string;
  dryRun?: boolean;
  includePrerelease?: boolean;
  allowMajor?: boolean;
  internalOnly?: boolean;
  /** リモートタグ取得処理の差し替えフック（テスト・オフライン検証用） */
  fetchTags?: (gitUrl: string, cwd: string) => string[];
  /** パッケージマネージャ更新コマンド実行の差し替えフック（テスト用） */
  runCommand?: (cmd: string[], cwd: string) => void;
}

/** 個別タグ固定依存の解決結果 */
export interface PinnedDepUpdateItem {
  source: "package.json" | "Cargo.toml";
  name: string;
  gitUrl: string;
  currentTag: string;
  nextTag: string | null;
  status: "updated" | "up-to-date" | "error";
  error?: string;
}

/** 依存更新実行結果 */
export interface UpdateResult {
  cwd: string;
  dryRun: boolean;
  packageJsonPath: string | null;
  cargoTomlPath: string | null;
  items: PinnedDepUpdateItem[];
  packageJsonUpdated: boolean;
  cargoTomlUpdated: boolean;
}

const VALID_SEMVER_TAG_RE = /^v\d+\.\d+\.\d+(?:-[a-zA-Z][a-zA-Z0-9-]*\.\d+)?$/;

const PKG_DEP_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

const PKG_GITHUB_SPEC_RE =
  /^github:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(v\d+\.\d+\.\d+(?:-[a-zA-Z][a-zA-Z0-9-]*\.\d+)?)$/;

const PKG_GIT_HTTPS_SPEC_RE =
  /^git\+https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?#(v\d+\.\d+\.\d+(?:-[a-zA-Z][a-zA-Z0-9-]*\.\d+)?)$/;

const CARGO_DEP_SECTION_RE =
  /^\[(?:(?:dev-|build-)?dependencies|workspace\.dependencies|target\.[^\]]+\.(?:(?:dev-|build-)?dependencies))\]$/;

const CARGO_DEP_SUBTABLE_RE =
  /^\[(?:(?:dev-|build-)?dependencies|workspace\.dependencies|target\.[^\]]+\.(?:(?:dev-|build-)?dependencies))\.(?:["']([A-Za-z0-9_-]+)["']|([A-Za-z0-9_-]+))\]$/;

const CARGO_GIT_RE =
  /\bgit\s*=\s*["'](https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?(?:\.git)?)["']/;

const CARGO_TAG_RE =
  /\btag\s*=\s*["'](v\d+\.\d+\.\d+(?:-[a-zA-Z][a-zA-Z0-9-]*\.\d+)?)["']/;

function stripLeadingV(version: string): string {
  return version.trim().replace(/^v/, "");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitTomlCodeAndComment(line: string): {
  code: string;
  comment: string;
} {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && inDouble) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "#" && !inSingle && !inDouble) {
      return { code: line.slice(0, i), comment: line.slice(i) };
    }
  }
  return { code: line, comment: "" };
}

function stripTomlInlineComment(line: string): string {
  return splitTomlCodeAndComment(line).code;
}

function countBraceDelta(line: string): number {
  const code = stripTomlInlineComment(line);
  let delta = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === "\\" && inDouble) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "{") delta++;
      else if (ch === "}") delta--;
    }
  }
  return delta;
}

/**
 * リモートタグ一覧から現在タグより新しく互換性のある最新タグを解決する
 */
export function selectLatestCompatibleTag(
  currentTag: string,
  remoteTags: readonly string[],
  options: SelectLatestTagOptions = {},
): string | null {
  const normalizedCurrent = currentTag.trim();
  const currentParsed = parseSemver(stripLeadingV(normalizedCurrent));
  const allowPrerelease =
    currentParsed.preTag !== null || options.includePrerelease === true;
  const allowMajor = options.allowMajor === true;

  let best: string | null = null;

  for (const rawTag of remoteTags) {
    const tag = rawTag.trim();
    if (!VALID_SEMVER_TAG_RE.test(tag)) continue;

    const candidateParsed = parseSemver(stripLeadingV(tag));
    if (!allowPrerelease && candidateParsed.preTag !== null) continue;
    if (!allowMajor && candidateParsed.major !== currentParsed.major) continue;
    if (compareSemver(tag, normalizedCurrent) <= 0) continue;

    if (best === null || compareSemver(tag, best) > 0) {
      best = tag;
    }
  }

  return best;
}

/**
 * `git ls-remote --tags --refs <url>` の標準出力からタグ名配列を抽出する
 */
export function parseLsRemoteTags(stdout: string): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /\srefs\/tags\/([^\s]+)$/.exec(trimmed);
    const tag = match?.[1];
    if (!tag || tag.endsWith("^{}")) continue;
    if (!seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }

  return tags;
}

/**
 * `package.json` 内の Git タグ固定依存（`github:<owner>/<repo>#v...` および `git+https://github.com/...#v...`）を検出する
 *
 * `link:` / `file:` / `workspace:` プロトコルはスキップする。
 */
export function findPinnedPackageJsonDeps(
  pkgContent: string,
): PinnedPackageJsonDep[] {
  const parsed: unknown = JSON.parse(pkgContent);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return [];
  }

  const root = parsed as Record<string, unknown>;
  const results: PinnedPackageJsonDep[] = [];

  for (const section of PKG_DEP_SECTIONS) {
    const sectionVal = root[section];
    if (
      typeof sectionVal !== "object" ||
      sectionVal === null ||
      Array.isArray(sectionVal)
    ) {
      continue;
    }

    for (const [name, rawSpec] of Object.entries(
      sectionVal as Record<string, unknown>,
    )) {
      if (typeof rawSpec !== "string") continue;
      if (
        rawSpec.startsWith("link:") ||
        rawSpec.startsWith("file:") ||
        rawSpec.startsWith("workspace:")
      ) {
        continue;
      }

      const ghMatch = PKG_GITHUB_SPEC_RE.exec(rawSpec);
      if (ghMatch?.[1] && ghMatch[2]) {
        results.push({
          section,
          name,
          spec: rawSpec,
          gitUrl: `https://github.com/${ghMatch[1]}.git`,
          currentTag: ghMatch[2],
        });
        continue;
      }

      const httpsMatch = PKG_GIT_HTTPS_SPEC_RE.exec(rawSpec);
      if (httpsMatch?.[1] && httpsMatch[2]) {
        results.push({
          section,
          name,
          spec: rawSpec,
          gitUrl: `https://github.com/${httpsMatch[1]}.git`,
          currentTag: httpsMatch[2],
        });
      }
    }
  }

  return results;
}

/**
 * `package.json` 文字列内の該当 spec の `#<oldTag>` 部分のみを `#<nextTag>` へピンポイント置換する
 */
export function replacePinnedPackageJsonTag(
  pkgContent: string,
  spec: string,
  nextTag: string,
): string {
  const hashIdx = spec.lastIndexOf("#");
  if (hashIdx < 0) {
    throw new Error(`タグ指定 (#v...) を含まない spec です: ${spec}`);
  }
  const nextSpec = `${spec.slice(0, hashIdx + 1)}${nextTag}`;
  const targetLiteral = JSON.stringify(spec);
  const nextLiteral = JSON.stringify(nextSpec);

  if (!pkgContent.includes(targetLiteral)) {
    throw new Error(
      `package.json 内に置換対象の spec が見つかりません: ${spec}`,
    );
  }

  return pkgContent.replaceAll(targetLiteral, nextLiteral);
}

/**
 * `Cargo.toml` 内の GitHub タグ固定依存（単一行/複数行インラインテーブルおよび `[dependencies.<name>]` 形式）を検出する
 */
export function findPinnedCargoDeps(cargoContent: string): PinnedCargoDep[] {
  const lines = cargoContent.split(/\r?\n/);
  const results: PinnedCargoDep[] = [];

  let mode: "none" | "section" | "subtable" = "none";
  let subtableName: string | null = null;
  let subtableGit: string | null = null;
  let subtableTag: string | null = null;

  let inlineName: string | null = null;
  let inlineBuffer = "";
  let inlineBraceDepth = 0;

  const pushIfValid = (name: string, rawUrl: string, tag: string) => {
    const gitUrl = rawUrl.endsWith(".git") ? rawUrl : `${rawUrl}.git`;
    results.push({ name, gitUrl, currentTag: tag });
  };

  const flushSubtable = () => {
    if (subtableName && subtableGit && subtableTag) {
      pushIfValid(subtableName, subtableGit, subtableTag);
    }
    subtableName = null;
    subtableGit = null;
    subtableTag = null;
  };

  const flushInline = () => {
    if (inlineName) {
      const gitMatch = CARGO_GIT_RE.exec(inlineBuffer);
      const tagMatch = CARGO_TAG_RE.exec(inlineBuffer);
      if (gitMatch?.[1] && tagMatch?.[1]) {
        pushIfValid(inlineName, gitMatch[1], tagMatch[1]);
      }
    }
    inlineName = null;
    inlineBuffer = "";
    inlineBraceDepth = 0;
  };

  for (const line of lines) {
    const code = stripTomlInlineComment(line);
    const trimmed = code.trim();
    if (!trimmed) continue;

    if (inlineName === null && trimmed.startsWith("[")) {
      flushSubtable();
      const subMatch = CARGO_DEP_SUBTABLE_RE.exec(trimmed);
      const subName = subMatch?.[1] ?? subMatch?.[2];
      if (subName) {
        mode = "subtable";
        subtableName = subName;
      } else if (CARGO_DEP_SECTION_RE.test(trimmed)) {
        mode = "section";
      } else {
        mode = "none";
      }
      continue;
    }

    if (mode === "subtable") {
      const gitMatch = CARGO_GIT_RE.exec(trimmed);
      if (gitMatch?.[1]) subtableGit = gitMatch[1];
      const tagMatch = CARGO_TAG_RE.exec(trimmed);
      if (tagMatch?.[1]) subtableTag = tagMatch[1];
      continue;
    }

    if (mode !== "section") continue;

    if (inlineName !== null) {
      inlineBuffer += ` ${trimmed}`;
      inlineBraceDepth += countBraceDelta(trimmed);
      if (inlineBraceDepth <= 0) {
        flushInline();
      }
      continue;
    }

    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 0) continue;
    const rawDepName = trimmed.slice(0, eqIdx).trim();
    const depName = rawDepName.replace(/^(["'])([A-Za-z0-9_-]+)\1$/, "$2");
    if (!depName || depName.includes(" ")) continue;

    const rhs = trimmed.slice(eqIdx + 1);
    const braceDelta = countBraceDelta(rhs);
    if (braceDelta > 0) {
      inlineName = depName;
      inlineBuffer = rhs;
      inlineBraceDepth = braceDelta;
      continue;
    }

    const gitMatch = CARGO_GIT_RE.exec(rhs);
    const tagMatch = CARGO_TAG_RE.exec(rhs);
    if (gitMatch?.[1] && tagMatch?.[1]) {
      pushIfValid(depName, gitMatch[1], tagMatch[1]);
    }
  }

  flushSubtable();
  flushInline();
  return results;
}

/**
 * `Cargo.toml` 文字列内の指定依存の `tag = "<oldTag>"` のみをピンポイント置換する
 *
 * - 単一行インラインテーブル・複数行インラインテーブル・`[dependencies.<name>]` サブテーブルのすべてに対応する
 * - 同一クレートが複数セクション／複数行に存在する場合は全箇所を安全に置換する
 * - コメント行およびインラインコメント（`# ...` 以降）は一切書き換えない
 */
export function replacePinnedCargoTag(
  cargoContent: string,
  depName: string,
  oldTag: string,
  nextTag: string,
): string {
  const lines = cargoContent.split(/\r?\n/);
  let mode: "none" | "section" | "subtable" = "none";
  let currentSubtableName: string | null = null;
  let inTargetInline = false;
  let inlineBraceDepth = 0;
  let replaced = false;

  const escapedDep = escapeRegExp(depName);
  const depLineRe = new RegExp(
    `^\\s*(?:${escapedDep}|"${escapedDep}"|'${escapedDep}')\\s*=`,
  );
  const tagValueRe = new RegExp(
    `(\\btag\\s*=\\s*)(["'])${escapeRegExp(oldTag)}\\2`,
  );

  const replaceTagInCode = (code: string): string => {
    if (!tagValueRe.test(code)) return code;
    replaced = true;
    return code.replace(
      tagValueRe,
      (_match, prefix: string, quote: string) =>
        `${prefix}${quote}${nextTag}${quote}`,
    );
  };

  const updatedLines = lines.map((line) => {
    const { code, comment } = splitTomlCodeAndComment(line);
    const trimmedCode = code.trim();

    if (trimmedCode.length === 0) {
      return line;
    }

    if (inlineBraceDepth === 0 && trimmedCode.startsWith("[")) {
      const subMatch = CARGO_DEP_SUBTABLE_RE.exec(trimmedCode);
      const subName = subMatch?.[1] ?? subMatch?.[2];
      if (subName) {
        mode = "subtable";
        currentSubtableName = subName;
      } else if (CARGO_DEP_SECTION_RE.test(trimmedCode)) {
        mode = "section";
        currentSubtableName = null;
      } else {
        mode = "none";
        currentSubtableName = null;
      }
      return line;
    }

    if (mode === "subtable" && currentSubtableName === depName) {
      const updatedCode = replaceTagInCode(code);
      return `${updatedCode}${comment}`;
    }

    if (mode === "section") {
      if (inlineBraceDepth > 0) {
        const updatedCode = inTargetInline ? replaceTagInCode(code) : code;
        inlineBraceDepth += countBraceDelta(code);
        if (inlineBraceDepth <= 0) {
          inTargetInline = false;
          inlineBraceDepth = 0;
        }
        return `${updatedCode}${comment}`;
      }

      const braceDelta = countBraceDelta(code);
      if (depLineRe.test(code)) {
        const updatedCode = replaceTagInCode(code);
        if (braceDelta > 0) {
          inTargetInline = true;
          inlineBraceDepth = braceDelta;
        }
        return `${updatedCode}${comment}`;
      }

      if (braceDelta > 0) {
        inTargetInline = false;
        inlineBraceDepth = braceDelta;
      }
    }

    return line;
  });

  if (!replaced) {
    throw new Error(
      `Cargo.toml 内に置換対象の依存行が見つかりません: ${depName} (tag = "${oldTag}")`,
    );
  }

  const eol = cargoContent.includes("\r\n") ? "\r\n" : "\n";
  return updatedLines.join(eol);
}

function runCmd(cmd: string[], cwd: string): void {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`コマンド実行に失敗しました (${cmd.join(" ")})`);
  }
}

function fetchRemoteTags(gitUrl: string, cwd: string): string[] {
  const proc = Bun.spawnSync(
    ["git", "ls-remote", "--tags", "--refs", "--", gitUrl],
    {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(stderr || `exitCode=${proc.exitCode}`);
  }
  const stdout = new TextDecoder().decode(proc.stdout);
  return parseLsRemoteTags(stdout);
}

/**
 * プロジェクト内の自社タグ固定依存および外部依存を最新化する
 */
export function runUpdate(options: UpdateOptions): UpdateResult {
  const cwd = path.resolve(options.cwd);
  const dryRun = options.dryRun === true;
  const internalOnly = options.internalOnly === true;
  const fetchTagsFn = options.fetchTags ?? fetchRemoteTags;
  const execCmdFn = options.runCommand ?? runCmd;

  const pkgCandidate = path.resolve(cwd, "package.json");
  const packageJsonPath = existsSync(pkgCandidate) ? pkgCandidate : null;

  const tauriCargoCandidate = path.resolve(cwd, "src-tauri", "Cargo.toml");
  const rootCargoCandidate = path.resolve(cwd, "Cargo.toml");
  const isTauriCargo = existsSync(tauriCargoCandidate);
  const cargoTomlPath = isTauriCargo
    ? tauriCargoCandidate
    : existsSync(rootCargoCandidate)
      ? rootCargoCandidate
      : null;

  // 失敗時の確実なロールバック用に実行前スナップショットを退避
  const originalPkgSnapshot = packageJsonPath
    ? readFileSync(packageJsonPath)
    : null;
  const originalCargoSnapshot = cargoTomlPath
    ? readFileSync(cargoTomlPath)
    : null;

  let pkgContent = originalPkgSnapshot
    ? originalPkgSnapshot.toString("utf8")
    : "";
  let cargoContent = originalCargoSnapshot
    ? originalCargoSnapshot.toString("utf8")
    : "";

  const pkgDeps = packageJsonPath ? findPinnedPackageJsonDeps(pkgContent) : [];
  const cargoDeps = cargoTomlPath ? findPinnedCargoDeps(cargoContent) : [];

  const remoteTagCache = new Map<string, string[] | Error>();
  const resolveTags = (gitUrl: string): string[] => {
    const cached = remoteTagCache.get(gitUrl);
    if (cached) {
      if (cached instanceof Error) throw cached;
      return cached;
    }
    try {
      const tags = fetchTagsFn(gitUrl, cwd);
      remoteTagCache.set(gitUrl, tags);
      return tags;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      remoteTagCache.set(gitUrl, error);
      throw error;
    }
  };

  if (dryRun) {
    console.log(
      "[update] --dry-run モードのためファイル書き換えおよびパッケージ更新は行いません。",
    );
  }

  const items: PinnedDepUpdateItem[] = [];
  let packageJsonUpdated = false;
  let cargoTomlUpdated = false;
  const replacedPkgSpecs = new Set<string>();
  const replacedCargoKeys = new Set<string>();

  for (const dep of pkgDeps) {
    try {
      const remoteTags = resolveTags(dep.gitUrl);
      const nextTag = selectLatestCompatibleTag(dep.currentTag, remoteTags, {
        includePrerelease: options.includePrerelease,
        allowMajor: options.allowMajor,
      });
      if (nextTag) {
        console.log(
          `[update] package.json: ${dep.name} ${dep.currentTag} -> ${nextTag}`,
        );
        if (!dryRun && !replacedPkgSpecs.has(dep.spec)) {
          pkgContent = replacePinnedPackageJsonTag(
            pkgContent,
            dep.spec,
            nextTag,
          );
          replacedPkgSpecs.add(dep.spec);
          packageJsonUpdated = true;
        }
        items.push({
          source: "package.json",
          name: dep.name,
          gitUrl: dep.gitUrl,
          currentTag: dep.currentTag,
          nextTag,
          status: "updated",
        });
      } else {
        console.log(
          `[update] package.json: ${dep.name} ${dep.currentTag} (最新)`,
        );
        items.push({
          source: "package.json",
          name: dep.name,
          gitUrl: dep.gitUrl,
          currentTag: dep.currentTag,
          nextTag: null,
          status: "up-to-date",
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[update][警告] package.json: ${dep.name} (${dep.gitUrl}) のリモートタグ取得に失敗しました: ${message}`,
      );
      items.push({
        source: "package.json",
        name: dep.name,
        gitUrl: dep.gitUrl,
        currentTag: dep.currentTag,
        nextTag: null,
        status: "error",
        error: message,
      });
    }
  }

  for (const dep of cargoDeps) {
    try {
      const remoteTags = resolveTags(dep.gitUrl);
      const nextTag = selectLatestCompatibleTag(dep.currentTag, remoteTags, {
        includePrerelease: options.includePrerelease,
        allowMajor: options.allowMajor,
      });
      if (nextTag) {
        console.log(
          `[update] Cargo.toml: ${dep.name} ${dep.currentTag} -> ${nextTag}`,
        );
        const cargoKey = `${dep.name}\0${dep.currentTag}`;
        if (!dryRun && !replacedCargoKeys.has(cargoKey)) {
          cargoContent = replacePinnedCargoTag(
            cargoContent,
            dep.name,
            dep.currentTag,
            nextTag,
          );
          replacedCargoKeys.add(cargoKey);
          cargoTomlUpdated = true;
        }
        items.push({
          source: "Cargo.toml",
          name: dep.name,
          gitUrl: dep.gitUrl,
          currentTag: dep.currentTag,
          nextTag,
          status: "updated",
        });
      } else {
        console.log(
          `[update] Cargo.toml: ${dep.name} ${dep.currentTag} (最新)`,
        );
        items.push({
          source: "Cargo.toml",
          name: dep.name,
          gitUrl: dep.gitUrl,
          currentTag: dep.currentTag,
          nextTag: null,
          status: "up-to-date",
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[update][警告] Cargo.toml: ${dep.name} (${dep.gitUrl}) のリモートタグ取得に失敗しました: ${message}`,
      );
      items.push({
        source: "Cargo.toml",
        name: dep.name,
        gitUrl: dep.gitUrl,
        currentTag: dep.currentTag,
        nextTag: null,
        status: "error",
        error: message,
      });
    }
  }

  if (items.length === 0) {
    console.log("[update] タグ固定された Git 依存は検出されませんでした。");
  }

  const cargoUpdateCmd = isTauriCargo
    ? ["cargo", "update", "--manifest-path", "src-tauri/Cargo.toml"]
    : ["cargo", "update"];

  if (dryRun) {
    const plannedCommands: string[] = [];
    const hasPkgUpdates = items.some(
      (i) => i.source === "package.json" && i.status === "updated",
    );
    const hasCargoUpdates = items.some(
      (i) => i.source === "Cargo.toml" && i.status === "updated",
    );

    if (internalOnly) {
      if (hasPkgUpdates) plannedCommands.push("bun install");
      if (hasCargoUpdates) plannedCommands.push(cargoUpdateCmd.join(" "));
    } else {
      if (packageJsonPath) plannedCommands.push("bun update");
      if (cargoTomlPath) plannedCommands.push(cargoUpdateCmd.join(" "));
    }

    if (plannedCommands.length > 0) {
      console.log(
        `[update][dry-run] 実行予定コマンド: ${plannedCommands.join(" / ")}`,
      );
    } else {
      console.log("[update][dry-run] 実行予定コマンドはありません。");
    }

    return {
      cwd,
      dryRun,
      packageJsonPath,
      cargoTomlPath,
      items,
      packageJsonUpdated: false,
      cargoTomlUpdated: false,
    };
  }

  try {
    if (packageJsonPath && packageJsonUpdated) {
      writeFileSync(packageJsonPath, pkgContent, "utf8");
      console.log("[update] package.json を更新しました。");
    }

    if (cargoTomlPath && cargoTomlUpdated) {
      writeFileSync(cargoTomlPath, cargoContent, "utf8");
      console.log(
        `[update] ${path.relative(cwd, cargoTomlPath).replace(/\\/g, "/")} を更新しました。`,
      );
    }

    if (internalOnly) {
      if (packageJsonPath && packageJsonUpdated) {
        console.log("[update] bun install を実行して bun.lock を同期します...");
        execCmdFn(["bun", "install"], cwd);
      }
      if (cargoTomlPath && cargoTomlUpdated) {
        console.log(`[update] ${cargoUpdateCmd.join(" ")} を実行します...`);
        execCmdFn(cargoUpdateCmd, cwd);
      }
    } else {
      if (packageJsonPath) {
        console.log("[update] bun update を実行します...");
        execCmdFn(["bun", "update"], cwd);
      }
      if (cargoTomlPath) {
        console.log(`[update] ${cargoUpdateCmd.join(" ")} を実行します...`);
        execCmdFn(cargoUpdateCmd, cwd);
      }
    }
  } catch (err) {
    // コマンド実行失敗時は退避済みスナップショットから確実にロールバックしてからエラーを再送出する
    const rollbackErrors: string[] = [];
    if (packageJsonPath && originalPkgSnapshot !== null) {
      try {
        writeFileSync(packageJsonPath, originalPkgSnapshot);
      } catch (restoreErr) {
        rollbackErrors.push(
          `package.json: ${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}`,
        );
      }
    }
    if (cargoTomlPath && originalCargoSnapshot !== null) {
      try {
        writeFileSync(cargoTomlPath, originalCargoSnapshot);
      } catch (restoreErr) {
        rollbackErrors.push(
          `Cargo.toml: ${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}`,
        );
      }
    }
    if (rollbackErrors.length > 0) {
      console.error(
        `[update][エラー] ロールバック中に一部ファイルの復元に失敗しました: ${rollbackErrors.join("; ")}`,
      );
    } else {
      console.warn(
        "[update] 依存更新コマンドに失敗したため package.json / Cargo.toml を元状態へロールバックしました。",
      );
    }
    throw err;
  }

  return {
    cwd,
    dryRun,
    packageJsonPath,
    cargoTomlPath,
    items,
    packageJsonUpdated,
    cargoTomlUpdated,
  };
}

/**
 * CLI 引数をパースして `runUpdate` を実行する
 */
export function runUpdateCli(argv: string[]): void {
  const parsed = parseCliArgs(argv, {
    booleanFlags: [
      "--dry-run",
      "--pre",
      "--major",
      "--internal-only",
      "--help",
      "-h",
    ],
    valueFlags: ["--cwd"],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方: ank-update [オプション]",
        "",
        "オプション:",
        "  --dry-run        ファイル書き換え・bun update / cargo update を行わず更新予定のみ表示",
        "  --pre            安定版タグからでもプレリリースタグを候補に含める",
        "  --major          メジャーバージョンを跨ぐタグ更新を許可する",
        "  --internal-only  自社タグ固定依存のみ更新し、外部依存の更新を行わない",
        "  --cwd <DIR>      対象リポジトリディレクトリ（既定: カレントディレクトリ）",
      ].join("\n"),
    );
    return;
  }

  if (parsed.positionals.length > 0) {
    throw new Error(`予期しない位置引数です: ${parsed.positionals.join(" ")}`);
  }

  const cwd = parsed.values.get("--cwd") ?? process.cwd();

  runUpdate({
    cwd,
    dryRun: parsed.flags.has("--dry-run"),
    includePrerelease: parsed.flags.has("--pre"),
    allowMajor: parsed.flags.has("--major"),
    internalOnly: parsed.flags.has("--internal-only"),
  });
}

if (import.meta.main) {
  try {
    runUpdateCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[update][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
