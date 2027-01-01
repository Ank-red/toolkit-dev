#!/usr/bin/env bun
/**
 * リポジトリ構成・公開 API 仕様書自動生成 CLI (`ank-architecture` / `ank-dev architecture`)
 *
 * 指定リポジトリを走査し、`README/ARCHITECTURE.md` を決定論的に生成する。 既存の `<!-- manual:start -->`
 * 〜 `<!-- manual:end -->` ブロックはそのまま保持する。
 *
 * 使い方: ank-architecture [dir] [--dir <path>] [--output <path>] [--check]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  buildMermaidGraph,
  cleanDocLine,
  escapeMarkdownCell,
  extractManualBlock,
  formatMarkdownWithBunFmt,
  MANUAL_END_MARKER,
  MANUAL_START_MARKER,
} from "./architectureFormat.ts";
import { parseCliArgs } from "./cliArgs.ts";
import { walkRepositoryFiles } from "./repoFs.ts";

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

/** 公開型・クラスカタログの 1 項目 */
export interface PublicTypeEntry {
  /** 型・クラス定義の種類 */
  kind:
    | "interface"
    | "type"
    | "discriminated-union"
    | "class"
    | "pub struct"
    | "pub enum";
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
  /** Doc 未記載の公開型／関数一覧 */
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

/** 指定リポジトリに `ank-architecture` の解析対象ソースファイルが存在するか判定する */
export function hasArchitectureTargetFiles(rootDir: string): boolean {
  return collectSourceFiles(path.resolve(rootDir)).length > 0;
}

function collectSourceFiles(rootDir: string): string[] {
  return walkRepositoryFiles(rootDir).filter((rel) => {
    const ext = path.posix.extname(rel).toLowerCase();
    if (!SOURCE_EXTENSIONS.has(ext)) return false;
    return (
      !rel.startsWith("tests/") &&
      !/\.test\.[cm]?[jt]sx?$/.test(rel) &&
      !/\.spec\.[cm]?[jt]sx?$/.test(rel)
    );
  });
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

function extractPrecedingRustDoc(
  lines: readonly string[],
  startIdx: number,
): string {
  const docLines: string[] = [];
  let j = startIdx;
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

function extractPrecedingTsDoc(
  lines: readonly string[],
  startIdx: number,
): string {
  if (!(lines[startIdx] ?? "").trim().endsWith("*/")) return "";
  const docLines: string[] = [];
  let j = startIdx;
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

function extractPrecedingDoc(
  lines: readonly string[],
  targetIdx: number,
  lang: "ts" | "rs",
): string {
  let j = targetIdx - 1;
  while (j >= 0 && !(lines[j] ?? "").trim()) j--;
  if (j < 0) return "";
  return lang === "rs"
    ? extractPrecedingRustDoc(lines, j)
    : extractPrecedingTsDoc(lines, j);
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

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return Boolean(
    modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
  );
}

function hasDeclareModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return Boolean(
    modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword),
  );
}

function buildNormalizedTsFnSignature(
  stmt: ts.FunctionDeclaration,
  sf: ts.SourceFile,
): string {
  const start = stmt.getStart(sf);
  const end = stmt.body ? stmt.body.getStart(sf) : stmt.getEnd();
  return sf.text
    .slice(start, end)
    .replace(/\s+/g, " ")
    .replace(/;\s*$/, "")
    .trim();
}

function collectTopLevelTsImports(
  sf: ts.SourceFile,
  relPath: string,
  knownFiles: ReadonlySet<string>,
): string[] {
  const imports = new Set<string>();
  for (const stmt of sf.statements) {
    let specNode: ts.Expression | undefined;
    if (ts.isImportDeclaration(stmt)) {
      specNode = stmt.moduleSpecifier;
    } else if (ts.isExportDeclaration(stmt)) {
      specNode = stmt.moduleSpecifier;
    }
    if (!specNode || !ts.isStringLiteral(specNode)) continue;
    const resolved = resolveLocalTsImport(relPath, specNode.text, knownFiles);
    if (resolved && resolved !== relPath) {
      imports.add(resolved);
    }
  }
  return Array.from(imports).sort((a, b) => a.localeCompare(b));
}

function parseTsModule(
  relPath: string,
  content: string,
  knownFiles: ReadonlySet<string>,
): ScannedModule {
  const lines = content.split(/\r?\n/);
  const sf = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const imports = collectTopLevelTsImports(sf, relPath, knownFiles);
  const types: PublicTypeEntry[] = [];
  const functions: PublicFunctionEntry[] = [];
  const seenOverloadDocs = new Map<string, string>();

  for (const stmt of sf.statements) {
    if (!hasExportModifier(stmt) || hasDeclareModifier(stmt)) continue;
    const lineIdx = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line;

    if (ts.isInterfaceDeclaration(stmt)) {
      types.push({
        kind: "interface",
        name: stmt.name.text,
        file: relPath,
        doc: extractPrecedingDoc(lines, lineIdx, "ts"),
      });
      continue;
    }

    if (ts.isTypeAliasDeclaration(stmt)) {
      const typeSnippet = stmt.type.getText(sf).replace(/\s+/g, " ");
      const isDiscriminated =
        (ts.isUnionTypeNode(stmt.type) || typeSnippet.includes("|")) &&
        /(?:\bkind\b|\btype\b)\s*:/.test(typeSnippet);
      types.push({
        kind: isDiscriminated ? "discriminated-union" : "type",
        name: stmt.name.text,
        file: relPath,
        doc: extractPrecedingDoc(lines, lineIdx, "ts"),
      });
      continue;
    }

    if (ts.isClassDeclaration(stmt) && stmt.name) {
      types.push({
        kind: "class",
        name: stmt.name.text,
        file: relPath,
        doc: extractPrecedingDoc(lines, lineIdx, "ts"),
      });
      continue;
    }

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      const fnName = stmt.name.text;
      const ownDoc = extractPrecedingDoc(lines, lineIdx, "ts");
      if (!stmt.body) {
        if (ownDoc && !seenOverloadDocs.has(fnName)) {
          seenOverloadDocs.set(fnName, ownDoc);
        }
        continue;
      }
      const doc = ownDoc || seenOverloadDocs.get(fnName) || "";
      functions.push({
        kind: "function",
        name: fnName,
        signature: buildNormalizedTsFnSignature(stmt, sf),
        file: relPath,
        doc,
      });
    }
  }

  return {
    relPath,
    layer: classifyLayer(relPath),
    lines: lines.length,
    summary: extractLeadingSummary(lines, "ts"),
    lang: "ts",
    imports,
    types,
    functions,
  };
}

function resolveRustCrateImport(
  relPath: string,
  trimmed: string,
  knownFiles: ReadonlySet<string>,
): string | null {
  const useMatch =
    /^pub\s+use\s+crate::([a-z0-9_]+)|^use\s+crate::([a-z0-9_]+)/.exec(trimmed);
  const modName = useMatch?.[1] ?? useMatch?.[2];
  if (!modName) return null;

  const baseDir = relPath.startsWith("src-tauri/src/")
    ? "src-tauri/src"
    : path.posix.dirname(relPath);
  for (const candidate of [
    `${baseDir}/${modName}.rs`,
    `${baseDir}/${modName}/mod.rs`,
  ]) {
    if (knownFiles.has(candidate) && candidate !== relPath) {
      return candidate;
    }
  }
  return null;
}

function hasPrecedingTauriCommandAttr(
  lines: readonly string[],
  fnLineIdx: number,
): boolean {
  for (let k = fnLineIdx - 1; k >= Math.max(0, fnLineIdx - 5); k--) {
    const attrLine = (lines[k] ?? "").trim();
    if (attrLine.includes("#[tauri::command]")) return true;
    if (attrLine && !attrLine.startsWith("#[")) break;
  }
  return false;
}

function extractRustFnSignature(
  lines: readonly string[],
  fnLineIdx: number,
  trimmed: string,
): string {
  let sig = trimmed;
  if (!sig.includes(")") && fnLineIdx + 1 < lines.length) {
    sig = lines
      .slice(fnLineIdx, Math.min(lines.length, fnLineIdx + 5))
      .map((l) => l.trim())
      .join(" ");
  }
  return sig.replace(/\s*\{[\s\S]*$/, "").trim();
}

function skipRustInlineCfgTestBlock(
  lines: readonly string[],
  cfgIdx: number,
): number | null {
  let modIdx = cfgIdx + 1;
  while (modIdx < lines.length) {
    const t = (lines[modIdx] ?? "").trim();
    if (!t || t.startsWith("#[") || t.startsWith("//")) {
      modIdx += 1;
      continue;
    }
    break;
  }
  const modLine = (lines[modIdx] ?? "").trim();
  if (!/^(?:pub(?:\([^)]*\))?\s+)?mod\s+[A-Za-z_][A-Za-z0-9_]*/.test(modLine)) {
    return null;
  }
  if (modLine.endsWith(";")) return modIdx;

  let depth = 0;
  let seenBrace = false;
  for (let i = modIdx; i < lines.length; i += 1) {
    const line = (lines[i] ?? "").replace(/\/\/.*$/, "");
    for (const ch of line) {
      if (ch === "{") {
        depth += 1;
        seenBrace = true;
      } else if (ch === "}") {
        depth -= 1;
        if (seenBrace && depth <= 0) return i;
      }
    }
  }
  return lines.length - 1;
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

    if (/^#\[\s*cfg\s*\(\s*test\s*\)\s*\]/.test(trimmed)) {
      const skippedEnd = skipRustInlineCfgTestBlock(lines, i);
      if (skippedEnd !== null) {
        i = skippedEnd;
        continue;
      }
    }

    const imported = resolveRustCrateImport(relPath, trimmed, knownFiles);
    if (imported) {
      imports.add(imported);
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

    const fnMatch =
      /^pub\s+(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(/.exec(
        trimmed,
      );
    if (fnMatch?.[1]) {
      const isTauriCmd = hasPrecedingTauriCommandAttr(lines, i);
      functions.push({
        kind: isTauriCmd ? "tauri-command" : "pub fn",
        name: fnMatch[1],
        signature: extractRustFnSignature(lines, i, trimmed),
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
    imports: Array.from(imports).sort((a, b) => a.localeCompare(b)),
    types,
    functions,
  };
}

function renderArchitectureSections(params: {
  repoName: string;
  modules: readonly ScannedModule[];
  metrics: ArchitectureMetrics;
  allTypes: readonly PublicTypeEntry[];
  allFunctions: readonly PublicFunctionEntry[];
  maxFileLines: number;
  maxMermaidNodes: number;
  preservedManual: string | null;
}): string {
  const {
    repoName,
    modules,
    metrics,
    allTypes,
    allFunctions,
    maxFileLines,
    maxMermaidNodes,
    preservedManual,
  } = params;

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
    buildMermaidGraph([...modules], maxMermaidNodes),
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

  sections.push("", "## 4. 公開関数・Tauri コマンド仕様一覧", "");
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

  sections.push(
    "",
    "## 5. 品質メトリクス",
    "",
    `### ${maxFileLines} 行超ファイル警告`,
    "",
  );
  if (metrics.oversizedFiles.length === 0) {
    sections.push(`- なし（全モジュールが ${maxFileLines} 行以下です）`);
  } else {
    for (const item of metrics.oversizedFiles) {
      sections.push(`- \`${item.relPath}\`: **${item.lines}** 行`);
    }
  }

  sections.push("", "### doc 未記載の公開要素", "");
  if (metrics.undocumentedExports.length === 0) {
    sections.push("- なし（全公開要素に doc コメントが記載されています）");
  } else {
    for (const item of metrics.undocumentedExports) {
      sections.push(`- \`${item.file}\` — \`${item.kind} ${item.name}\``);
    }
  }

  sections.push(
    "",
    preservedManual ??
      [
        MANUAL_START_MARKER,
        "<!-- ここにリポジトリ固有の設計メモや運用図を追記できます（再生成時に保持されます） -->",
        MANUAL_END_MARKER,
      ].join("\n"),
  );

  return `${sections.join("\n")}\n`;
}

/** 指定リポジトリを走査し、`README/ARCHITECTURE.md` の内容を生成・出力・検証する */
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

  const relFiles = collectSourceFiles(rootDir);
  const knownFiles = new Set(relFiles);

  const modules: ScannedModule[] = relFiles.map((relPath) => {
    const content = readFileSync(path.join(rootDir, relPath), "utf8");
    return relPath.endsWith(".rs")
      ? parseRustModule(relPath, content, knownFiles)
      : parseTsModule(relPath, content, knownFiles);
  });

  const oversizedFiles =
    maxFileLines > 0
      ? modules
          .filter((m) => m.lines > maxFileLines)
          .map((m) => ({ relPath: m.relPath, lines: m.lines }))
          .sort(
            (a, b) => b.lines - a.lines || a.relPath.localeCompare(b.relPath),
          )
      : [];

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

  const existingContent = existsSync(outputFile)
    ? readFileSync(outputFile, "utf8").replace(/\r\n/g, "\n")
    : null;
  const preservedManual = existingContent
    ? extractManualBlock(existingContent)
    : null;

  const rawMarkdown = renderArchitectureSections({
    repoName: path.basename(rootDir),
    modules,
    metrics,
    allTypes,
    allFunctions,
    maxFileLines,
    maxMermaidNodes,
    preservedManual,
  });
  const markdown = formatMarkdownWithBunFmt(rawMarkdown, outputFile, rootDir);
  const hasDiff =
    existingContent !== null
      ? existingContent.replace(/\r\n/g, "\n") !== markdown
      : true;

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

/** `ank-architecture` / `ank-dev architecture` CLI エントリポイント */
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
