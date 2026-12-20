/**
 * `ank-architecture` 向けの Markdown 整形・エスケープ・Mermaid 生成ヘルパー
 *
 * `src/architecture.ts` から一方向に参照され、doc コメント整形・テーブルセル安全なエスケープ・
 * Mermaid グラフ構築・手動記述ブロック抽出・`bun fmt` による決定論的フォーマットを担う。
 */

/** 手動記述保護ブロック開始マーカー */
export const MANUAL_START_MARKER = "<!-- manual:start -->";

/** 手動記述保護ブロック終了マーカー */
export const MANUAL_END_MARKER = "<!-- manual:end -->";

/** `bun fmt` による不動点収束の最大反復回数 */
const MAX_BUN_FMT_PASSES = 3;

/** Mermaid 図構築に必要なモジュール情報の最小構造 */
export interface MermaidModuleNode {
  /** リポジトリルートからの相対パス（`/` 区切り） */
  relPath: string;
  /** 所属レイヤー名 */
  layer: string;
  /** 解決済みローカル依存先モジュール相対パス一覧 */
  imports: string[];
}

/**
 * doc コメントの 1 行を Markdown テーブル掲載向けに正規化する
 *
 * - コメント記号（`/**`, `*`, `//`, `//!`）および閉じ記号を除去する
 * - エスケープ済みバッククォート（`` \` ``）を `` ` `` に正規化する
 * - 行内の `` ` `` 個数が偶数の場合はインラインコードスパンをそのまま保持する
 * - 行内の `` ` `` 個数が奇数の場合は未閉じによるテーブル崩壊を防ぐためバッククォートを除去し、`_` / `*` をエスケープする
 */
export function cleanDocLine(raw: string): string {
  const stripped = raw
    .replace(/^\s*\/\*\*\s?/, "")
    .replace(/\*\/\s*$/, "")
    .replace(/^\s*\*+\s?/, "")
    .replace(/^\s*\/\/[!/]\s?/, "")
    .replace(/\\`/g, "`");

  const backtickCount = (stripped.match(/`/g) ?? []).length;
  const normalized =
    backtickCount % 2 === 0
      ? stripped
      : stripped.replace(/`/g, "").replace(/([_*])/g, "\\$1");

  return normalized.replace(/\s+/g, " ").trim();
}

/**
 * 任意の文字列を Mermaid ノード ID として安全な識別子へ変換する
 */
export function sanitizeMermaidId(raw: string): string {
  return `n_${raw.replace(/[^A-Za-z0-9_]/g, "_")}`;
}

/**
 * Markdown テーブルセル内に安全に埋め込めるよう `|` と改行をエスケープする
 */
export function escapeMarkdownCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

/**
 * モジュール一覧から Mermaid `flowchart LR` ブロックを生成する
 *
 * モジュール数が `maxMermaidNodes` を超える場合はレイヤー単位に集約する。
 */
export function buildMermaidGraph(
  modules: readonly MermaidModuleNode[],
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

/**
 * 既存の Markdown 本文から手動記述保護ブロック（`manual:start` 〜 `manual:end`）を抽出する
 */
export function extractManualBlock(existingContent: string): string | null {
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
 * `bun fmt --no-script --stdin-filepath` を用いて Markdown 全文を整形し、LF 正規化済み文字列を返す
 *
 * `bun fmt` 自体が 1 パス目で不動点に達しない記号組み合わせ（テーブル内の未クォート `__APP_*__` 等）でも
 * 生成結果と `bun fmt --no-script --check` が完全一致するよう、最大 `MAX_BUN_FMT_PASSES` 回まで収束させる。
 */
export function formatMarkdownWithBunFmt(
  rawMarkdown: string,
  outputFile: string,
  rootDir: string,
): string {
  let current = rawMarkdown;
  for (let pass = 0; pass < MAX_BUN_FMT_PASSES; pass++) {
    const formatted = runBunFmtOnce(current, outputFile, rootDir);
    if (formatted === current) {
      return formatted;
    }
    current = formatted;
  }
  return current;
}

function runBunFmtOnce(
  markdown: string,
  outputFile: string,
  rootDir: string,
): string {
  const proc = Bun.spawnSync(
    ["bun", "fmt", "--no-script", "--stdin-filepath", outputFile],
    {
      cwd: rootDir,
      stdin: Buffer.from(markdown, "utf8"),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    const detail = stderr || stdout || `exitCode=${proc.exitCode}`;
    throw new Error(
      `bun fmt による Markdown 整形に失敗しました (${outputFile}): ${detail}`,
    );
  }
  return new TextDecoder().decode(proc.stdout).replace(/\r\n/g, "\n");
}
