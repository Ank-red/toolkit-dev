#!/usr/bin/env bun
/**
 * ANKRED 共通依存更新自動化ツール (`ank-update`)
 *
 * 使い方:
 *   ank-update [--dry-run] [--internal-only] [--cwd <dir>]
 *
 * 機能:
 *   1. package.json の自社 Git 依存（`github:Ank-red/<repo>#...` / `git+https://github.com/Ank-red/<repo>...`）を
 *      `github:Ank-red/<repo>#prime` へ統一する
 *   2. Cargo.toml の自社 Git 依存（`git = "https://github.com/Ank-red/..."`）の `tag` / `rev` / `branch` を
 *      `branch = "prime"` へ統一する
 *   3. `.github/workflows/*.yml` に残る `github:Ank-red/<repo>#<ref>` 参照を `#prime` へ統一する
 *   4. bun update / cargo update でロックファイルを `prime` の最新 HEAD および外部依存の最新へ同期する
 *   5. いずれかのコマンドが失敗した場合は、書き換えたマニフェスト・ワークフロー・ロックファイルを実行前の内容へ戻す
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseCliArgs } from "./cliArgs.ts";

/** 自社リポジトリの GitHub オーナー名 */
export const INTERNAL_OWNER = "Ank-red";
/** 自社依存が追従するブランチ名 */
export const TRACKING_BRANCH = "prime";

/** package.json 内で検出された自社 Git 依存 */
export interface InternalPackageJsonDep {
  section: string;
  name: string;
  /** 記述されている依存指定文字列そのもの */
  spec: string;
  /** `<owner>/<repo>` */
  repo: string;
  /** `#` 以降の参照（タグ・ブランチ・コミット）。未指定は null */
  currentRef: string | null;
}

/** Cargo.toml 内の Git 依存の参照種別 */
export type CargoRefKind = "tag" | "rev" | "branch";

/** Cargo.toml 内で検出された自社 Git 依存 */
export interface InternalCargoDep {
  name: string;
  gitUrl: string;
  refKind: CargoRefKind | null;
  currentRef: string | null;
}

/** ワークフロー内で検出された自社 Git 参照 */
export interface WorkflowRefChange {
  /** `<owner>/<repo>` */
  repo: string;
  from: string;
}

/** 個別依存の処理結果 */
export interface InternalDepUpdateItem {
  source: "package.json" | "Cargo.toml" | "workflow";
  /** 依存名（ワークフローの場合は `<owner>/<repo>`） */
  name: string;
  /** 対象ファイル（cwd からの相対パス） */
  file: string;
  /** 変更前の参照（未指定は null） */
  from: string | null;
  /** `retargeted`: `prime` へ書き換えた / `tracking`: 既に `prime` 追従 */
  status: "retargeted" | "tracking";
}

/** 依存更新実行オプション */
export interface UpdateOptions {
  cwd: string;
  dryRun?: boolean;
  /** 自社依存のみ更新し、外部依存のバージョンは据え置く */
  internalOnly?: boolean;
  /** パッケージマネージャ更新コマンド実行の差し替えフック（テスト用） */
  runCommand?: (cmd: string[], cwd: string) => void;
}

/** 依存更新実行結果 */
export interface UpdateResult {
  cwd: string;
  dryRun: boolean;
  packageJsonPath: string | null;
  cargoTomlPath: string | null;
  items: InternalDepUpdateItem[];
  /** 書き換えたファイル（cwd からの相対パス） */
  changedFiles: string[];
  /** 実行した（dry-run では実行予定の）コマンド */
  commands: string[][];
}

const PKG_DEP_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

const REPO_NAME = "[A-Za-z0-9_.-]+";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ownerPattern(owner: string): string {
  return escapeRegExp(owner);
}

/**
 * 自社依存の正規化済み指定文字列（`github:<owner>/<repo>#prime`）を返す
 */
export function toTrackingSpec(repo: string): string {
  return `github:${repo}#${TRACKING_BRANCH}`;
}

/**
 * `package.json` の依存指定文字列が自社 Git 依存であれば `<owner>/<repo>` と参照を返す
 */
export function parseInternalPackageSpec(
  spec: string,
  owner = INTERNAL_OWNER,
): { repo: string; ref: string | null } | null {
  const o = ownerPattern(owner);
  const github = new RegExp(`^github:(${o})/(${REPO_NAME}?)(?:#(.+))?$`, "i");
  const https = new RegExp(
    `^git\\+https://github\\.com/(${o})/(${REPO_NAME}?)(?:\\.git)?(?:#(.+))?$`,
    "i",
  );
  const m = github.exec(spec) ?? https.exec(spec);
  if (!m?.[1] || !m[2]) return null;
  return { repo: `${m[1]}/${m[2]}`, ref: m[3] ?? null };
}

