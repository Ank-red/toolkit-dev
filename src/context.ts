#!/usr/bin/env bun
/**
 * ANKRED 共通 AI コンテキスト用 Markdown 集約ツール (`ank-context`)
 *
 * 使い方: ank-context [--out <file>] [--max-kb <n>] [--ignore <pattern>]
 * [--ignore-basename <name>] [--cwd <dir>]
 */

import type { Stats } from "node:fs";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseCliArgs, parseNonNegativeNumberOption } from "./cliArgs.ts";
import { loadToolkitDevConfig } from "./config.ts";
import { resolveSafeRepoPath } from "./semver.ts";

/** 既定の対象拡張子とシンタックスハイライト言語の対応表 */
export const DEFAULT_EXT_LANG_MAP: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".svelte": "svelte",
  ".rs": "rust",
  ".toml": "toml",
  ".json": "json",
  ".html": "html",
  ".css": "css",
  ".scss": "scss",
  ".md": "markdown",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".nsh": "nsis",
};

/** 既定の除外ファイル・ディレクトリパターン（前方一致または完全一致） */
export const DEFAULT_EXTRA_IGNORE: readonly string[] = [
  ".vscode/",
  "node_modules/",
  "dist/",
  "build/",
  ".svelte-kit/",
  "target/",
  "src-tauri/icons/",
  "src-tauri/binaries/",
  "src-tauri/resources/",
  "src-tauri/gen/",
  "src-tauri/target/",
  "bun.lockb",
  "bun.lock",
  "package-lock.json",
  "Cargo.lock",
  ".release-notes.md",
];

/** サブディレクトリ内も含め basename マッチで除外する既定のロックファイル名 */
export const DEFAULT_IGNORE_BASENAMES: ReadonlySet<string> = new Set([
  "bun.lockb",
  "bun.lock",
  "package-lock.json",
  "Cargo.lock",
  "pnpm-lock.yaml",
  "yarn.lock",
]);

