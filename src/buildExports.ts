#!/usr/bin/env bun
/**
 * Node.js / Bun / Browser 互換 ESM サブパス出力ビルダー (`dist/*.js` + `dist/*.d.ts`)
 *
 * Node.js 環境（Vite 設定ローダー・VS Code 拡張・GitHub Actions 等）から
 * `node_modules/@ankred/toolkit-dev` 配下を直接読み込む際の
 * `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` を防ぐため、公開ランタイムサブパスを 純粋 ESM `.js` +
 * 自動生成 `.d.ts` へビルド・同期検証する。
 */

import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { compareAscii } from "./configSort.ts";
import { verifyDistExportsSync } from "./packageVerify.ts";

/** `buildNodeCompatibleExports` の実行オプション */
export interface BuildExportsOptions {
  /** `dist/` ディレクトリへ書き出すか（既定: `true`、`false` 時は一時領域でビルドしメモリ返却） */
  write?: boolean;
  /** 生成後に `bun fmt` で整形するか（既定: `true`） */
  format?: boolean;
}

const PUBLIC_SUBPATH_MODULES = [
  "vite",
  "readme",
  "markdown",
  "security",
  "crypto",
  "sanitizeCss",
  "contract",
  "schema",
] as const;

const ALLOWED_PUBLIC_DTS_REFS = new Set<string>(
  PUBLIC_SUBPATH_MODULES.map((name) => `./${name}.js`),
);

/** 出力対象のファイル名一覧 */
export const EXPORT_ARTIFACT_FILES = [
  "vite.js",
  "vite.d.ts",
  "readme.js",
  "readme.d.ts",
  "markdown.js",
  "markdown.d.ts",
  "security.js",
  "security.d.ts",
  "crypto.js",
  "crypto.d.ts",
  "sanitizeCss.js",
  "sanitizeCss.d.ts",
  "contract.js",
  "contract.d.ts",
  "schema.js",
  "schema.d.ts",
  "env.d.ts",
] as const;

function collectExportedSymbolNames(code: string): string[] {
  const names = new Set<string>();
  const declRe =
    /^export\s+(?:declare\s+)?(?:async\s+|abstract\s+)?(?:interface|type|class|function|const|let|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
  for (const match of code.matchAll(declRe)) {
    if (match[1]) names.add(match[1]);
  }
  const listRe = /^export\s+(?:type\s+)?\{([^}]+)\}/gm;
  for (const match of code.matchAll(listRe)) {
    const body = match[1] ?? "";
    for (const part of body.split(",")) {
      const cleaned = part.trim().replace(/^type\s+/, "");
      if (!cleaned) continue;
      const asParts = cleaned.split(/\s+as\s+/);
      const exportedName = (asParts[1] ?? asParts[0] ?? "").trim();
      if (exportedName) names.add(exportedName);
    }
  }
  return [...names].sort(compareAscii);
}

function assertDtsExportParity(rootDir: string, targetDir: string): void {
  for (const modName of PUBLIC_SUBPATH_MODULES) {
    const srcName = `${modName}.ts`;
    const dtsName = `${modName}.d.ts`;
    const srcCode = readFileSync(path.resolve(rootDir, "src", srcName), "utf8");
    const dtsCode = readFileSync(path.resolve(targetDir, dtsName), "utf8");
    const srcSymbols = collectExportedSymbolNames(srcCode);
    const dtsSymbols = collectExportedSymbolNames(dtsCode);
    const missingInDts = srcSymbols.filter((s) => !dtsSymbols.includes(s));
    const extraInDts = dtsSymbols.filter((s) => !srcSymbols.includes(s));
    if (missingInDts.length > 0 || extraInDts.length > 0) {
      throw new Error(
        `型定義 ${dtsName} と src/${srcName} の公開シンボルが一致しません (不足: [${missingInDts.join(", ")}], 余剰: [${extraInDts.join(", ")}])`,
      );
    }
  }
}

function normalizeBuiltSource(source: string): string {
  // Windows と Linux CI・任意 cwd 間で Bun.build のソースコメントに差分が出ないよう統一
  return source
    .replace(/\r\n/g, "\n")
    .replace(
      /^\/\/\s+.*(?:[\\/]|^)src[\\/]([A-Za-z0-9_.-]+\.ts)$/gm,
      (_m, fileName: string) => `// src/${fileName}`,
    );
}

function assertNodeSafeBundle(fileName: string, content: string): void {
  if (/\bBun\./.test(content)) {
    throw new Error(
      `生成された ${fileName} に Bun グローバル参照が残っています`,
    );
  }
  if (/\bfrom\s+["'][^"']+\.ts["']/.test(content)) {
    throw new Error(`生成された ${fileName} に .ts import が残っています`);
  }
}

