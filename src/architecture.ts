#!/usr/bin/env bun
/**
 * リポジトリ構成・公開 API 仕様書自動生成 CLI (`ank-architecture` / `ank-dev architecture`)
 *
 * 指定リポジトリを走査し、`README/ARCHITECTURE.md` を決定論的に生成する。
 * 既存の `<!-- manual:start -->` 〜 `<!-- manual:end -->` ブロックはそのまま保持する。
 *
 * 使い方:
 *   ank-architecture [dir] [--dir <path>] [--output <path>] [--check]
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseCliArgs } from "./cliArgs.ts";

/** 走査から除外するディレクトリ名集合 */
export const EXCLUDED_ARCHITECTURE_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  "target",
  "dist",
  "build",
  ".svelte-kit",
  ".svelte-check",
  ".astro",
  ".wrangler",
  ".git",
  ".worktrees",
  "context",
  "PHT_Metadata",
]);

/** 1 ファイル超過警告の既定行数しきい値 */
export const MAX_RECOMMENDED_FILE_LINES = 800;

/** Mermaid 図でモジュール単位を層集約へ切り替えるノード数しきい値 */
export const MAX_MERMAID_MODULE_NODES = 30;

/** 解析対象ファイルの拡張子集合 */
const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".rs",
]);

/** 手動記述保護ブロック開始マーカー */
const MANUAL_START_MARKER = "<!-- manual:start -->";
/** 手動記述保護ブロック終了マーカー */
const MANUAL_END_MARKER = "<!-- manual:end -->";

/** 公開型カタログの 1 項目 */
export interface PublicTypeEntry {
  /** 型定義の種類 */
  kind:
    "interface" | "type" | "discriminated-union" | "pub struct" | "pub enum";
  /** 公開シンボル名 */
  name: string;
  /** 定義元ファイルの相対パス（`/` 区切り） */
  file: string;
  /** 直前 doc コメントの 1 行要約（未記載時は空文字） */
  doc: string;
}

/** 公開関数・Tauri コマンドの 1 項目 */
export interface PublicFunctionEntry {
  /** 要素の種類 */
  kind: "function" | "tauri-command" | "pub fn";
  /** 公開関数／コマンド名 */
  name: string;
  /** 正規化済みの 1 行シグネチャ */
  signature: string;
  /** 定義元ファイルの相対パス（`/` 区切り） */
  file: string;
  /** 直前 doc コメントの 1 行要約（未記載時は空文字） */
  doc: string;
}

/** 解析済みモジュール情報 */
export interface ScannedModule {
  /** リポジトリルートからの相対パス（`/` 区切り） */
  relPath: string;
  /** 所属レイヤー名 */
  layer: string;
  /** ファイル総行数 */
  lines: number;
  /** 先頭 JSDoc / Rustdoc の 1 行要約 */
  summary: string;
  /** 言語種別 */
  lang: "ts" | "rs";
  /** 解決済みローカル依存先モジュール相対パス一覧 */
  imports: string[];
  /** 抽出された公開型一覧 */
  types: PublicTypeEntry[];
  /** 抽出された公開関数／コマンド一覧 */
  functions: PublicFunctionEntry[];
}

/** 品質メトリクス集計結果 */
export interface ArchitectureMetrics {
  /** 解析モジュール総数 */
  totalModules: number;
  /** 総行数 */
  totalLines: number;
  /** 800 行超ファイルの相対パス一覧 */
  oversizedFiles: Array<{ relPath: string; lines: number }>;
  /** doc 未記載の公開型／関数一覧 */
  undocumentedExports: Array<{ file: string; kind: string; name: string }>;
}

/** `generateArchitectureMarkdown` のオプション */
export interface GenerateArchitectureOptions {
  /** 対象リポジトリのルートディレクトリ（既定: カレント） */
  dir?: string;
  /** 出力先相対／絶対パス（既定: `README/ARCHITECTURE.md`） */
  outputPath?: string;
  /** 書き込みを行わず既存内容との差分検査のみ行うか */
  check?: boolean;
  /** 1 ファイル行数警告のしきい値（既定: `MAX_RECOMMENDED_FILE_LINES`） */
  maxFileLines?: number;
  /** Mermaid 図で層集約に切り替えるノード数しきい値（既定: `MAX_MERMAID_MODULE_NODES`） */
  maxMermaidNodes?: number;
}

