#!/usr/bin/env bun
/**
 * 安全なリポジトリファイル・モジュール一覧サマリー CLI (`ank-files` / `ank-dev files`)
 *
 * AI エージェントや開発者がシェル独自のファイル列挙ワンライナーを組み立てずに、
 * 機密パス（`.env` / 秘密鍵等）と生成物ディレクトリを自動除外した上で
 * レイヤー・行数・公開シンボル数・先頭 doc 要約を 1 コマンドで把握できるようにする。
 *
 * 使い方:
 *   ank-files [dir] [--dir <path>] [--layer <layer>] [--ext <.ts>] [--json] [--help|-h]
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { EXCLUDED_ARCHITECTURE_DIRS } from "./architecture.ts";
import { cleanDocLine } from "./architectureFormat.ts";
import { parseCliArgs } from "./cliArgs.ts";
import { isForbiddenSecretPath } from "./context.ts";

/** 走査対象外のバイナリ・ロックファイル拡張子 */
const BINARY_OR_LOCK_EXTENSIONS: ReadonlySet<string> = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".wasm",
  ".zip",
  ".gz",
  ".tar",
  ".pdf",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".lockb",
  ".icns",
]);

/** 1 ファイル分の構造サマリーレコード */
export interface RepoFileSummary {
  /** リポジトリルートからの POSIX 相対パス */
  readonly relPath: string;
  /** 分類されたレイヤー名（例: `src/core`, `src/states`, `tests`, `root`） */
  readonly layer: string;
  /** ファイル総行数 */
  readonly lines: number;
  /** 検出された公開宣言（`export` / `pub`）の件数 */
  readonly exportsCount: number;
  /** 先頭 doc コメントまたは見出しの 1 行要約 */
  readonly summary: string;
}

/** `listRepositoryFiles` のフィルタオプション */
export interface ListRepoFilesOptions {
  /** 走査対象ディレクトリ（既定: カレント） */
  readonly dir?: string;
  /** レイヤー名の前方一致または完全一致フィルタ */
  readonly layer?: string;
  /** 拡張子フィルタ（例: `.ts`, `.svelte`, `.rs`） */
  readonly ext?: string;
}

function toPosix(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function classifyRepoFileLayer(relPath: string): string {
  const parts = relPath.split("/");
  if (parts.length === 1) return "root";
  if (relPath.startsWith("src-tauri/src/")) return "src-tauri/src";
  if (relPath.startsWith("src-tauri/")) return "src-tauri";
  if (parts[0] === "src") {
    return parts.length >= 3 && parts[1] ? `src/${parts[1]}` : "src";
  }
  return parts[0] ?? "other";
}

function walkSafeFiles(
  rootDir: string,
  currentDir: string,
  out: string[],
): void {
  if (!existsSync(currentDir) || !statSync(currentDir).isDirectory()) return;
  const entries = readdirSync(currentDir, { withFileTypes: true }).sort(
    (a, b) => a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (EXCLUDED_ARCHITECTURE_DIRS.has(entry.name)) continue;
    const absPath = path.join(currentDir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      walkSafeFiles(rootDir, absPath, out);
      continue;
    }
    if (!entry.isFile()) continue;
    const rel = toPosix(path.relative(rootDir, absPath));
    if (isForbiddenSecretPath(rel)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (BINARY_OR_LOCK_EXTENSIONS.has(ext)) continue;
    if (entry.name === "bun.lock" || entry.name === "Cargo.lock") continue;
    out.push(rel);
  }
}

function countExportedDeclarations(
  lines: readonly string[],
  ext: string,
): number {
  let count = 0;
  const isRust = ext === ".rs";
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (isRust) {
      if (
        /^pub(?:\([^)]+\))?\s+(?:async\s+)?(?:fn|struct|enum|trait|type|const|mod)\b/.test(
          trimmed,
        )
      ) {
        count += 1;
      }
    } else if (
      /^export\s+(?:default\b|(?:declare\s+)?(?:async\s+)?(?:function|class|abstract\s+class|interface|type|const|let|enum)\b)/.test(
        trimmed,
      )
    ) {
      count += 1;
    }
  }
  return count;
}

function extractJsDocSummary(lines: readonly string[]): string {
  let idx = 0;
  if (lines[0]?.startsWith("#!")) idx = 1;
  while (idx < lines.length && !(lines[idx] ?? "").trim()) idx += 1;
  if (!(lines[idx] ?? "").trim().startsWith("/**")) return "";

  for (let j = idx; j < Math.min(lines.length, idx + 15); j += 1) {
    const cleaned = cleanDocLine(lines[j] ?? "");
    if (cleaned && !cleaned.startsWith("@")) return cleaned;
    if ((lines[j] ?? "").includes("*/")) break;
  }
  return "";
}