function rewriteAndValidatePublicDts(dtsName: string, rawDts: string): string {
  const rewritten = rawDts
    .replace(/\r\n/g, "\n")
    .replace(/(from\s+["']\.\/[^"']+)\.ts(["'])/g, "$1.js$2")
    .replace(/(import\s*\(\s*["']\.\/[^"']+)\.ts(["']\s*\))/g, "$1.js$2");

  const relImportRe = /(?:from|import\s*\()\s*["'](\.[^"']+)["']/g;
  for (const match of rewritten.matchAll(relImportRe)) {
    const spec = match[1] ?? "";
    if (!ALLOWED_PUBLIC_DTS_REFS.has(spec)) {
      throw new Error(
        `生成された型定義 ${dtsName} が非公開モジュール "${spec}" を参照しています`,
      );
    }
  }
  return rewritten;
}

function emitPublicDeclarations(rootDir: string, targetDir: string): void {
  const srcDir = path.resolve(rootDir, "src");
  const entryPaths = PUBLIC_SUBPATH_MODULES.map((name) =>
    path.resolve(srcDir, `${name}.ts`),
  );

  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    types: ["bun"],
    allowImportingTsExtensions: true,
    verbatimModuleSyntax: true,
    strict: true,
    skipLibCheck: true,
    declaration: true,
    emitDeclarationOnly: true,
    removeComments: false,
    rootDir: srcDir,
    outDir: targetDir,
  };

  const emittedMap = new Map<string, string>();
  const host = ts.createCompilerHost(compilerOptions);
  const program = ts.createProgram(entryPaths, compilerOptions, host);
  const emitResult = program.emit(
    undefined,
    (fileName, text) => {
      const rel = path
        .relative(targetDir, path.resolve(fileName))
        .replace(/\\/g, "/");
      emittedMap.set(rel, text);
    },
    undefined,
    true,
  );

  const diagnostics = [
    ...ts.getPreEmitDiagnostics(program),
    ...emitResult.diagnostics,
  ];
  if (diagnostics.length > 0) {
    const formatted = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (f) => f,
      getCurrentDirectory: () => rootDir,
      getNewLine: () => "\n",
    });
    throw new Error(
      `公開型定義 (.d.ts) の自動生成に失敗しました:\n${formatted}`,
    );
  }

  for (const modName of PUBLIC_SUBPATH_MODULES) {
    const dtsName = `${modName}.d.ts`;
    const rawDts = emittedMap.get(dtsName);
    if (rawDts === undefined) {
      throw new Error(`公開型定義 ${dtsName} が出力されませんでした`);
    }
    const cleaned = rewriteAndValidatePublicDts(dtsName, rawDts);
    writeFileSync(path.resolve(targetDir, dtsName), cleaned, "utf8");
  }
}

/** 公開ランタイムサブパス群から Node/Bun/Browser 互換の ESM `.js` + `.d.ts` を生成する */
export async function buildNodeCompatibleExports(
  rootDir: string = path.resolve(import.meta.dir, ".."),
  options: BuildExportsOptions = {},
): Promise<Record<string, string>> {
  const root = path.resolve(rootDir);
  const shouldWrite = options.write ?? true;
  const shouldFormat = options.format ?? true;

  // ルート bunfig.toml の dist*/** 除外を受けないよう、常に一時領域で生成・整形し、成功時のみ dist/ へ反映する
  const targetDir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-exports-"));

  try {
    mkdirSync(targetDir, { recursive: true });

    const buildResult = await Bun.build({
      entrypoints: PUBLIC_SUBPATH_MODULES.map((name) =>
        path.resolve(root, "src", `${name}.ts`),
      ),
      outdir: targetDir,
      target: "node",
      format: "esm",
      minify: false,
      sourcemap: "none",
    });

    if (!buildResult.success) {
      const detail = buildResult.logs.map((l) => l.message).join("\n");
      throw new Error(`ESM エクスポートのビルドに失敗しました:\n${detail}`);
    }

    for (const modName of PUBLIC_SUBPATH_MODULES) {
      const jsName = `${modName}.js`;
      const jsPath = path.resolve(targetDir, jsName);
      const normalized = normalizeBuiltSource(readFileSync(jsPath, "utf8"));
      assertNodeSafeBundle(jsName, normalized);
      if (
        jsName === "markdown.js" &&
        /\bnode:(?:fs|path|child_process)\b/.test(normalized)
      ) {
        throw new Error(
          "生成された markdown.js に Node 専用組み込みモジュール依存が含まれています",
        );
      }
      writeFileSync(jsPath, normalized, "utf8");
    }

    emitPublicDeclarations(root, targetDir);
    copyFileSync(
      path.resolve(root, "src", "env.d.ts"),
      path.resolve(targetDir, "env.d.ts"),
    );
    assertDtsExportParity(root, targetDir);

    if (shouldFormat) {
      const fmtProc = Bun.spawnSync(
        ["bun", "fmt", "--no-script", "--", ...EXPORT_ARTIFACT_FILES],
        {
          cwd: targetDir,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      if (fmtProc.exitCode !== 0) {
        const stderr = new TextDecoder().decode(fmtProc.stderr).trim();
        throw new Error(
          `生成ファイルの bun fmt に失敗しました: ${stderr || `exitCode=${fmtProc.exitCode}`}`,
        );
      }
    }

    const outputs: Record<string, string> = {};
    for (const fileName of EXPORT_ARTIFACT_FILES) {
      outputs[fileName] = readFileSync(
        path.resolve(targetDir, fileName),
        "utf8",
      ).replace(/\r\n/g, "\n");
    }

    if (shouldWrite) {
      const distDir = path.resolve(root, "dist");
      rmSync(distDir, { recursive: true, force: true });
      cpSync(targetDir, distDir, { recursive: true });
    }

    return outputs;
  } finally {
    rmSync(targetDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const checkOnly = Bun.argv.slice(2).includes("--check");
    if (checkOnly) {
      const rootDir = path.resolve(import.meta.dir, "..");
      const expectedFiles = await buildNodeCompatibleExports(rootDir, {
        write: false,
        format: true,
      });
      const verified = verifyDistExportsSync({
        rootDir,
        expectedFiles,
        forbidBunGlobal: true,
      });
      console.log(
        `✅ Node/Bun 互換 ESM エクスポート同期確認 OK (dist/): ${verified.files.length} ファイル`,
      );
    } else {
      const outputs = await buildNodeCompatibleExports();
      const names = Object.keys(outputs).join(", ");
      console.log(
        `✅ Node/Bun 互換 ESM エクスポートを生成しました (dist/): ${names}`,
      );
    }
  } catch (err) {
    console.error(
      `[build:exports][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