/** `generateArchitectureMarkdown` の実行結果 */
export interface GenerateArchitectureResult {
  /** 出力先ファイルの絶対パス */
  outputFile: string;
  /** 生成された Markdown 全文 */
  markdown: string;
  /** `--check` 時に既存内容との差分があったか */
  hasDiff: boolean;
  /** 解析されたモジュール一覧 */
  modules: ScannedModule[];
  /** 集計された品質メトリクス */
  metrics: ArchitectureMetrics;
}

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function classifyLayer(relPath: string): string {
  const parts = relPath.split("/");
  if (parts.length === 1) return "root";
  if (relPath.startsWith("src-tauri/src/")) return "src-tauri/src";
  if (relPath.startsWith("cloudflare/")) return "cloudflare";
  if (relPath.startsWith("scripts/")) return "scripts";
  if (parts[0] === "src") {
    if (parts.length >= 3 && parts[1]) {
      return `src/${parts[1]}`;
    }
    return "src";
  }
  return parts[0] ?? "other";
}

function collectSourceFiles(
  rootDir: string,
  currentDir: string,
  results: string[],
): void {
  const entries = readdirSync(currentDir, { withFileTypes: true }).sort(
    (a, b) => a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (EXCLUDED_ARCHITECTURE_DIRS.has(entry.name)) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(rootDir, fullPath, results);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!SOURCE_EXTENSIONS.has(ext)) continue;
    const rel = toPosix(path.relative(rootDir, fullPath));
    // テストファイルは構成地図の本体解析対象外
    if (
      rel.startsWith("tests/") ||
      /\.test\.[cm]?[jt]sx?$/.test(rel) ||
      /\.spec\.[cm]?[jt]sx?$/.test(rel)
    ) {
      continue;
    }
    results.push(rel);
  }
}

