import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  generateArchitectureMarkdown,
  runArchitectureCli,
} from "../src/architecture.ts";
import { cleanDocLine } from "../src/architectureFormat.ts";
import { withTempDir } from "../src/testing.ts";

describe("architecture: README/ARCHITECTURE.md 自動生成・差分検査", () => {
  test("TS/Rust モジュール解析・Mermaid 依存図・型/関数/Tauri コマンド抽出・除外ディレクトリ・manual ブロック保持が機能する", async () => {
    await withTempDir("ank-arch-test-", (dir) => {
      mkdirSync(path.join(dir, "src"), { recursive: true });
      mkdirSync(path.join(dir, "src-tauri", "src"), { recursive: true });
      mkdirSync(path.join(dir, "node_modules", "pkg"), { recursive: true });
      mkdirSync(path.join(dir, "dist"), { recursive: true });
      mkdirSync(path.join(dir, "dist-worker"), { recursive: true });
      mkdirSync(path.join(dir, "src-tauri", "resources"), { recursive: true });
      mkdirSync(path.join(dir, "README"), { recursive: true });

      // 除外ディレクトリ配下のファイルは含まれないこと
      writeFileSync(
        path.join(dir, "node_modules", "pkg", "index.js"),
        "export function ignored() {}\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "dist", "bundle.js"),
        "export function ignoredDist() {}\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "dist-worker", "worker.mjs"),
        "export function ignoredWorkerBundle() {}\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src-tauri", "resources", "bridge.mjs"),
        "export function ignoredTauriResourceBundle() {}\n",
        "utf8",
      );

      writeFileSync(
        path.join(dir, "src", "types.ts"),
        [
          "/** 共通型定義モジュール */",
          "/** 操作イベント */",
          "export type ActionEvent =",
          '  | { kind: "start"; id: string }',
          '  | { kind: "stop"; reason: string };',
          "",
          "export interface UndocumentedConfig {",
          "  flag: boolean;",
          "}",
        ].join("\n"),
        "utf8",
      );

      writeFileSync(
        path.join(dir, "src", "app.ts"),
        [
          "/** アプリ本体エントリ */",
          'import type { ActionEvent } from "./types.ts";',
          "/** イベントを処理する */",
          "export function handleEvent(ev: ActionEvent): string {",
          "  return ev.kind;",
          "}",
          "/** イベントバス管理クラス */",
          "export class EventBus {",
          "  readonly ready = true;",
          "}",
          "export function undocumentedHelper(): void {}",
        ].join("\n"),
        "utf8",
      );

      writeFileSync(
        path.join(dir, "src-tauri", "src", "main.rs"),
        [
          "//! Tauri バックエンドエントリ",
          "/// アプリ状態",
          "pub struct AppState {",
          "    pub ready: bool,",
          "}",
          "/// 処理ステータス",
          "pub enum RunStatus {",
          "    Idle,",
          "    Running,",
          "}",
          "/// バージョンを取得する",
          "#[tauri::command]",
          "pub fn get_version() -> String {",
          '    "1.0.0".to_string()',
          "}",
        ].join("\n"),
        "utf8",
      );

      // 既存 manual ブロック
      const archPath = path.join(dir, "README", "ARCHITECTURE.md");
      writeFileSync(
        archPath,
        [
          "# old",
          "<!-- manual:start -->",
          "## 手動設計メモ",
          "ここは再生成後も必ず保持される。",
          "<!-- manual:end -->",
        ].join("\n"),
        "utf8",
      );

      const result = generateArchitectureMarkdown({ dir });
      expect(existsSync(result.outputFile)).toBe(true);
      expect(result.markdown).not.toContain("node_modules/pkg/index.js");
      expect(result.markdown).not.toContain("dist/bundle.js");
      expect(result.markdown).not.toContain("dist-worker/worker.mjs");
      expect(result.markdown).not.toContain("src-tauri/resources/bridge.mjs");
      expect(result.markdown).toContain("src/types.ts");
      expect(result.markdown).toContain("src/app.ts");
      expect(result.markdown).toContain("src-tauri/src/main.rs");
      expect(result.markdown).toContain("n_src_app_ts --> n_src_types_ts");
      expect(result.markdown).toContain("discriminated-union");
      expect(result.markdown).toContain("ActionEvent");
      expect(result.markdown).toContain("`class`");
      expect(result.markdown).toContain("`EventBus`");
      expect(result.markdown).toContain("pub struct");
      expect(result.markdown).toContain("AppState");
      expect(result.markdown).toContain("pub enum");
      expect(result.markdown).toContain("RunStatus");
      expect(result.markdown).toContain("tauri-command");
      expect(result.markdown).toContain("get_version");
      expect(result.markdown).toContain("ここは再生成後も必ず保持される。");
      expect(result.metrics.undocumentedExports.map((u) => u.name)).toEqual([
        "UndocumentedConfig",
        "undocumentedHelper",
      ]);

      // --check は差分なしなら正常終了
      expect(() => runArchitectureCli(["--dir", dir, "--check"])).not.toThrow();

      // 手動で外枠を崩すと --check は非ゼロ相当の例外を送出する
      writeFileSync(
        archPath,
        readFileSync(archPath, "utf8").replace("src/app.ts", "src/stale.ts"),
        "utf8",
      );
      expect(() => runArchitectureCli(["--dir", dir, "--check"])).toThrow(
        /差分があります/,
      );
    });
  });

  test("ノード数過多時は Mermaid 図をレイヤー集約へ切り替え、800 行超ファイルを警告する", async () => {
    await withTempDir("ank-arch-agg-", (dir) => {
      mkdirSync(path.join(dir, "src"), { recursive: true });
      mkdirSync(path.join(dir, "scripts"), { recursive: true });

      const bigLines = Array.from(
        { length: 805 },
        (_, i) => `// line ${i + 1}`,
      );
      writeFileSync(
        path.join(dir, "src", "huge.ts"),
        bigLines.join("\n"),
        "utf8",
      );
      writeFileSync(
        path.join(dir, "scripts", "build.ts"),
        'import "../src/huge.ts";\n',
        "utf8",
      );

      const result = generateArchitectureMarkdown({
        dir,
        maxMermaidNodes: 1,
        maxFileLines: 800,
      });

      expect(result.markdown).toContain("レイヤー単位に集約して表示");
      expect(result.markdown).toContain('n_scripts["scripts (1)"]');
      expect(result.markdown).toContain('n_src["src (1)"]');
      expect(result.markdown).toContain("n_scripts --> n_src");
      expect(result.metrics.oversizedFiles).toEqual([
        { relPath: "src/huge.ts", lines: 805 },
      ]);
      expect(result.markdown).toContain("`src/huge.ts`: **805** 行");
    });
  });

  test("dist-playground と dist-site 配下のファイルが解析対象から除外される", async () => {
    await withTempDir("ank-arch-excluded-", (dir) => {
      mkdirSync(path.join(dir, "src"), { recursive: true });
      mkdirSync(path.join(dir, "dist-playground"), { recursive: true });
      mkdirSync(path.join(dir, "dist-site", "assets"), { recursive: true });

      writeFileSync(
        path.join(dir, "src", "entry.ts"),
        "/** エントリポイント */\nexport function run(): void {}\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "dist-playground", "app.js"),
        "export function ignoredPlayground() {}\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "dist-site", "assets", "bundle.js"),
        "export function ignoredSite() {}\n",
        "utf8",
      );

      const result = generateArchitectureMarkdown({ dir });
      expect(result.markdown).toContain("src/entry.ts");
      expect(result.markdown).not.toContain("dist-playground");
      expect(result.markdown).not.toContain("dist-site");
      expect(result.metrics.totalModules).toBe(1);
    });
  });

  test("cleanDocLine はエスケープ済みバッククォートを正規化し、偶数時は保持・奇数時のみ除去と記号エスケープを行う", () => {
    expect(cleanDocLine("/** \\`__APP_VERSION__\\` を返す */")).toBe(
      "`__APP_VERSION__` を返す",
    );
    expect(cleanDocLine(" * `__APP_VERSION__` と `__APP_*__` の説明")).toBe(
      "`__APP_VERSION__` と `__APP_*__` の説明",
    );
    expect(cleanDocLine(" * `__APP_VERSION__ の未閉じ説明")).toBe(
      "\\_\\_APP\\_VERSION\\_\\_ の未閉じ説明",
    );
    expect(cleanDocLine(" * `__APP_*__ 未閉じ")).toBe(
      "\\_\\_APP\\_\\*\\_\\_ 未閉じ",
    );
  });

  test("`__APP_VERSION__` や __APP_*__ を含む doc コメントから生成した ARCHITECTURE.md が bun fmt と --check で完全一致する", async () => {
    await withTempDir("ank-arch-fmt-idempotent-", (dir) => {
      mkdirSync(path.join(dir, "src"), { recursive: true });

      writeFileSync(
        path.join(dir, "src", "defines.ts"),
        [
          "/** Vite 向け `__APP_*__` および `__APP_VERSION__` 定義モジュール */",
          "/** `__APP_VERSION__` 定数を格納する設定 */",
          "export interface AppDefineOptions {",
          "  version: string;",
          "}",
          "/** 未クォート __APP_*__ を含む説明 */",
          "export function createQuoted(): string {",
          '  return "ok";',
          "}",
          "/** \\`__APP_TITLE__\\` と未閉じ `__APP_NAME__ の説明 */",
          "export function createMixed(): string {",
          '  return "mixed";',
          "}",
        ].join("\n"),
        "utf8",
      );

      const result = generateArchitectureMarkdown({ dir });
      expect(result.markdown).toContain("`__APP_VERSION__`");
      expect(result.markdown).toContain("`__APP_*__`");
      expect(result.markdown).toContain("\\_\\_APP\\_NAME\\_\\_");

      const fmtCheck = Bun.spawnSync(
        ["bun", "fmt", "--no-script", "--check", result.outputFile],
        {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(fmtCheck.exitCode).toBe(0);

      expect(() => runArchitectureCli(["--dir", dir, "--check"])).not.toThrow();
    });
  });

  test("テンプレートリテラル内の擬似 export / import と Rust #[cfg(test)] mod を除外し、TS 関数オーバーロードの JSDoc を引き継ぐ", async () => {
    await withTempDir("ank-arch-ast-safety-", (dir) => {
      mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFileSync(
        path.join(dir, "src", "templateGen.ts"),
        [
          "/** コード生成テンプレート */",
          "/** 出力文字列を組み立てる */",
          "export function renderCode(mode: 'ts'): string;",
          "export function renderCode(mode: 'js'): string;",
          "export function renderCode(mode: 'ts' | 'js'): string {",
          "  return `",
          'import { ghost } from "./ghost.ts";',
          "export interface FakeGeneratedInterface { id: string; }",
          "export function fakeGeneratedFn(): void {}",
          "`;",
          "}",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src", "lib.rs"),
        [
          "//! Rust ライブラリ",
          "/// 本番の公開関数",
          "pub fn compute_value<T>(input: T) -> T {",
          "    input",
          "}",
          "",
          "#[cfg(test)]",
          "mod tests {",
          "    pub struct TestFixture {",
          "        pub count: usize,",
          "    }",
          "    pub fn helper_without_doc() -> usize {",
          "        1",
          "    }",
          "}",
        ].join("\n"),
        "utf8",
      );

      const res = generateArchitectureMarkdown({ dir, check: true });
      expect(res.metrics.undocumentedExports).toEqual([]);
      const allTypeNames = res.modules.flatMap((m) =>
        m.types.map((t) => t.name),
      );
      const allFnNames = res.modules.flatMap((m) =>
        m.functions.map((f) => f.name),
      );
      expect(allTypeNames).toEqual([]);
      expect(allFnNames).toEqual(["compute_value", "renderCode"]);
    });
  });
});