/** 本文内の最長連続バッククォート数 + 1（最低 3）の安全なコードフェンス文字列を生成する */
export function buildMarkdownFence(content: string): string {
  let maxRun = 0;
  for (const match of content.matchAll(/`+/g)) {
    const len = match[0].length;
    if (len > maxRun) maxRun = len;
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

/** コンテキスト生成オプション */
export interface GenerateContextOptions {
  cwd: string;
  outputFile?: string;
  maxFileSizeKb?: number;
  /** 出力 Markdown 全体の最大サイズ上限 KB（既定: 1024、0 で無制限） */
  maxTotalSizeKb?: number;
  extraIgnore?: string[];
  ignoreBasenames?: string[];
  extLangMap?: Record<string, string>;
}

/** コンテキスト生成結果 */
export interface GenerateContextResult {
  outputPath: string;
  fileCount: number;
  skippedFiles: string[];
}

/** 機密ファイル拡張子（無条件除外） */
export const FORBIDDEN_SECRET_EXTENSIONS: ReadonlySet<string> = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".age",
  ".kdbx",
  ".asc",
  ".gpg",
]);

/** 機密・保護ディレクトリ名（セグメント単位で無条件除外） */
export const FORBIDDEN_SECRET_DIRS: ReadonlySet<string> = new Set([
  ".git",
  ".worktrees",
  ".wrangler",
  "secrets",
  "private",
  "credentials",
]);

/** 機密ファイル名（無条件除外） */
export const FORBIDDEN_SECRET_BASENAMES: ReadonlySet<string> = new Set([
  ".envrc",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
]);

/** PEM / OpenSSH / age 等の秘密鍵マテリアル検出パターン */
export const PRIVATE_KEY_MATERIAL_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|AGE-SECRET-KEY-1[0-9A-Z]{50,}/;

/** 外部送信・リポジトリ混入を遮断すべき秘密トークン・認証情報の検出パターン一覧 */
export const SECRET_TOKEN_PATTERNS: ReadonlyArray<{
  readonly label: string;
  readonly pattern: RegExp;
}> = [
  {
    label: "秘密鍵ヘッダまたは age 秘密鍵",
    pattern: PRIVATE_KEY_MATERIAL_PATTERN,
  },
  {
    label: "age 秘密鍵プレフィックス (AGE-SECRET-KEY-)",
    pattern: /\bAGE-SECRET-KEY-1[0-9A-Za-z]{8,}/,
  },
  {
    label: "GitHub パーソナルアクセストークン (ghp_)",
    pattern: /\bghp_[A-Za-z0-9_]{8,}/,
  },
  {
    label: "GitHub OAuth トークン (gho_)",
    pattern: /\bgho_[A-Za-z0-9_]{8,}/,
  },
  {
    label: "GitHub Fine-grained トークン (github_pat_)",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{8,}/,
  },
  {
    label: "Slack Bot トークン (xoxb-)",
    pattern: /\bxoxb-[0-9A-Za-z]{4,}-[0-9A-Za-z-]+/,
  },
  {
    label: "Discord Webhook URL",
    pattern:
      /https?:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+/i,
  },
];

/** 文字列内に PEM / OpenSSH 形式秘密鍵ヘッダや age 秘密鍵が含まれるか判定する */
export function containsPrivateKeyMaterial(content: string): boolean {
  return PRIVATE_KEY_MATERIAL_PATTERN.test(content);
}

/** テキスト内に秘密鍵・認証トークン・追加指定の秘密値が含まれていれば、秘密値を含まない検出理由を返す */
export function findSecretMaterialReason(
  content: string,
  extraSecrets: readonly string[] = [],
): string | null {
  for (const rule of SECRET_TOKEN_PATTERNS) {
    if (rule.pattern.test(content)) {
      return rule.label;
    }
  }
  for (const secret of extraSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 6 && content.includes(trimmed)) {
      return "設定済みの秘密値（Webhook URL またはトークン本体）";
    }
  }
  return null;
}

/** 対象パスがシンボリックリンク・ジャンクションを介さないリポジトリ配下の通常ファイルであることを検証する */
export function isSafeRegularRepoFile(
  repoRoot: string,
  relPath: string,
): boolean {
  if (!repoRoot || !relPath || path.isAbsolute(relPath)) {
    return false;
  }
  const normalized = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized) return false;

  const segments = normalized.split("/");
  try {
    const absRoot = path.resolve(repoRoot);
    const rootStat = lstatSync(absRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return false;
    }

    let current = absRoot;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!seg || seg === "." || seg === "..") return false;
      current = path.join(current, seg);
      const st = lstatSync(current);
      if (st.isSymbolicLink()) return false;
      const isLast = i === segments.length - 1;
      if (isLast ? !st.isFile() : !st.isDirectory()) return false;
    }

    const realRoot = realpathSync(absRoot);
    const realTarget = realpathSync(current);
    const relToRealRoot = path.relative(realRoot, realTarget);
    return !isOutsideRootPath(relToRealRoot);
  } catch {
    return false;
  }
}

const ENV_OR_VARS_SECRET_RE =
  /^(?:\.env(?:\..+)?|.*\.env(?:\..+)?|\.dev\.vars(?:\..+)?)$/;
const ENV_TEMPLATE_SUFFIX_RE = /\.(?:example|sample|template)$/;

/** 機密ファイル（`.env` / `.dev.vars` / 秘密鍵 / 機密ディレクトリ等）に該当するか判定する */
export function isForbiddenSecretPath(filePath: string): boolean {
  const segments = filePath
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== ".");
  if (segments.length === 0) return true;

  if (
    segments
      .slice(0, -1)
      .some((seg) => FORBIDDEN_SECRET_DIRS.has(seg.toLowerCase()))
  ) {
    return true;
  }

  const base = (segments[segments.length - 1] ?? "").toLowerCase();
  if (!base) return true;

  if (ENV_OR_VARS_SECRET_RE.test(base) && !ENV_TEMPLATE_SUFFIX_RE.test(base)) {
    return true;
  }

  return (
    FORBIDDEN_SECRET_BASENAMES.has(base) ||
    FORBIDDEN_SECRET_EXTENSIONS.has(path.extname(base)) ||
    base.includes("secret") ||
    base.includes("credential")
  );
}

function matchesIgnorePattern(filePath: string, rawPattern: string): boolean {
  const normalized = rawPattern
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "");
  if (!normalized) return false;

  const isDirOnly = normalized.endsWith("/");
  const clean = normalized.replace(/\/+$/, "");
  if (!clean) return false;

  if (isDirOnly) {
    return filePath.startsWith(`${clean}/`);
  }
  return filePath === clean || filePath.startsWith(`${clean}/`);
}

function isOutsideRootPath(relativePath: string): boolean {
  return (
    relativePath.length === 0 ||
    relativePath === ".." ||
    relativePath.startsWith(`..${path.sep}`) ||
    relativePath.startsWith("../") ||
    path.isAbsolute(relativePath)
  );
}

/** Git 管理下および未追跡（`.gitignore` 除外済み）のファイル一覧から対象パスを絞り込む */
export function filterTargetFiles(
  filePaths: readonly string[],
  options: {
    extLangMap: Readonly<Record<string, string>>;
    extraIgnore: readonly string[];
    ignoreBasenames: ReadonlySet<string>;
  },
): string[] {
  return filePaths
    .map((line) =>
      line
        .trim()
        .replace(/\\/g, "/")
        .replace(/^(?:\.\/)+/, ""),
    )
    .filter((filePath) => {
      if (!filePath) return false;
      if (isForbiddenSecretPath(filePath)) return false;
      const base = path.basename(filePath);
      if (/^context.*\.md$/i.test(base)) return false;

      const ext = path.extname(filePath).toLowerCase();
      if (!(ext in options.extLangMap)) return false;

      if (DEFAULT_IGNORE_BASENAMES.has(base)) return false;
      if (options.ignoreBasenames.has(base)) return false;

      const isExtraIgnored = options.extraIgnore.some((pattern) =>
        matchesIgnorePattern(filePath, pattern),
      );
      return !isExtraIgnored;
    })
    .sort();
}

function readSafeContextSection(params: {
  cwd: string;
  realCwd: string;
  relPath: string;
  maxBytes: number;
  maxFileSizeKb: number;
  extLangMap: Readonly<Record<string, string>>;
}):
  { kind: "section"; section: string } | { kind: "skip"; recordSkip: boolean } {
  const { cwd, realCwd, relPath, maxBytes, maxFileSizeKb, extLangMap } = params;
  const absPath = path.resolve(cwd, relPath);
  const lexRel = path.relative(cwd, absPath);
  if (isOutsideRootPath(lexRel)) {
    console.warn(`⚠️ スキップ (リポジトリ外パス): ${relPath}`);
    return { kind: "skip", recordSkip: true };
  }

  let stat: Stats;
  try {
    stat = lstatSync(absPath);
  } catch {
    return { kind: "skip", recordSkip: false };
  }

  if (stat.isSymbolicLink()) {
    console.warn(`⚠️ スキップ (シンボリックリンク): ${relPath}`);
    return { kind: "skip", recordSkip: true };
  }
  if (!stat.isFile()) {
    return { kind: "skip", recordSkip: false };
  }

  let realPath: string;
  try {
    realPath = realpathSync(absPath);
  } catch {
    return { kind: "skip", recordSkip: false };
  }

  const realRel = path.relative(realCwd, realPath);
  if (isOutsideRootPath(realRel)) {
    console.warn(`⚠️ スキップ (リポジトリ外実体パス): ${relPath}`);
    return { kind: "skip", recordSkip: true };
  }
  if (isForbiddenSecretPath(realRel)) {
    console.warn(`⚠️ スキップ (機密実体パス): ${relPath}`);
    return { kind: "skip", recordSkip: true };
  }
  if (stat.size > maxBytes) {
    console.warn(
      `⚠️ スキップ (サイズ超過 ${(stat.size / 1024).toFixed(1)}KB > ${maxFileSizeKb}KB): ${relPath}`,
    );
    return { kind: "skip", recordSkip: true };
  }

  const content = readFileSync(realPath, "utf8");
  if (content.includes("\u0000")) {
    console.warn(`⚠️ スキップ (バイナリコンテンツ検出): ${relPath}`);
    return { kind: "skip", recordSkip: true };
  }
  if (containsPrivateKeyMaterial(content)) {
    console.warn(`⚠️ スキップ (秘密鍵コンテンツ検出): ${relPath}`);
    return { kind: "skip", recordSkip: true };
  }

  const ext = path.extname(relPath).toLowerCase();
  const lang = extLangMap[ext] ?? "";
  const fence = buildMarkdownFence(content);
  return {
    kind: "section",
    section: `## ${relPath}\n\n${fence}${lang}\n${content.trimEnd()}\n${fence}\n\n`,
  };
}

function resolveNonNegativeKbLimit(
  value: number,
  label: string,
): { kb: number; bytes: number } {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(
      `${label} には 0 以上の数値を指定してください: ${String(value)}`,
    );
  }
  return { kb: value, bytes: value > 0 ? value * 1024 : Infinity };
}

