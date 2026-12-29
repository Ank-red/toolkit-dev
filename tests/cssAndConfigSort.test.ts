import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runCheck, runFmt } from "../src/check.ts";
import {
  sortCargoTomlContent,
  sortKnipJsonContent,
  sortTsconfigJsonContent,
} from "../src/configSort.ts";
import {
  sortCssDeclarations,
  sortMarkupStyleBlocks,
  sortStyleFileContent,
} from "../src/cssSort.ts";
import { withTempDir } from "../src/testing.ts";

describe("cssSort: CSS プロパティ宣言の論理グループ自動ソート", () => {
  test("カスタムプロパティ・all・ショートハンド先行・ベンダープレフィックス隣接・重複フォールバック順序を守る", () => {
    const input = [
      ".panel {",
      "  user-select: none;",
      "  border-bottom: 1px solid var(--line);",
      "  backdrop-filter: blur(8px);",
      "  height: 100vh;",
      "  padding-left: 1rem;",
      "  top: 0;",
      "  color: #fff;",
      "  -webkit-user-select: none;",
      "  height: 100dvh;",
      "  display: flex;",
      "  border: 2px solid transparent;",
      "  --panel-bg: #111;",
      "  padding: 0.5rem;",
      "  inset: 0;",
      "  -webkit-backdrop-filter: blur(8px);",
      "  position: sticky;",
      "  all: unset;",
      "}",
      "",
    ].join("\n");

    const sorted = sortCssDeclarations(input);
    expect(sorted).toBe(
      [
        ".panel {",
        "  --panel-bg: #111;",
        "  all: unset;",
        "  position: sticky;",
        "  inset: 0;",
        "  top: 0;",
        "  display: flex;",
        "  height: 100vh;",
        "  height: 100dvh;",
        "  padding: 0.5rem;",
        "  padding-left: 1rem;",
        "  color: #fff;",
        "  border: 2px solid transparent;",
        "  border-bottom: 1px solid var(--line);",
        "  -webkit-backdrop-filter: blur(8px);",
        "  backdrop-filter: blur(8px);",
        "  -webkit-user-select: none;",
        "  user-select: none;",
        "}",
        "",
      ].join("\n"),
    );

    // 2 回目の実行では 1 バイトも変化しない（完全べき等性）
    expect(sortCssDeclarations(sorted)).toBe(sorted);
  });

  test("直前コメント・同一行インラインコメント・ネスト規則・文字列内記号・@font-face 保護を正しく扱う", () => {
    const input = [
      "@font-face {",
      "  src: url('./a.woff2');",
      "  font-family: 'Demo';",
      "}",
      "",
      ".card {",
      "  /* ドラッグハンドル */",
      "  app-region: drag;",
      '  background-image: url("data:image/svg+xml;utf8,<svg>{a:1;b:2}</svg>");',
      "  z-index: 10; /* 最前面 */",
      "  position: relative;",
      "  &:hover {",
      "    opacity: 0.8;",
      "    color: red",
      "  }",
      "  cursor: pointer;",
      "  transform: translateY(0);",
      "}",
      "",
    ].join("\n");

    const sorted = sortCssDeclarations(input);
    expect(sorted).toBe(
      [
        "@font-face {",
        "  src: url('./a.woff2');",
        "  font-family: 'Demo';",
        "}",
        "",
        ".card {",
        "  position: relative;",
        "  z-index: 10; /* 最前面 */",
        '  background-image: url("data:image/svg+xml;utf8,<svg>{a:1;b:2}</svg>");',
        "  /* ドラッグハンドル */",
        "  app-region: drag;",
        "  &:hover {",
        "    color: red;",
        "    opacity: 0.8;",
        "  }",
        "  transform: translateY(0);",
        "  cursor: pointer;",
        "}",
        "",
      ].join("\n"),
    );
  });

  test(".svelte と .astro の <style> のみを整列し、<script>・フロントマター・SCSS は変更しない", () => {
    const svelteSource = [
      '<script lang="ts">',
      '  const fake = "<style>.a { z-index: 1; position: fixed; }</style>";',
      '  const trap = "</script><style>.c { z-index: 9; position: fixed; }</style>";',
      "</script>",
      "<!-- <style>.b { z-index: 1; position: fixed; }</style> -->",
      '<div class="box">{fake}{trap}</div>',
      "<style>",
      "  :global(.box) {",
      "    z-index: 2;",
      "    position: fixed;",
      "  }",
      "</style>",
      '<style lang="scss">',
      "  .skip { z-index: 2; position: fixed; }",
      "</style>",
      "",
    ].join("\n");

    const sortedSvelte = sortStyleFileContent("src/App.svelte", svelteSource);
    expect(sortedSvelte).toContain(
      'const fake = "<style>.a { z-index: 1; position: fixed; }</style>";',
    );
    expect(sortedSvelte).toContain(
      'const trap = "</script><style>.c { z-index: 9; position: fixed; }</style>";',
    );
    expect(sortedSvelte).toContain(
      "<!-- <style>.b { z-index: 1; position: fixed; }</style> -->",
    );
    expect(sortedSvelte).toContain(".skip { z-index: 2; position: fixed; }");
    expect(sortedSvelte).toContain(
      [
        "  :global(.box) {",
        "    position: fixed;",
        "    z-index: 2;",
        "  }",
      ].join("\n"),
    );

    const astroSource = [
      "---",
      'const raw = "<style>.x { color: red; display: grid; }</style>";',
      "---",
      "<div>{raw}</div>",
      "<style>",
      "  div { color: red; display: grid; }",
      "</style>",
      "",
    ].join("\n");

    const sortedAstro = sortMarkupStyleBlocks(astroSource, { isAstro: true });
    expect(sortedAstro).toContain(
      'const raw = "<style>.x { color: red; display: grid; }</style>";',
    );
    expect(sortedAstro).toContain("div { display: grid; color: red; }");
  });
});