/**
 * `package.json` 内の自社 Git 依存を検出する
 *
 * `link:` / `file:` / `workspace:` や npm レジストリ依存は対象外とする。
 */
export function findInternalPackageJsonDeps(
  pkgContent: string,
  owner = INTERNAL_OWNER,
): InternalPackageJsonDep[] {
  const parsed: unknown = JSON.parse(pkgContent);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return [];
  }

  const root = parsed as Record<string, unknown>;
  const results: InternalPackageJsonDep[] = [];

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
      const internal = parseInternalPackageSpec(rawSpec, owner);
      if (!internal) continue;
      results.push({
        section,
        name,
        spec: rawSpec,
        repo: internal.repo,
        currentRef: internal.ref,
      });
    }
  }

  return results;
}

/**
 * `package.json` 文字列内の依存指定 `spec` を `nextSpec` へピンポイント置換する（書式・改行は維持）
 */
export function replacePackageJsonSpec(
  pkgContent: string,
  spec: string,
  nextSpec: string,
): string {
  const targetLiteral = JSON.stringify(spec);
  if (!pkgContent.includes(targetLiteral)) {
    throw new Error(
      `package.json 内に置換対象の依存指定が見つかりません: ${spec}`,
    );
  }
  return pkgContent.replaceAll(targetLiteral, JSON.stringify(nextSpec));
}

// ---------------------------------------------------------------------------
// Cargo.toml
// ---------------------------------------------------------------------------

const CARGO_DEP_SECTION_RE =
  /^\[(?:(?:dev-|build-)?dependencies|workspace\.dependencies|target\.[^\]]+\.(?:(?:dev-|build-)?dependencies))\]$/;