function listGitTrackedAndUntrackedLines(cwd: string): string[] {
  const proc = Bun.spawnSync(
    [
      "git",
      "-c",
      "core.quotePath=false",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
    ],
    {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(`git ls-files の実行に失敗しました: ${stderr}`);
  }
  return new TextDecoder().decode(proc.stdout).split(/\r?\n/);
}

function buildContextFilterSpec(
  options: GenerateContextOptions,
  config: ReturnType<typeof loadToolkitDevConfig>["context"],
  normalizedOutputFile: string,
): {
  extLangMap: Record<string, string>;
  extraIgnore: string[];
  ignoreBasenames: Set<string>;
} {
  return {
    extLangMap: {
      ...DEFAULT_EXT_LANG_MAP,
      ...config?.extLangMap,
      ...options.extLangMap,
    },
    extraIgnore: [
      ...DEFAULT_EXTRA_IGNORE,
      ...(config?.extraIgnore ?? []),
      ...(options.extraIgnore ?? []),
      normalizedOutputFile,
    ],
    ignoreBasenames: new Set<string>([
      ...(config?.ignoreBasenames ?? []),
      ...(options.ignoreBasenames ?? []),
    ]),
  };
}

/** リポジトリ内の対象ファイルを 1 つの Markdown ファイルへ結合して出力する */
export async function generateContextMarkdown(
  options: GenerateContextOptions,
): Promise<GenerateContextResult> {
  const cwd = path.resolve(options.cwd);
  const config = loadToolkitDevConfig(cwd).context;

  const repoName = path.basename(cwd);
  const outputFile =
    options.outputFile ?? config?.outputFile ?? `context_${repoName}.md`;
  const outputPath = resolveSafeRepoPath(cwd, outputFile, "--out");
  const normalizedOutputFile = path
    .relative(cwd, outputPath)
    .replace(/\\/g, "/");

  const { kb: maxFileSizeKb, bytes: maxBytes } = resolveNonNegativeKbLimit(
    options.maxFileSizeKb ?? config?.maxFileSizeKb ?? 256,
    "maxFileSizeKb",
  );
  const { kb: maxTotalSizeKb, bytes: maxTotalBytes } =
    resolveNonNegativeKbLimit(
      options.maxTotalSizeKb ?? config?.maxTotalSizeKb ?? 1024,
      "maxTotalSizeKb",
    );

  const filterSpec = buildContextFilterSpec(
    options,
    config,
    normalizedOutputFile,
  );
  const matchedFiles = filterTargetFiles(
    listGitTrackedAndUntrackedLines(cwd),
    filterSpec,
  );
  const { extLangMap } = filterSpec;

  const realCwd = realpathSync(cwd);
  const header = `# ${path.basename(realCwd)}\n\n`;
  let output = header;
  let totalBytes = Buffer.byteLength(header, "utf8");
  let fileCount = 0;
  const skippedFiles: string[] = [];

  for (const relPath of matchedFiles) {
    const entry = readSafeContextSection({
      cwd,
      realCwd,
      relPath,
      maxBytes,
      maxFileSizeKb,
      extLangMap,
    });
    if (entry.kind === "skip") {
      if (entry.recordSkip) skippedFiles.push(relPath);
      continue;
    }

    const sectionBytes = Buffer.byteLength(entry.section, "utf8");
    if (totalBytes + sectionBytes > maxTotalBytes) {
      console.warn(
        `⚠️ スキップ (総出力サイズ上限超過 ${((totalBytes + sectionBytes) / 1024).toFixed(1)}KB > ${maxTotalSizeKb}KB): ${relPath}`,
      );
      skippedFiles.push(relPath);
      continue;
    }

    output += entry.section;
    totalBytes += sectionBytes;
    fileCount++;
  }

  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, output, "utf8");
  console.log(`✅ ${fileCount} 個のファイルを ${outputFile} に出力しました`);

  return { outputPath, fileCount, skippedFiles };
}