function cleanDocLine(raw: string): string {
  return raw
    .replace(/^\s*\/\*\*\s?/, "")
    .replace(/\*\/\s*$/, "")
    .replace(/^\s*\*+\s?/, "")
    .replace(/^\s*\/\/[!/]\s?/, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractLeadingSummary(
  lines: readonly string[],
  lang: "ts" | "rs",
): string {
  let i = 0;
  if (lines[0]?.startsWith("#!")) i = 1;
  while (i < lines.length && !(lines[i] ?? "").trim()) i++;

  if (lang === "ts" && lines[i]?.trim().startsWith("/**")) {
    for (let j = i; j < Math.min(lines.length, i + 15); j++) {
      const cleaned = cleanDocLine(lines[j] ?? "");
      if (cleaned && !cleaned.startsWith("@")) return cleaned;
      if ((lines[j] ?? "").includes("*/")) break;
    }
  }

  if (lang === "rs") {
    for (let j = i; j < Math.min(lines.length, i + 10); j++) {
      const trimmed = (lines[j] ?? "").trim();
      if (!trimmed.startsWith("//!")) break;
      const cleaned = cleanDocLine(trimmed);
      if (cleaned) return cleaned;
    }
  }

  return "";
}

function extractPrecedingDoc(
  lines: readonly string[],
  targetIdx: number,
  lang: "ts" | "rs",
): string {
  let j = targetIdx - 1;
  while (j >= 0 && !(lines[j] ?? "").trim()) j--;
  if (j < 0) return "";

  if (lang === "rs") {
    const docLines: string[] = [];
    while (j >= 0) {
      const trimmed = (lines[j] ?? "").trim();
      if (trimmed.startsWith("///")) {
        docLines.unshift(cleanDocLine(trimmed));
        j--;
        continue;
      }
      if (trimmed.startsWith("#[")) {
        j--;
        continue;
      }
      break;
    }
    return docLines.find((l) => l.length > 0) ?? "";
  }

  // TypeScript JSDoc ブロック
  if (!(lines[j] ?? "").trim().endsWith("*/")) return "";
  const docLines: string[] = [];
  while (j >= 0) {
    const line = lines[j] ?? "";
    docLines.unshift(line);
    if (line.trim().startsWith("/**")) break;
    j--;
  }
  if (!docLines[0]?.trim().startsWith("/**")) return "";
  for (const raw of docLines) {
    const cleaned = cleanDocLine(raw);
    if (cleaned && !cleaned.startsWith("@")) return cleaned;
  }
  return "";
}

function resolveLocalTsImport(
  fromRel: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
): string | null {
  if (!specifier.startsWith(".")) return null;
  const fromDir = path.posix.dirname(fromRel);
  const rawJoined = path.posix.normalize(path.posix.join(fromDir, specifier));
  const candidates = [
    rawJoined,
    `${rawJoined}.ts`,
    `${rawJoined}.tsx`,
    `${rawJoined}.js`,
    `${rawJoined}/index.ts`,
    rawJoined.replace(/\.js$/, ".ts"),
  ];
  for (const candidate of candidates) {
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

function parseTsModule(
  relPath: string,
  content: string,
  knownFiles: ReadonlySet<string>,
): ScannedModule {
  const lines = content.split(/\r?\n/);
  const imports = new Set<string>();
  const types: PublicTypeEntry[] = [];
  const functions: PublicFunctionEntry[] = [];

  const importRe =
    /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;
  for (const match of content.matchAll(importRe)) {
    const spec = match[1];
    if (!spec) continue;
    const resolved = resolveLocalTsImport(relPath, spec, knownFiles);
    if (resolved && resolved !== relPath) {
      imports.add(resolved);
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    const ifaceMatch = /^export\s+interface\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
      trimmed,
    );
    if (ifaceMatch?.[1]) {
      types.push({
        kind: "interface",
        name: ifaceMatch[1],
        file: relPath,
        doc: extractPrecedingDoc(lines, i, "ts"),
      });
      continue;
    }

    const typeMatch = /^export\s+type\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(
      trimmed,
    );
    if (typeMatch?.[1]) {
      const snippet = lines.slice(i, Math.min(lines.length, i + 6)).join(" ");
      const isDiscriminated =
        snippet.includes("|") && /(?:\bkind\b|\btype\b)\s*:/.test(snippet);
      types.push({
        kind: isDiscriminated ? "discriminated-union" : "type",
        name: typeMatch[1],
        file: relPath,
        doc: extractPrecedingDoc(lines, i, "ts"),
      });
      continue;
    }

    const fnMatch =
      /^export\s+(async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(/.exec(
        trimmed,
      );
    if (fnMatch?.[2]) {
      let sig = trimmed;
      if (!sig.includes(")") && i + 1 < lines.length) {
        const joined = lines
          .slice(i, Math.min(lines.length, i + 5))
          .map((l) => l.trim())
          .join(" ");
        sig = joined;
      }
      sig = sig.replace(/\s*\{[\s\S]*$/, "").trim();
      functions.push({
        kind: "function",
        name: fnMatch[2],
        signature: sig,
        file: relPath,
        doc: extractPrecedingDoc(lines, i, "ts"),
      });
    }
  }

  return {
    relPath,
    layer: classifyLayer(relPath),
    lines: lines.length,
    summary: extractLeadingSummary(lines, "ts"),
    lang: "ts",
    imports: Array.from(imports).sort(),
    types,
    functions,
  };
}

function parseRustModule(
  relPath: string,
  content: string,
  knownFiles: ReadonlySet<string>,
): ScannedModule {
  const lines = content.split(/\r?\n/);
  const imports = new Set<string>();
  const types: PublicTypeEntry[] = [];
  const functions: PublicFunctionEntry[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = (lines[i] ?? "").trim();

    const useMatch =
      /^pub\s+use\s+crate::([a-z0-9_]+)|^use\s+crate::([a-z0-9_]+)/.exec(
        trimmed,
      );
    const modName = useMatch?.[1] ?? useMatch?.[2];
    if (modName) {
      const baseDir = relPath.startsWith("src-tauri/src/")
        ? "src-tauri/src"
        : path.posix.dirname(relPath);
      const candidates = [
        `${baseDir}/${modName}.rs`,
        `${baseDir}/${modName}/mod.rs`,
      ];
      for (const candidate of candidates) {
        if (knownFiles.has(candidate) && candidate !== relPath) {
          imports.add(candidate);
          break;
        }
      }
    }

    const structMatch = /^pub\s+struct\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
      trimmed,
    );
    if (structMatch?.[1]) {
      types.push({
        kind: "pub struct",
        name: structMatch[1],
        file: relPath,
        doc: extractPrecedingDoc(lines, i, "rs"),
      });
      continue;
    }

    const enumMatch = /^pub\s+enum\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
    if (enumMatch?.[1]) {
      types.push({
        kind: "pub enum",
        name: enumMatch[1],
        file: relPath,
        doc: extractPrecedingDoc(lines, i, "rs"),
      });
      continue;
    }

    const fnMatch = /^pub\s+(async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(
      trimmed,
    );
    if (fnMatch?.[2]) {
      let isTauriCmd = false;
      for (let k = i - 1; k >= Math.max(0, i - 5); k--) {
        if ((lines[k] ?? "").includes("#[tauri::command]")) {
          isTauriCmd = true;
          break;
        }
        if (
          !(lines[k] ?? "").trim().startsWith("#[") &&
          (lines[k] ?? "").trim()
        ) {
          break;
        }
      }
      let sig = trimmed;
      if (!sig.includes(")") && i + 1 < lines.length) {
        sig = lines
          .slice(i, Math.min(lines.length, i + 5))
          .map((l) => l.trim())
          .join(" ");
      }
      sig = sig.replace(/\s*\{[\s\S]*$/, "").trim();
      functions.push({
        kind: isTauriCmd ? "tauri-command" : "pub fn",
        name: fnMatch[2],
        signature: sig,
        file: relPath,
        doc: extractPrecedingDoc(lines, i, "rs"),
      });
    }
  }

  return {
    relPath,
    layer: classifyLayer(relPath),
    lines: lines.length,
    summary: extractLeadingSummary(lines, "rs"),
    lang: "rs",
    imports: Array.from(imports).sort(),
    types,
    functions,
  };
}

function sanitizeMermaidId(raw: string): string {
  return `n_${raw.replace(/[^A-Za-z0-9_]/g, "_")}`;
}

function escapeMarkdownCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function buildMermaidGraph(
  modules: readonly ScannedModule[],
  maxMermaidNodes: number,
): string {
  const lines: string[] = ["```mermaid", "flowchart LR"];
  const aggregateByLayer = modules.length > maxMermaidNodes;

  if (aggregateByLayer) {
    const layers = Array.from(new Set(modules.map((m) => m.layer))).sort();
    for (const layer of layers) {
      const count = modules.filter((m) => m.layer === layer).length;
      lines.push(`  ${sanitizeMermaidId(layer)}["${layer} (${count})"]`);
    }
    const edgeSet = new Set<string>();
    const layerByFile = new Map(modules.map((m) => [m.relPath, m.layer]));
    for (const mod of modules) {
      for (const target of mod.imports) {
        const targetLayer = layerByFile.get(target);
        if (!targetLayer || targetLayer === mod.layer) continue;
        edgeSet.add(
          `  ${sanitizeMermaidId(mod.layer)} --> ${sanitizeMermaidId(targetLayer)}`,
        );
      }
    }
    const sortedEdges = Array.from(edgeSet).sort();
    if (sortedEdges.length > 0) {
      lines.push(...sortedEdges);
    }
  } else {
    for (const mod of modules) {
      lines.push(`  ${sanitizeMermaidId(mod.relPath)}["${mod.relPath}"]`);
    }
    const edges: string[] = [];
    for (const mod of modules) {
      for (const target of mod.imports) {
        edges.push(
          `  ${sanitizeMermaidId(mod.relPath)} --> ${sanitizeMermaidId(target)}`,
        );
      }
    }
    edges.sort();
    if (edges.length > 0) {
      lines.push(...edges);
    }
  }

  lines.push("```");
  return lines.join("\n");
}

function extractManualBlock(existingContent: string): string | null {
  const startMatch = /^<!-- manual:start -->[ \t]*$/m.exec(existingContent);
  if (!startMatch || startMatch.index === undefined) {
    return null;
  }
  const rest = existingContent.slice(startMatch.index);
  const endMatch = /^<!-- manual:end -->[ \t]*$/m.exec(rest);
  if (!endMatch || endMatch.index === undefined) {
    return null;
  }
  return rest.slice(0, endMatch.index + endMatch[0].length);
}

/**
 * 指定リポジトリを走査し、`README/ARCHITECTURE.md` の内容を生成・出力・検証する
 */
export function generateArchitectureMarkdown(
  options: GenerateArchitectureOptions = {},
): GenerateArchitectureResult {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const outputFile = path.resolve(
    rootDir,
    options.outputPath ?? "README/ARCHITECTURE.md",
  );
  const maxFileLines = options.maxFileLines ?? MAX_RECOMMENDED_FILE_LINES;
  const maxMermaidNodes = options.maxMermaidNodes ?? MAX_MERMAID_MODULE_NODES;

  const relFiles: string[] = [];
  collectSourceFiles(rootDir, rootDir, relFiles);
  const knownFiles = new Set(relFiles);

  const modules: ScannedModule[] = relFiles.map((relPath) => {
    const content = readFileSync(path.join(rootDir, relPath), "utf8");
    return relPath.endsWith(".rs")
      ? parseRustModule(relPath, content, knownFiles)
      : parseTsModule(relPath, content, knownFiles);
  });

  const oversizedFiles = modules
    .filter((m) => m.lines > maxFileLines)
    .map((m) => ({ relPath: m.relPath, lines: m.lines }))
    .sort((a, b) => b.lines - a.lines || a.relPath.localeCompare(b.relPath));

  const allTypes = modules.flatMap((m) => m.types);
  const allFunctions = modules.flatMap((m) => m.functions);
  const undocumentedExports: ArchitectureMetrics["undocumentedExports"] = [];
  for (const t of allTypes) {
    if (!t.doc) {
      undocumentedExports.push({ file: t.file, kind: t.kind, name: t.name });
    }
  }
  for (const f of allFunctions) {
    if (!f.doc) {
      undocumentedExports.push({ file: f.file, kind: f.kind, name: f.name });
    }
  }

  const metrics: ArchitectureMetrics = {
    totalModules: modules.length,
    totalLines: modules.reduce((sum, m) => sum + m.lines, 0),
    oversizedFiles,
    undocumentedExports,
  };

  const repoName = path.basename(rootDir);
  const sections: string[] = [
    `# ARCHITECTURE — ${repoName}`,
    "",
    "> 本ドキュメントは `ank-architecture` により自動生成されます。手動追記は `<!-- manual:start -->` 〜 `<!-- manual:end -->` 内に記載してください。",
    "",
    "## 1. 戦区サマリー & レイヤー別モジュール一覧",
    "",
    `- 解析対象モジュール数: **${metrics.totalModules}**`,
    `- 総行数: **${metrics.totalLines.toLocaleString("en-US")}** 行`,
    `- ${maxFileLines} 行超ファイル数: **${metrics.oversizedFiles.length}**`,
    `- doc 未記載の公開要素数: **${metrics.undocumentedExports.length}**`,
    "",
    "| レイヤー | ファイル | 行数 | 要約 |",
    "| :--- | :--- | ---: | :--- |",
    ...modules.map(
      (m) =>
        `| \`${m.layer}\` | \`${m.relPath}\` | ${m.lines} | ${escapeMarkdownCell(m.summary || "—")} |`,
    ),
    "",
    "## 2. モジュール依存関係図",
    "",
    modules.length > maxMermaidNodes
      ? `モジュール数が ${maxMermaidNodes} 件を超えているため、レイヤー単位に集約して表示しています。`
      : "ローカル import 解析に基づくモジュール依存グラフです。",
    "",
    buildMermaidGraph(modules, maxMermaidNodes),
    "",
    "## 3. 公開型・Discriminated Union・Rust 型カタログ",
    "",
  ];

  if (allTypes.length === 0) {
    sections.push("公開型定義は検出されませんでした。");
  } else {
    sections.push("| 種別 | 型名 | ファイル | 説明 |");
    sections.push("| :--- | :--- | :--- | :--- |");
    for (const t of allTypes) {
      sections.push(
        `| \`${t.kind}\` | \`${t.name}\` | \`${t.file}\` | ${escapeMarkdownCell(t.doc || "—")} |`,
      );
    }
  }

  sections.push("");
  sections.push("## 4. 公開関数・Tauri コマンド仕様一覧");
  sections.push("");
  if (allFunctions.length === 0) {
    sections.push("公開関数・Tauri コマンドは検出されませんでした。");
  } else {
    sections.push("| 種別 | シグネチャ | ファイル | 説明 |");
    sections.push("| :--- | :--- | :--- | :--- |");
    for (const f of allFunctions) {
      sections.push(
        `| \`${f.kind}\` | \`${escapeMarkdownCell(f.signature)}\` | \`${f.file}\` | ${escapeMarkdownCell(f.doc || "—")} |`,
      );
    }
  }

  sections.push("");
  sections.push("## 5. 品質メトリクス");
  sections.push("");
  sections.push(`### ${maxFileLines} 行超ファイル警告`);
  sections.push("");
  if (oversizedFiles.length === 0) {
    sections.push(`- なし（全モジュールが ${maxFileLines} 行以下です）`);
  } else {
    for (const item of oversizedFiles) {
      sections.push(`- \`${item.relPath}\`: **${item.lines}** 行`);
    }
  }

  sections.push("");
  sections.push("### doc 未記載の公開要素");
  sections.push("");
  if (undocumentedExports.length === 0) {
    sections.push("- なし（全公開要素に doc コメントが記載されています）");
  } else {
    for (const item of undocumentedExports) {
      sections.push(`- \`${item.file}\` — \`${item.kind} ${item.name}\``);
    }
  }

  const existingContent = existsSync(outputFile)
    ? readFileSync(outputFile, "utf8").replace(/\r\n/g, "\n")
    : "";
  const preservedManual = extractManualBlock(existingContent);
  sections.push("");
  sections.push(
    preservedManual ??
      [
        MANUAL_START_MARKER,
        "<!-- ここにリポジトリ固有の設計メモや運用図を追記できます（再生成時に保持されます） -->",
        MANUAL_END_MARKER,
      ].join("\n"),
  );

  const markdown = `${sections.join("\n")}\n`;
  const hasDiff = existingContent !== markdown;

  if (!options.check) {
    mkdirSync(path.dirname(outputFile), { recursive: true });
    writeFileSync(outputFile, markdown, "utf8");
  }

  return {
    outputFile,
    markdown,
    hasDiff,
    modules,
    metrics,
  };
}

/**
 * `ank-architecture` / `ank-dev architecture` CLI エントリポイント
 */
export function runArchitectureCli(argv: string[]): void {
  const parsed = parseCliArgs(argv, {
    booleanFlags: ["--check", "--help", "-h"],
    valueFlags: ["--dir", "--output"],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方:",
        "  ank-architecture [dir] [--dir <path>] [--output <path>] [--check]",
        "",
        "オプション:",
        "  --dir <path>      解析対象リポジトリ（位置引数または既定: .）",
        "  --output <path>   出力先 Markdown パス（既定: README/ARCHITECTURE.md）",
        "  --check           ファイルを書き換えず差分検査のみ行い、差分があれば非ゼロ終了",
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
  const check = parsed.flags.has("--check");
  const result = generateArchitectureMarkdown({
    dir,
    outputPath: parsed.values.get("--output"),
    check,
  });

  if (check) {
    if (result.hasDiff) {
      throw new Error(
        `${result.outputFile} に差分があります。ank-architecture を実行して更新してください。`,
      );
    }
    console.log(
      `[ank-architecture] 差分なし: ${result.outputFile} (${result.metrics.totalModules} モジュール)`,
    );
    return;
  }

  console.log(
    `[ank-architecture] 生成完了: ${result.outputFile} (${result.metrics.totalModules} モジュール / ${result.metrics.totalLines} 行)`,
  );
}

if (import.meta.main) {
  try {
    runArchitectureCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[ank-architecture][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