const CARGO_DEP_SUBTABLE_RE =
  /^\[(?:(?:dev-|build-)?dependencies|workspace\.dependencies|target\.[^\]]+\.(?:(?:dev-|build-)?dependencies))\.(?:["']([A-Za-z0-9_-]+)["']|([A-Za-z0-9_-]+))\]$/;

const CARGO_GIT_RE = /\bgit\s*=\s*(["'])(https:\/\/github\.com\/[^"']+)\1/;

const CARGO_REF_RE = /\b(tag|rev|branch)\s*=\s*(["'])([^"']*)\2/;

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

function countBraceDelta(code: string): number {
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

/** Cargo.toml 内の Git 依存エントリ（行範囲付き） */
interface CargoGitEntry {
  name: string;
  kind: "inline" | "subtable";
  /** エントリ本体の行範囲（両端含む、0 始まり） */
  startLine: number;
  endLine: number;
}

/**
 * Cargo.toml を走査し、依存セクション内のエントリと行範囲を列挙する
 */
function scanCargoEntries(lines: readonly string[]): CargoGitEntry[] {
  const entries: CargoGitEntry[] = [];
  let mode: "none" | "section" | "subtable" = "none";
  let subtable: CargoGitEntry | null = null;
  let inline: CargoGitEntry | null = null;
  let inlineDepth = 0;

  const closeSubtable = (lastLine: number) => {
    if (subtable) {
      subtable.endLine = lastLine;
      entries.push(subtable);
      subtable = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const code = splitTomlCodeAndComment(lines[i] ?? "").code;
    const trimmed = code.trim();
    if (!trimmed) continue;

    if (inline) {
      inlineDepth += countBraceDelta(code);
      if (inlineDepth <= 0) {
        inline.endLine = i;
        entries.push(inline);
        inline = null;
        inlineDepth = 0;
      }
      continue;
    }

    if (trimmed.startsWith("[")) {
      closeSubtable(i - 1);
      const sub = CARGO_DEP_SUBTABLE_RE.exec(trimmed);
      const subName = sub?.[1] ?? sub?.[2];
      if (subName) {
        mode = "subtable";
        subtable = {
          name: subName,
          kind: "subtable",
          startLine: i + 1,
          endLine: i,
        };
      } else {
        mode = CARGO_DEP_SECTION_RE.test(trimmed) ? "section" : "none";
      }
      continue;
    }

    if (mode !== "section") continue;

    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 0) continue;
    const depName = trimmed
      .slice(0, eqIdx)
      .trim()
      .replace(/^(["'])([A-Za-z0-9_-]+)\1$/, "$2");
    if (!depName || depName.includes(" ")) continue;

    const delta = countBraceDelta(trimmed.slice(eqIdx + 1));
    const entry: CargoGitEntry = {
      name: depName,
      kind: "inline",
      startLine: i,
      endLine: i,
    };
    if (delta > 0) {
      inline = entry;
      inlineDepth = delta;
    } else {
      entries.push(entry);
    }
  }

  closeSubtable(lines.length - 1);
  if (inline) {
    (inline as CargoGitEntry).endLine = lines.length - 1;
    entries.push(inline);
  }
  return entries;
}

function entryCode(lines: readonly string[], entry: CargoGitEntry): string {
  const parts: string[] = [];
  for (let i = entry.startLine; i <= entry.endLine; i++) {
    parts.push(splitTomlCodeAndComment(lines[i] ?? "").code);
  }
  return parts.join("\n");
}

function isInternalGitUrl(url: string, owner: string): boolean {
  return new RegExp(
    `^https://github\\.com/${ownerPattern(owner)}/${REPO_NAME}$`,
    "i",
  ).test(url);
}

/**
 * `Cargo.toml` 内の自社 Git 依存（単一行／複数行インラインテーブル・`[dependencies.<name>]` 形式）を検出する
 */
export function findInternalCargoDeps(
  cargoContent: string,
  owner = INTERNAL_OWNER,
): InternalCargoDep[] {
  const lines = cargoContent.split(/\r?\n/);
  const results: InternalCargoDep[] = [];
  for (const entry of scanCargoEntries(lines)) {
    const code = entryCode(lines, entry);
    const git = CARGO_GIT_RE.exec(code);
    if (!git?.[2] || !isInternalGitUrl(git[2], owner)) continue;
    const ref = CARGO_REF_RE.exec(code);
    results.push({
      name: entry.name,
      gitUrl: git[2],
      refKind: (ref?.[1] as CargoRefKind | undefined) ?? null,
      currentRef: ref?.[3] ?? null,
    });
  }
  return results;
}

/**
 * `Cargo.toml` 内の自社 Git 依存の参照を `branch = "prime"` へ統一する
 *
 * - `tag` / `rev` / `branch` のいずれかがあれば置換し、無ければ `git = "..."` の直後に追加する
 * - 同一クレートが複数セクションに存在する場合は全箇所を書き換える
 * - コメント（`# ...` 以降）は書き換えない
 */
export function retargetCargoDeps(
  cargoContent: string,
  owner = INTERNAL_OWNER,
): string {
  const eol = cargoContent.includes("\r\n") ? "\r\n" : "\n";
  const lines = cargoContent.split(/\r?\n/);
  const branchValue = (quote: string) =>
    `branch = ${quote}${TRACKING_BRANCH}${quote}`;

  // 行の挿入で後続エントリの行番号がずれないよう末尾から処理する
  for (const entry of scanCargoEntries(lines).reverse()) {
    const code = entryCode(lines, entry);
    const git = CARGO_GIT_RE.exec(code);
    if (!git?.[2] || !isInternalGitUrl(git[2], owner)) continue;
    const ref = CARGO_REF_RE.exec(code);
    if (ref?.[1] === "branch" && ref[3] === TRACKING_BRANCH) continue;

    for (let i = entry.startLine; i <= entry.endLine; i++) {
      const { code: lineCode, comment } = splitTomlCodeAndComment(
        lines[i] ?? "",
      );
      if (ref) {
        if (!CARGO_REF_RE.test(lineCode)) continue;
        lines[i] =
          lineCode.replace(CARGO_REF_RE, (_m, _k, quote: string) =>
            branchValue(quote),
          ) + comment;
        break;
      }
      const gitMatch = CARGO_GIT_RE.exec(lineCode);
      if (!gitMatch) continue;
      const quote = gitMatch[1] ?? '"';
      if (entry.kind === "subtable") {
        const indent = /^\s*/.exec(lineCode)?.[0] ?? "";
        lines.splice(i + 1, 0, `${indent}${branchValue(quote)}`);
      } else {
        lines[i] =
          lineCode.replace(CARGO_GIT_RE, (m) => `${m}, ${branchValue(quote)}`) +
          comment;
      }
      break;
    }
  }

  return lines.join(eol);
}

// ---------------------------------------------------------------------------
// GitHub Actions workflows
// ---------------------------------------------------------------------------

/**
 * ワークフロー内の `github:<owner>/<repo>#<ref>` 参照を `#prime` へ統一する
 */
export function retargetWorkflowRefs(
  content: string,
  owner = INTERNAL_OWNER,
): { content: string; changes: WorkflowRefChange[] } {
  const changes: WorkflowRefChange[] = [];
  const re = new RegExp(
    `github:(${ownerPattern(owner)}/${REPO_NAME}?)#([A-Za-z0-9_.\\-/]+)`,
    "gi",
  );
  const next = content.replace(re, (match, repo: string, ref: string) => {
    if (ref === TRACKING_BRANCH) return match;
    changes.push({ repo, from: ref });
    return `github:${repo}#${TRACKING_BRANCH}`;
  });
  return { content: next, changes };
}

function listWorkflowFiles(cwd: string): string[] {
  const dir = path.join(cwd, ".github", "workflows");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && /\.ya?ml$/i.test(d.name))
    .map((d) => path.join(dir, d.name))
    .sort();
}

// ---------------------------------------------------------------------------
// runUpdate
// ---------------------------------------------------------------------------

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

function toRel(cwd: string, file: string): string {
  return path.relative(cwd, file).replaceAll("\\", "/");
}

/**
 * プロジェクト内の自社依存を `prime` 追従へ統一し、ロックファイルを最新化する
 */
export function runUpdate(options: UpdateOptions): UpdateResult {
  const cwd = path.resolve(options.cwd);
  const dryRun = options.dryRun === true;
  const internalOnly = options.internalOnly === true;
  const execCmdFn = options.runCommand ?? runCmd;

  const pkgCandidate = path.join(cwd, "package.json");
  const packageJsonPath = existsSync(pkgCandidate) ? pkgCandidate : null;

  const tauriCargo = path.join(cwd, "src-tauri", "Cargo.toml");
  const rootCargo = path.join(cwd, "Cargo.toml");
  const isTauriCargo = existsSync(tauriCargo);
  const cargoTomlPath = isTauriCargo
    ? tauriCargo
    : existsSync(rootCargo)
      ? rootCargo
      : null;

  const items: InternalDepUpdateItem[] = [];
  const pendingWrites = new Map<string, string>();

  // package.json
  const pkgDeps: InternalPackageJsonDep[] = [];
  if (packageJsonPath) {
    let pkgContent = readFileSync(packageJsonPath, "utf8");
    const file = toRel(cwd, packageJsonPath);
    pkgDeps.push(...findInternalPackageJsonDeps(pkgContent));
    const replacedSpecs = new Set<string>();
    for (const dep of pkgDeps) {
      const next = toTrackingSpec(dep.repo);
      if (dep.spec === next) {
        items.push({
          source: "package.json",
          name: dep.name,
          file,
          from: dep.currentRef,
          status: "tracking",
        });
        continue;
      }
      if (!replacedSpecs.has(dep.spec)) {
        pkgContent = replacePackageJsonSpec(pkgContent, dep.spec, next);
        replacedSpecs.add(dep.spec);
      }
      items.push({
        source: "package.json",
        name: dep.name,
        file,
        from: dep.currentRef,
        status: "retargeted",
      });
    }
    if (
      items.some(
        (i) => i.source === "package.json" && i.status === "retargeted",
      )
    ) {
      pendingWrites.set(packageJsonPath, pkgContent);
    }
  }

  // Cargo.toml
  const cargoDeps: InternalCargoDep[] = [];
  if (cargoTomlPath) {
    const cargoContent = readFileSync(cargoTomlPath, "utf8");
    const file = toRel(cwd, cargoTomlPath);
    cargoDeps.push(...findInternalCargoDeps(cargoContent));
    const seen = new Set<string>();
    for (const dep of cargoDeps) {
      const tracking =
        dep.refKind === "branch" && dep.currentRef === TRACKING_BRANCH;
      const key = `${dep.name}\0${dep.currentRef ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        source: "Cargo.toml",
        name: dep.name,
        file,
        from:
          dep.currentRef === null ? null : `${dep.refKind}=${dep.currentRef}`,
        status: tracking ? "tracking" : "retargeted",
      });
    }
    const next = retargetCargoDeps(cargoContent);
    if (next !== cargoContent) pendingWrites.set(cargoTomlPath, next);
  }

  // workflows
  for (const wf of listWorkflowFiles(cwd)) {
    const content = readFileSync(wf, "utf8");
    const res = retargetWorkflowRefs(content);
    if (res.changes.length === 0) continue;
    for (const change of res.changes) {
      items.push({
        source: "workflow",
        name: change.repo,
        file: toRel(cwd, wf),
        from: change.from,
        status: "retargeted",
      });
    }
    pendingWrites.set(wf, res.content);
  }

  for (const item of items) {
    const arrow =
      item.status === "retargeted"
        ? `${item.from ?? "(参照なし)"} -> ${TRACKING_BRANCH}`
        : `${TRACKING_BRANCH}（追従済み）`;
    console.log(`[update] ${item.file}: ${item.name} ${arrow}`);
  }
  if (items.length === 0) {
    console.log("[update] 自社 Git 依存は検出されませんでした。");
  }

  // 実行するコマンド
  const commands: string[][] = [];
  const cargoManifestArgs = isTauriCargo
    ? ["--manifest-path", "src-tauri/Cargo.toml"]
    : [];
  if (internalOnly) {
    const names = [...new Set(pkgDeps.map((d) => d.name))];
    if (names.length > 0) commands.push(["bun", "update", ...names]);
    const crates = [...new Set(cargoDeps.map((d) => d.name))];
    if (crates.length > 0) {
      commands.push([
        "cargo",
        "update",
        ...cargoManifestArgs,
        ...crates.flatMap((c) => ["-p", c]),
      ]);
    }
  } else {
    if (packageJsonPath) commands.push(["bun", "update"]);
    if (cargoTomlPath) commands.push(["cargo", "update", ...cargoManifestArgs]);
  }

  const changedFiles = [...pendingWrites.keys()].map((f) => toRel(cwd, f));

  if (dryRun) {
    console.log(
      "[update] --dry-run モードのためファイル書き換えおよびパッケージ更新は行いません。",
    );
    console.log(
      commands.length > 0
        ? `[update][dry-run] 実行予定コマンド: ${commands.map((c) => c.join(" ")).join(" / ")}`
        : "[update][dry-run] 実行予定コマンドはありません。",
    );
    return {
      cwd,
      dryRun,
      packageJsonPath,
      cargoTomlPath,
      items,
      changedFiles,
      commands,
    };
  }

  // 失敗時に戻すファイル（書き換え対象とロックファイル）の実行前スナップショット
  const snapshotTargets = new Set<string>(pendingWrites.keys());
  for (const lock of ["bun.lock", "bun.lockb"]) {
    snapshotTargets.add(path.join(cwd, lock));
  }
  if (cargoTomlPath) {
    snapshotTargets.add(path.join(path.dirname(cargoTomlPath), "Cargo.lock"));
  }
  const snapshots = new Map<string, Buffer | null>();
  for (const file of snapshotTargets) {
    snapshots.set(file, existsSync(file) ? readFileSync(file) : null);
  }

  try {
    for (const [file, content] of pendingWrites) {
      writeFileSync(file, content, "utf8");
      console.log(`[update] ${toRel(cwd, file)} を更新しました。`);
    }
    for (const cmd of commands) {
      console.log(`[update] ${cmd.join(" ")} を実行します...`);
      execCmdFn(cmd, cwd);
    }
  } catch (err) {
    const rollbackErrors: string[] = [];
    for (const [file, original] of snapshots) {
      if (original === null) continue;
      try {
        writeFileSync(file, original);
      } catch (restoreErr) {
        rollbackErrors.push(
          `${toRel(cwd, file)}: ${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}`,
        );
      }
    }
    if (rollbackErrors.length > 0) {
      console.error(
        `[update][エラー] ロールバック中に一部ファイルの復元に失敗しました: ${rollbackErrors.join("; ")}`,
      );
    } else {
      console.warn(
        "[update] 依存更新に失敗したため、マニフェスト・ワークフロー・ロックファイルを実行前の内容へ戻しました。",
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
    changedFiles,
    commands,
  };
}

/**
 * CLI 引数をパースして `runUpdate` を実行する
 */
export function runUpdateCli(argv: string[]): void {
  const parsed = parseCliArgs(argv, {
    booleanFlags: ["--dry-run", "--internal-only", "--help", "-h"],
    valueFlags: ["--cwd"],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方: ank-update [オプション]",
        "",
        `自社 Git 依存（package.json / Cargo.toml / .github/workflows）を #${TRACKING_BRANCH} 追従へ統一し、`,
        "bun update / cargo update でロックファイルを最新化します。",
        "",
        "オプション:",
        "  --dry-run        ファイル書き換え・コマンド実行を行わず変更予定のみ表示",
        "  --internal-only  自社依存のみ更新し、外部依存のバージョンは据え置く",
        "  --cwd <DIR>      対象リポジトリディレクトリ（既定: カレントディレクトリ）",
      ].join("\n"),
    );
    return;
  }

  if (parsed.positionals.length > 0) {
    throw new Error(`予期しない位置引数です: ${parsed.positionals.join(" ")}`);
  }

  runUpdate({
    cwd: parsed.values.get("--cwd") ?? process.cwd(),
    dryRun: parsed.flags.has("--dry-run"),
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