function extractFileSummary(lines: readonly string[], ext: string): string {
  if (ext === ".md") {
    for (const line of lines.slice(0, 20)) {
      const match = /^#\s+(.+)$/.exec(line.trim());
      if (match?.[1]) return match[1].trim();
    }
    return "";
  }
  if (ext === ".rs") {
    for (const line of lines.slice(0, 12)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (!trimmed.startsWith("//!")) break;
      const cleaned = cleanDocLine(trimmed);
      if (cleaned) return cleaned;
    }
    return "";
  }
  if (ext === ".svelte") {
    const first = (lines[0] ?? "").trim();
    const htmlComment = /^<!--\s*(.+?)\s*-->$/.exec(first);
    if (htmlComment?.[1]) return htmlComment[1].trim();
    const scriptIdx = lines.findIndex((l) => /<script\b/i.test(l));
    if (scriptIdx >= 0) {
      return extractJsDocSummary(lines.slice(scriptIdx + 1));
    }
    return "";
  }
  return extractJsDocSummary(lines);
}

function normalizeExtFilter(rawExt: string | undefined): string | undefined {
  if (!rawExt) return undefined;
  return rawExt.startsWith(".") ? rawExt : `.${rawExt}`;
}

/**
 * 指定リポジトリ内の安全なテキスト・ソースファイルを走査し、レイヤー・行数・要約一覧を返す
 */
export function listRepositoryFiles(
  options: ListRepoFilesOptions = {},
): RepoFileSummary[] {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const layerFilter = options.layer?.trim();
  const extFilter = normalizeExtFilter(options.ext?.trim().toLowerCase());

  const relFiles: string[] = [];
  walkSafeFiles(rootDir, rootDir, relFiles);

  const summaries: RepoFileSummary[] = [];
  for (const relPath of relFiles) {
    const layer = classifyRepoFileLayer(relPath);
    if (
      layerFilter &&
      layer !== layerFilter &&
      !layer.startsWith(`${layerFilter}/`)
    ) {
      continue;
    }
    const ext = path.extname(relPath).toLowerCase();
    if (extFilter && !relPath.toLowerCase().endsWith(extFilter)) {
      continue;
    }

    let content: string;
    try {
      content = readFileSync(path.join(rootDir, relPath), "utf8");
    } catch {
      continue;
    }
    if (content.includes("\u0000")) continue;

    const lines = content.split(/\r?\n/);
    summaries.push({
      relPath,
      layer,
      lines: lines.length,
      exportsCount: countExportedDeclarations(lines, ext),
      summary: extractFileSummary(lines, ext),
    });
  }

  return summaries;
}

/**
 * `ank-files` / `ank-dev files` CLI エントリポイント
 */
export function runFilesCli(argv: string[]): void {
  const parsed = parseCliArgs(argv, {
    booleanFlags: ["--json", "--help", "-h"],
    valueFlags: ["--dir", "--layer", "--ext"],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方:",
        "  ank-files [dir] [--dir <path>] [--layer <layer>] [--ext <.ts>] [--json]",
        "",
        "オプション:",
        "  --dir <path>     走査対象リポジトリ（位置引数または既定: .）",
        "  --layer <name>   レイヤー名フィルタ（例: src/core, src/states, tests）",
        "  --ext <ext>      拡張子フィルタ（例: .ts, .svelte, .svelte.ts, .rs）",
        "  --json           構造化 JSON 配列として標準出力へ出力",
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
  const items = listRepositoryFiles({
    dir,
    layer: parsed.values.get("--layer"),
    ext: parsed.values.get("--ext"),
  });

  if (parsed.flags.has("--json")) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }

  const totalLines = items.reduce((acc, item) => acc + item.lines, 0);
  console.log(
    `[ank-files] ${path.resolve(dir)} — ${items.length} ファイル / 計 ${totalLines.toLocaleString("en-US")} 行`,
  );
  for (const item of items) {
    const expLabel =
      item.exportsCount > 0 ? `, ${item.exportsCount} exports` : "";
    const docLabel = item.summary ? ` — ${item.summary}` : "";
    console.log(
      `  [${item.layer}] ${item.relPath} (${item.lines} 行${expLabel})${docLabel}`,
    );
  }
}

if (import.meta.main) {
  try {
    runFilesCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[ank-files][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
