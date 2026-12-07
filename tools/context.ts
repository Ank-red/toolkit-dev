#!/usr/bin/env bun
/**
 * ANKRED 共通 AI コンテキスト用 Markdown 集約ツール (`ank-context`)
 *
 * 使い方:
 *   ank-context [--out <file>] [--max-kb <n>] [--ignore <pattern>] [--ignore-basename <name>] [--cwd <dir>]
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { parseCliArgs, parseNonNegativeNumberOption } from "./cliArgs.ts";
import { loadToolkitDevConfig } from "./config.ts";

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

/**
 * 本文内の最長連続バッククォート数 + 1（最低 3）の安全なコードフェンス文字列を生成する
 */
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
const FORBIDDEN_SECRET_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
]);

/**
 * 機密ファイル（`.env` / 秘密鍵等）に該当するか判定する
 */
export function isForbiddenSecretPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  const base = path.basename(normalized).toLowerCase();
  if (!base) return true;

  if (
    (base === ".env" || base.startsWith(".env.")) &&
    base !== ".env.example" &&
    base !== ".env.sample"
  ) {
    return true;
  }

  if (FORBIDDEN_SECRET_EXTENSIONS.has(path.extname(base))) {
    return true;
  }

  if (base.includes("secret") || base.includes("credential")) {
    return true;
  }

  return false;
}

/**
 * Git 管理下および未追跡（`.gitignore` 除外済み）のファイル一覧から対象パスを絞り込む
 */
export function filterTargetFiles(
  filePaths: readonly string[],
  options: {
    extLangMap: Readonly<Record<string, string>>;
    extraIgnore: readonly string[];
    ignoreBasenames: ReadonlySet<string>;
  },
): string[] {
  return filePaths
    .map((line) => line.trim().replace(/\\/g, "/"))
    .filter((filePath) => {
      if (!filePath) return false;
      if (isForbiddenSecretPath(filePath)) return false;
      const base = path.basename(filePath);
      if (/^context.*\.md$/i.test(base)) return false;

      const ext = path.extname(filePath).toLowerCase();
      if (!(ext in options.extLangMap)) return false;

      if (DEFAULT_IGNORE_BASENAMES.has(base)) return false;
      if (options.ignoreBasenames.has(base)) return false;

      const isExtraIgnored = options.extraIgnore.some(
        (pattern) => filePath.startsWith(pattern) || filePath === pattern,
      );
      return !isExtraIgnored;
    })
    .sort();
}

/**
 * リポジトリ内の対象ファイルを 1 つの Markdown ファイルへ結合して出力する
 */
export async function generateContextMarkdown(
  options: GenerateContextOptions,
): Promise<GenerateContextResult> {
  const cwd = path.resolve(options.cwd);
  const config = loadToolkitDevConfig(cwd).context;

  const repoName = path.basename(cwd);
  const outputFile =
    options.outputFile ?? config?.outputFile ?? `context_${repoName}.md`;
  const normalizedOutputFile = outputFile
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "");
  const maxFileSizeKb = options.maxFileSizeKb ?? config?.maxFileSizeKb ?? 256;
  const maxBytes = maxFileSizeKb > 0 ? maxFileSizeKb * 1024 : Infinity;

  const extLangMap: Record<string, string> = {
    ...DEFAULT_EXT_LANG_MAP,
    ...config?.extLangMap,
    ...options.extLangMap,
  };

  const extraIgnore = [
    ...DEFAULT_EXTRA_IGNORE,
    ...(config?.extraIgnore ?? []),
    ...(options.extraIgnore ?? []),
    normalizedOutputFile,
  ];

  const ignoreBasenames = new Set<string>([
    ...(config?.ignoreBasenames ?? []),
    ...(options.ignoreBasenames ?? []),
  ]);

  const proc = Bun.spawnSync(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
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

  const gitOutput = new TextDecoder().decode(proc.stdout);
  const matchedFiles = filterTargetFiles(gitOutput.split(/\r?\n/), {
    extLangMap,
    extraIgnore,
    ignoreBasenames,
  });

  let output =
    "# ※以前のコード差分は無視して、以下の最新コードを前提にしてください\n\n";
  let fileCount = 0;
  const skippedFiles: string[] = [];

  for (const relPath of matchedFiles) {
    const absPath = path.resolve(cwd, relPath);
    if (!existsSync(absPath)) continue;

    const file = Bun.file(absPath);
    if (file.size > maxBytes) {
      console.warn(
        `⚠️ スキップ (サイズ超過 ${(file.size / 1024).toFixed(1)}KB > ${maxFileSizeKb}KB): ${relPath}`,
      );
      skippedFiles.push(relPath);
      continue;
    }

    const ext = path.extname(relPath).toLowerCase();
    const lang = extLangMap[ext] ?? "";
    const content = await file.text();

    const fence = buildMarkdownFence(content);
    output += `## ${relPath}\n\n${fence}${lang}\n${content.trimEnd()}\n${fence}\n\n`;
    fileCount++;
  }

  const outputPath = path.resolve(cwd, outputFile);
  await Bun.write(outputPath, output);
  console.log(`✅ ${fileCount} 個のファイルを ${outputFile} に出力しました`);

  return { outputPath, fileCount, skippedFiles };
}

/**
 * CLI 引数をパースして `generateContextMarkdown` を実行する
 */
export async function runContextCli(argv: string[]): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "使い方: ank-context [オプション]",
        "",
        "オプション:",
        "  --out <FILE>              出力先 Markdown ファイル名（既定: context_<ディレクトリ名>.md）",
        "  --max-kb <KB>             1 ファイルあたりの上限サイズ KB（既定: 256、0 で無制限）",
        "  --ignore <PATTERN>        追加除外パターン（複数回指定可）",
        "  --ignore-basename <NAME>  除外ファイル名（複数回指定可）",
        "  --cwd <DIR>               対象リポジトリディレクトリ（既定: カレントディレクトリ）",
      ].join("\n"),
    );
    return;
  }

  const parsed = parseCliArgs(argv, {
    booleanFlags: ["--help", "-h"],
    valueFlags: ["--cwd", "--out", "--max-kb"],
    multiValueFlags: ["--ignore", "--ignore-basename"],
  });

  if (parsed.positionals.length > 0) {
    throw new Error(`予期しない位置引数です: ${parsed.positionals.join(" ")}`);
  }

  const cwd = parsed.values.get("--cwd") ?? process.cwd();
  const outputFile = parsed.values.get("--out");
  const maxFileSizeKb = parseNonNegativeNumberOption(
    parsed.values.get("--max-kb"),
    "--max-kb",
  );
  const extraIgnore = parsed.multiValues.get("--ignore") ?? [];
  const ignoreBasenames = parsed.multiValues.get("--ignore-basename") ?? [];

  await generateContextMarkdown({
    cwd,
    outputFile,
    maxFileSizeKb,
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