describe("configSort: Cargo.toml / tsconfig.json / knip.json の自動ソート", () => {
  test("Cargo.toml の複数行依存・default 先行 features・優先度階層別 lints・コメント付着を維持して整列する", () => {
    const cargoInput = [
      "[package]",
      'name = "sample-crate"',
      'version = "1.0.0"',
      'edition = "2024"',
      "",
      "[features]",
      'osc-relay = ["dep:tokio"]',
      "bundled-font = []",
      'default = ["bundled-font"]',
      "",
      "[dependencies]",
      'thiserror = "2"',
      'tokio = { version = "1", features = [',
      '  "net",',
      '  "rt",',
      "] }",
      "# シリアライズ基盤",
      'serde = { version = "1", features = ["derive"] }',
      'anyhow = "1"',
      "",
      "[target.'cfg(windows)'.dependencies]",
      'windows-sys = "0.59"',
      'libloading = "0.8"',
      "",
      "[lints.clippy]",
      'too_many_lines = "allow"',
      'unwrap_used = "deny"',
      'cognitive_complexity = "warn"',
      'pedantic = { level = "warn", priority = -1 }',
      'dbg_macro = "deny"',
      "# キャスト許容",
      'cast_lossless = "allow"',
      "",
    ].join("\n");

    const sorted = sortCargoTomlContent(cargoInput);
    expect(sorted).toBe(
      [
        "[package]",
        'name = "sample-crate"',
        'version = "1.0.0"',
        'edition = "2024"',
        "",
        "[features]",
        'default = ["bundled-font"]',
        "bundled-font = []",
        'osc-relay = ["dep:tokio"]',
        "",
        "[dependencies]",
        'anyhow = "1"',
        "# シリアライズ基盤",
        'serde = { version = "1", features = ["derive"] }',
        'thiserror = "2"',
        'tokio = { version = "1", features = [',
        '  "net",',
        '  "rt",',
        "] }",
        "",
        "[target.'cfg(windows)'.dependencies]",
        'libloading = "0.8"',
        'windows-sys = "0.59"',
        "",
        "[lints.clippy]",
        'pedantic = { level = "warn", priority = -1 }',
        'dbg_macro = "deny"',
        'unwrap_used = "deny"',
        'cognitive_complexity = "warn"',
        "# キャスト許容",
        'cast_lossless = "allow"',
        'too_many_lines = "allow"',
        "",
      ].join("\n"),
    );

    expect(sortCargoTomlContent(sorted)).toBe(sorted);
  });

  test("tsconfig.json と knip.json のキー・glob 配列（否定 ! 末尾）・bun fmt 単一行配列とのべき等性を満たす", () => {
    const rawTsconfig = JSON.stringify(
      {
        exclude: ["node_modules", "dist", ".worktrees", "dist"],
        include: ["tests/**/*.ts", "!src/generated/**", "src/**/*.ts"],
        compilerOptions: {
          strict: true,
          target: "ESNext",
          types: ["vite/client", "bun"],
          allowJs: true,
        },
        extends: "@tsconfig/svelte/tsconfig.json",
      },
      null,
      2,
    );

    const sortedTs = sortTsconfigJsonContent(rawTsconfig);
    const parsedTs = JSON.parse(sortedTs) as Record<string, unknown>;
    expect(Object.keys(parsedTs)).toEqual([
      "extends",
      "compilerOptions",
      "include",
      "exclude",
    ]);
    expect(parsedTs["include"]).toEqual([
      "src/**/*.ts",
      "tests/**/*.ts",
      "!src/generated/**",
    ]);
    expect(parsedTs["exclude"]).toEqual([".worktrees", "dist", "node_modules"]);
    const co = parsedTs["compilerOptions"] as Record<string, unknown>;
    expect(Object.keys(co)).toEqual(["allowJs", "strict", "target", "types"]);
    expect(co["types"]).toEqual(["bun", "vite/client"]);

    // bun fmt が短い配列を単一行化した状態でも「整列済み」と判定して書き換えない
    const bunFormattedSingleLine =
      '{\n  "compilerOptions": {\n    "allowJs": true,\n    "strict": true\n  },\n  "exclude": [".worktrees", "dist", "node_modules"]\n}\n';
    expect(sortTsconfigJsonContent(bunFormattedSingleLine)).toBe(
      bunFormattedSingleLine,
    );

    // JSONC（行コメント・ブロックコメント・末尾カンマ）を含む tsconfig.json も安全に整列できる
    const jsoncTsconfig = [
      "{",
      "  // 除外パス",
      '  "exclude": ["node_modules", "dist",],',
      "  /* コンパイラ設定 */",
      '  "compilerOptions": {',
      '    "target": "ESNext",',
      '    "strict": true,',
      "  },",
      "}",
    ].join("\n");
    const sortedJsonc = JSON.parse(
      sortTsconfigJsonContent(jsoncTsconfig),
    ) as Record<string, unknown>;
    expect(Object.keys(sortedJsonc)).toEqual(["compilerOptions", "exclude"]);
    expect(sortedJsonc["exclude"]).toEqual(["dist", "node_modules"]);

    const rawKnip = JSON.stringify({
      project: ["tests/**/*.ts", "!src/vendor/**", "src/**/*.ts"],
      entry: ["src/vite.ts", "src/contract.ts", "src/vite.ts"],
      $schema: "https://unpkg.com/knip@6/schema.json",
    });
    const sortedKnip = JSON.parse(sortKnipJsonContent(rawKnip)) as Record<
      string,
      unknown
    >;
    expect(Object.keys(sortedKnip)).toEqual(["$schema", "entry", "project"]);
    expect(sortedKnip["entry"]).toEqual(["src/contract.ts", "src/vite.ts"]);
    expect(sortedKnip["project"]).toEqual([
      "src/**/*.ts",
      "tests/**/*.ts",
      "!src/vendor/**",
    ]);
  });

  test("runCheck が未整列の CSS / Cargo.toml を検出し、runFmt 実行後に合格する", async () => {
    await withTempDir("ank-sort-gate-", (dir) => {
      mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFileSync(path.join(dir, "AGENTS.md"), "# AGENTS\n", "utf8");
      writeFileSync(path.join(dir, "README.md"), "# Demo\n", "utf8");
      writeFileSync(
        path.join(dir, "LICENSE"),
        "GNU GENERAL PUBLIC LICENSE\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          name: "demo-sort-app",
          version: "1.0.0",
          license: "GPL-3.0-only",
        }),
        "utf8",
      );
      writeFileSync(
        path.join(dir, "rustfmt.toml"),
        'edition = "2024"\nstyle_edition = "2024"\nnewline_style = "Unix"\n',
        "utf8",
      );
      writeFileSync(
        path.join(dir, "clippy.toml"),
        "allow-unwrap-in-tests = true\nallow-expect-in-tests = true\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "Cargo.toml"),
        [
          "[package]",
          'name = "demo"',
          'version = "1.0.0"',
          'license = "GPL-3.0-only"',
          "publish = false",
          'edition = "2024"',
          'rust-version = "1.90"',
          "",
          "[dependencies]",
          'zlib = "1"',
          'anyhow = "1"',
          "",
          "[lints.rust]",
          'unsafe_code = "deny"',
          'unsafe_op_in_unsafe_fn = "deny"',
          "",
          "[lints.clippy]",
          'pedantic = { level = "warn", priority = -1 }',
          'dbg_macro = "deny"',
          'expect_used = "deny"',
          'todo = "deny"',
          'unimplemented = "deny"',
          'unwrap_used = "deny"',
          'cognitive_complexity = "warn"',
          'undocumented_unsafe_blocks = "warn"',
          "",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src", "app.css"),
        ".box {\n  color: red;\n  display: flex;\n}\n",
        "utf8",
      );

      const noopRunner = () => ({ exitCode: 0, stdout: "", stderr: "" });

      expect(() => runCheck({ dir, runCommand: noopRunner })).toThrow(
        /\[sort-check\]/,
      );

      runFmt({ dir, runCommand: noopRunner });
      expect(readFileSync(path.join(dir, "src", "app.css"), "utf8")).toContain(
        "display: flex;\n  color: red;",
      );
      expect(readFileSync(path.join(dir, "Cargo.toml"), "utf8")).toContain(
        'anyhow = "1"\nzlib = "1"',
      );

      expect(() => runCheck({ dir, runCommand: noopRunner })).not.toThrow();
    });
  });
});