/** CLI 引数をパースして `generateContextMarkdown` を実行する */
export async function runContextCli(argv: string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    booleanFlags: ["--help", "-h"],
    valueFlags: ["--cwd", "--out", "--max-kb", "--max-total-kb"],
    multiValueFlags: ["--ignore", "--ignore-basename"],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方: ank-context [オプション]",
        "",
        "オプション:",
        "  --out <FILE>              出力先 Markdown ファイル名（既定: context_<ディレクトリ名>.md）",
        "  --max-kb <KB>             1 ファイルあたりの上限サイズ KB（既定: 256、0 で無制限）",
        "  --max-total-kb <KB>       総出力サイズ上限 KB（既定: 1024、0 で無制限）",
        "  --ignore <PATTERN>        追加除外パターン（複数回指定可）",
        "  --ignore-basename <NAME>  除外ファイル名（複数回指定可）",
        "  --cwd <DIR>               対象リポジトリディレクトリ（既定: カレントディレクトリ）",
      ].join("\n"),
    );
    return;
  }

  if (parsed.positionals.length > 0) {
    throw new Error(`予期しない位置引数です: ${parsed.positionals.join(" ")}`);
  }

  const cwd = parsed.values.get("--cwd") ?? process.cwd();
  const outputFile = parsed.values.get("--out");
  const maxFileSizeKb = parseNonNegativeNumberOption(
    parsed.values.get("--max-kb"),
    "--max-kb",
  );
  const maxTotalSizeKb = parseNonNegativeNumberOption(
    parsed.values.get("--max-total-kb"),
    "--max-total-kb",
  );
  const extraIgnore = parsed.multiValues.get("--ignore") ?? [];
  const ignoreBasenames = parsed.multiValues.get("--ignore-basename") ?? [];

  await generateContextMarkdown({
    cwd,
    outputFile,
    maxFileSizeKb,
    maxTotalSizeKb,
    extraIgnore: extraIgnore.length > 0 ? extraIgnore : undefined,
    ignoreBasenames: ignoreBasenames.length > 0 ? ignoreBasenames : undefined,
  });
}

if (import.meta.main) {
  try {
    await runContextCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[context][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
