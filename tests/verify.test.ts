import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateArchitectureMarkdown } from "../src/architecture.ts";
import { isForbiddenSecretPath } from "../src/securityPolicy.ts";
import { withTempDir } from "../src/testing.ts";
import { verifyRepository } from "../src/verify.ts";

function writeFiles(
  rootDir: string,
  files: Record<string, string>,
  syncArchitecture = true,
): void {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(rootDir, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }
  if (syncArchitecture) {
    generateArchitectureMarkdown({ dir: rootDir });
  }
}

function makeBaseValidApp(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    "AGENTS.md": "# AGENTS\n",
    "README.md": "# App\n",
    LICENSE: "GNU GENERAL PUBLIC LICENSE\nVersion 3\n",
    "package.json": JSON.stringify(
      {
        name: "sample-app",
        version: "1.0.0",
        license: "GPL-3.0-only",
        dependencies: { beercss: "^5.0.0" },
      },
      null,
      2,
    ),
    "vite.config.ts":
      'import { beerCssFontSanitizerPlugin } from "@ankred/toolkit-ui/vite";\nexport default { plugins: [beerCssFontSanitizerPlugin()] };\n',
    "index.html":
      '<!doctype html><html><head><title>App</title></head><body><script type="module" src="/src/main.ts"></script></body></html>\n',
    "src/main.ts":
      'import { mount } from "svelte";\nimport App from "./App.svelte";\nmount(App, { target: document.body });\n',
    "src/app.css":
      ":focus-visible { outline: 2px solid; }\n@media (prefers-reduced-motion: reduce) {}\n",
    "src/core/model.ts":
      "/** モデル */\nexport interface Item { id: string; }\n",
    "src/states/appState.svelte.ts":
      'import type { Item } from "../core/model.ts";\n/** 状態 */\nexport function createState(): Item { return { id: "1" }; }\n',
    "src/components/BarTop.svelte":
      '<script lang="ts">\nimport { createState } from "../states/appState.svelte.ts";\nvoid createState;\n</script>\n<h1>Title</h1><h2>Sub</h2>\n',
    "src/views/Home.svelte":
      '<script lang="ts">\nimport BarTop from "../components/BarTop.svelte";\n</script>\n<BarTop />\n',
    "tests/sample.test.ts":
      'import { test } from "bun:test";\ntest("ok", () => {});\n',
    ...overrides,
  };
}

describe("verify: リポジトリ規約・構造機械検証", () => {
  test("規約準拠のリポジトリは違反 0 件で合格する", async () => {
    await withTempDir("ank-verify-ok-", (dir) => {
      writeFiles(dir, makeBaseValidApp());
      const result = verifyRepository({ dir });
      expect(result.violations).toEqual([]);
      expect(result.executedRules.length).toBeGreaterThanOrEqual(8);
    });
  });

  test("必須/禁止ドキュメント・ライセンス不整合・Tauri バージョン不一致を検出する", async () => {
    await withTempDir("ank-verify-doc-lic-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "CLAUDE.md": "# dup\n",
          "context_dump.md": "# stray\n",
          LICENSE: "All Rights Reserved\n",
          "package.json": JSON.stringify({
            name: "priv-app",
            version: "1.2.0",
            license: "UNLICENSED",
            private: false,
          }),
          "src-tauri/Cargo.toml":
            '[package]\nname = "priv-app"\nversion = "1.0.0"\nlicense = "GPL-3.0-only"\n',
        }),
      );
      const result = verifyRepository({ dir });
      const rules = result.violations.map((v) => v.rule);
      expect(rules).toContain("repo-docs");
      expect(rules).toContain("license-consistency");
      expect(
        result.violations.some((v) => v.message.includes("CLAUDE.md")),
      ).toBe(true);
      expect(
        result.violations.some((v) => v.message.includes("context*.md")),
      ).toBe(true);
      expect(result.violations.some((v) => v.message.includes("private"))).toBe(
        true,
      );
      expect(
        result.violations.some((v) => v.message.includes("バージョン不一致")),
      ).toBe(true);
      expect(
        result.violations.some((v) => v.message.includes("ライセンス不一致")),
      ).toBe(true);
    });
  });

  test("曖昧ファイル名・src 内テスト・層方向逆流・非 runes states ファイルを検出する", async () => {
    await withTempDir("ank-verify-layer-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "src/core/utils.ts": "export const x = 1;\n",
          "src/core/inline.test.ts": "export const t = 1;\n",
          "src/core/badImport.ts":
            'import BarTop from "../components/BarTop.svelte";\nexport const ref = BarTop;\n',
          "src/states/plainHelper.ts": "export const h = 1;\n",
        }),
      );
      const result = verifyRepository({ dir });
      expect(
        result.violations.some(
          (v) => v.rule === "file-hygiene" && v.file.endsWith("utils.ts"),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) => v.rule === "file-hygiene" && v.file.endsWith("inline.test.ts"),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "layer-direction" && v.file.endsWith("badImport.ts"),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "layer-direction" && v.file.endsWith("plainHelper.ts"),
        ),
      ).toBe(true);
    });
  });

  test("div#app・外部フォント CDN・サニタイザ未適用・見出し飛び越し・ネイティブ alert を検出する", async () => {
    await withTempDir("ank-verify-web-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "index.html":
            '<html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter" /></head><body><div id="app"></div></body></html>',
          "src/main.ts": "console.log('no mount target');\n",
          "vite.config.ts": "export default { plugins: [] };\n",
          "src/app.css": "body { color: inherit; }\n",
          "src/views/Home.svelte":
            '<script lang="ts">\n// confirm("commented out")\nfunction boom() { window.alert("ng"); }\nvoid boom;\n</script>\n<h1>Top</h1><h3>Skip</h3>\n',
        }),
      );
      const result = verifyRepository({ dir });
      expect(
        result.violations.some(
          (v) => v.rule === "web-entry" && v.file === "index.html",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) => v.rule === "web-entry" && v.file === "src/main.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) => v.rule === "no-external-font-cdn" && v.file === "index.html",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "no-external-font-cdn" && v.file === "vite.config.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "svelte-a11y-hygiene" &&
            v.message.includes("見出し階層"),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "svelte-a11y-hygiene" &&
            v.message.includes("window.alert("),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "svelte-a11y-hygiene" &&
            v.message.includes(":focus-visible"),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "svelte-a11y-hygiene" &&
            v.message.includes("prefers-reduced-motion"),
        ),
      ).toBe(true);
    });
  });

  test("正規表現リテラル内の cdn\\.jsdelivr\\.net には誤爆しない", async () => {
    await withTempDir("ank-verify-regex-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "src/core/sanitizer.ts":
            "/** サニタイザ */\nexport const RE = /cdn\\.jsdelivr\\.net/i;\n",
        }),
      );
      const result = verifyRepository({ dir });
      expect(
        result.violations.filter((v) => v.rule === "no-external-font-cdn"),
      ).toEqual([]);
    });
  });

  test("断片化ファイル名・内部バレル・State/Store混在・getOpsContext・op番号テスト・実装凍結テスト・旧規約パスを検出する", async () => {
    await withTempDir("ank-verify-nextgen-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "AGENTS.md": "# AGENTS\n- `../ankred-handler-one/COMMON_AGENTS.md`\n",
          "src/core/reconcilerHelpers.ts": "export const a = 1;\n",
          "src/core/reconcilerStepsEarly.ts": "export const b = 2;\n",
          "src/core/internalBarrel.ts":
            'export { a } from "./reconcilerHelpers.ts";\n',
          "src/components/CommonModal.svelte": "<div>modal</div>\n",
          "src/states/mapStore.svelte.ts":
            "export const mapStore = { ready: true };\n",
          "src/states/ledgerState.svelte.ts":
            "function getOpsContext() { return {}; }\nexport const s = getOpsContext();\n",
          "tests/op24Hardening.test.ts":
            'import { test } from "bun:test";\ntest("x", () => {});\n',
          "tests/sourceGrep.test.ts":
            'import { readFileSync } from "node:fs";\nconst code = readFileSync(new URL("../src/views/Home.svelte", import.meta.url), "utf8");\nvoid code;\n',
        }),
      );
      const result = verifyRepository({ dir });

      expect(
        result.violations.some(
          (v) => v.rule === "repo-docs" && v.file === "AGENTS.md",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "file-hygiene" &&
            v.file === "src/core/reconcilerHelpers.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "file-hygiene" &&
            v.file === "src/core/reconcilerStepsEarly.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "file-hygiene" &&
            v.file === "src/components/CommonModal.svelte",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "no-internal-barrel" &&
            v.file === "src/core/internalBarrel.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "state-hygiene" &&
            v.file === "src/states/mapStore.svelte.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "state-hygiene" &&
            v.file === "src/states/ledgerState.svelte.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "test-hygiene" &&
            v.file === "tests/op24Hardening.test.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "test-hygiene" && v.file === "tests/sourceGrep.test.ts",
        ),
      ).toBe(true);
    });
  });

  test("既定では 800 行超の凝集ファイルを違反とせず、maxFileLines 明示設定時のみ検査し、ARCHITECTURE.md 未生成・doc 未記載は既定で検出する", async () => {
    await withTempDir("ank-verify-lines-", (dir) => {
      const bigBody = [
        "/** 凝集ドメインクラス */",
        "export class DomainEngine {",
        ...Array.from({ length: 820 }, (_, i) => `  // line ${i}`),
        "}",
      ].join("\n");
      writeFiles(
        dir,
        makeBaseValidApp({
          "src/core/domainEngine.ts": bigBody,
        }),
      );

      const defaultRes = verifyRepository({ dir });
      expect(defaultRes.violations).toEqual([]);

      const explicitRes = verifyRepository({ dir, maxFileLines: 800 });
      expect(
        explicitRes.violations.some(
          (v) =>
            v.rule === "architecture-metrics" &&
            v.file === "src/core/domainEngine.ts",
        ),
      ).toBe(true);

      rmSync(path.join(dir, "README", "ARCHITECTURE.md"), { force: true });
      writeFileSync(
        path.join(dir, "src", "core", "undoc.ts"),
        "export function missingDocFn(): number { return 1; }\n",
        "utf8",
      );
      const missingArchRes = verifyRepository({ dir });
      expect(
        missingArchRes.violations.some(
          (v) =>
            v.rule === "architecture-metrics" &&
            v.file === "README/ARCHITECTURE.md",
        ),
      ).toBe(true);
      expect(
        missingArchRes.violations.some(
          (v) =>
            v.rule === "architecture-metrics" &&
            v.file === "src/core/undoc.ts" &&
            v.message.includes("missingDocFn"),
        ),
      ).toBe(true);
    });
  });

  test("テンプレート文字列内の export {} と後続の import ... from './...' をバレル再エクスポートと誤検知しない", async () => {
    await withTempDir("ank-verify-non-barrel-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "src/core/peer.ts": "/** 補助値 */\nexport const PEER = 1;\n",
          "src/core/templateGen.ts": [
            "/** テンプレート生成 */",
            'import { PEER } from "./peer.ts";',
            "export function renderDts(): string {",
            "  return `declare global { interface Window { x?: number } }\\nexport {};\\n${PEER}`;",
            "}",
            "function buildImportLine(): string {",
            '  return `import { app } from "./app.ts";`;',
            "}",
            "export const SAMPLE = buildImportLine();",
          ].join("\n"),
        }),
      );

      const res = verifyRepository({ dir });
      expect(
        res.violations.filter((v) => v.rule === "no-internal-barrel"),
      ).toEqual([]);
    });
  });

  test("設定ロック (tsconfig / bunfig / gitattributes / bun --bun) と動的 import 層違反を検出する", async () => {
    await withTempDir("ank-verify-std-cfg-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          ".gitattributes": "*.png binary\n",
          "bunfig.toml": "[fmt]\nsortPackageJson = false\njsdoc = true\n",
          "tsconfig.json": JSON.stringify({
            compilerOptions: {
              strict: true,
              noPropertyAccessFromIndexSignature: false,
            },
          }),
          "package.json": JSON.stringify({
            name: "sample-app",
            version: "1.0.0",
            license: "GPL-3.0-only",
            scripts: { build: "vite build" },
            dependencies: { beercss: "^5.0.0" },
          }),
          "src/core/dynBad.ts":
            'export async function load() { return import("../views/Home.svelte"); }\n',
        }),
      );

      const res = verifyRepository({ dir });
      const stdMsgs = res.violations
        .filter((v) => v.rule === "standard-configs")
        .map((v) => `${v.file}:${v.message}`);
      expect(stdMsgs.some((m) => m.startsWith(".gitattributes:"))).toBe(true);
      expect(stdMsgs.some((m) => m.startsWith("bunfig.toml:"))).toBe(true);
      expect(
        stdMsgs.some(
          (m) =>
            m.startsWith("tsconfig.json:") &&
            m.includes("noPropertyAccessFromIndexSignature"),
        ),
      ).toBe(true);
      expect(
        stdMsgs.some(
          (m) => m.startsWith("package.json:") && m.includes("bun --bun"),
        ),
      ).toBe(true);
      expect(
        res.violations.some(
          (v) =>
            v.rule === "layer-direction" && v.file === "src/core/dynBad.ts",
        ),
      ).toBe(true);
    });
  });

  test("Cargo 厳格基準 (公開クレート missing_docs / allow 理由コメント / publish=false) を検査する", async () => {
    await withTempDir("ank-verify-cargo-", (dir) => {
      writeFiles(dir, {
        "AGENTS.md": "# AGENTS\n",
        "README.md": "# Crate\n",
        LICENSE: "Mozilla Public License Version 2.0\n",
        "rustfmt.toml":
          'edition = "2024"\nstyle_edition = "2024"\nnewline_style = "Unix"\n',
        "clippy.toml":
          "allow-unwrap-in-tests = true\nallow-expect-in-tests = true\n",
        "Cargo.toml": [
          "[package]",
          'name = "demo-crate"',
          'version = "1.0.0"',
          'license = "MPL-2.0"',
          'edition = "2024"',
          'rust-version = "1.90"',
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
          'similar_names = "allow"',
          "",
        ].join("\n"),
      });

      const resBad = verifyRepository({ dir });
      expect(
        resBad.violations.some(
          (v) =>
            v.rule === "cargo-hygiene" && v.message.includes("missing_docs"),
        ),
      ).toBe(true);
      expect(
        resBad.violations.some(
          (v) =>
            v.rule === "cargo-hygiene" && v.message.includes("similar_names"),
        ),
      ).toBe(true);

      writeFileSync(
        path.join(dir, "Cargo.toml"),
        [
          "[package]",
          'name = "demo-crate"',
          'version = "1.0.0"',
          'license = "MPL-2.0"',
          'edition = "2024"',
          'rust-version = "1.90"',
          "",
          "[lints.rust]",
          'missing_docs = "warn"',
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
          "# 座標軸の対称的な変数名を許容",
          'similar_names = "allow"',
          "",
        ].join("\n"),
        "utf8",
      );

      const resOk = verifyRepository({ dir });
      expect(resOk.violations).toEqual([]);
    });
  });

  test("Cargo / Tauri ビルド出力先ロック (個別 .cargo/config.toml・scripts --target-dir・共有環境での個別 target/ 残存) を検証する", async () => {
    const validCargoToml = [
      "[package]",
      'name = "beluga-demo"',
      'version = "1.0.0"',
      "publish = false",
      'license = "UNLICENSED"',
      'edition = "2024"',
      'rust-version = "1.90"',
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
    ].join("\n");

    await withTempDir("ank-verify-cargo-target-lock-", (workspaceDir) => {
      const repoDir = path.join(workspaceDir, "repo");
      const sharedCargoHome = path.join(workspaceDir, "home", ".cargo");
      const unsharedCargoHome = path.join(workspaceDir, "plain-home", ".cargo");
      const sharedTargetPath = path
        .join(workspaceDir, ".cargo-target")
        .replace(/\\/g, "/");

      writeFiles(sharedCargoHome, {
        "config.toml": `[build]\ntarget-dir = "${sharedTargetPath}"\n`,
      });
      writeFiles(unsharedCargoHome, {
        "config.toml": '[profile.dev]\ndebug = "line-tables-only"\n',
      });

      writeFiles(repoDir, {
        "AGENTS.md": "# AGENTS\n",
        "README.md": "# App\n",
        LICENSE: "Copyright (c) ANKRED. All Rights Reserved.\n",
        ".gitattributes": "* text=auto eol=lf\n",
        "bunfig.toml":
          "[fmt]\nsortPackageJson = true\njsdoc = true\n\n[fmt.sortImports]\nnewlinesBetween = false\n",
        "package.json": JSON.stringify({
          name: "beluga-demo",
          version: "1.0.0",
          private: true,
          license: "UNLICENSED",
          scripts: {
            "tauri:bad":
              "tauri build --bundles nsis -- --target-dir src-tauri/target",
          },
        }),
        "src-tauri/Cargo.toml": validCargoToml,
        "src-tauri/rustfmt.toml":
          'edition = "2024"\nstyle_edition = "2024"\nnewline_style = "Unix"\n',
        "src-tauri/clippy.toml":
          "allow-unwrap-in-tests = true\nallow-expect-in-tests = true\n",
        "src-tauri/.cargo/config.toml": '[build]\ntarget-dir = "target"\n',
        "src-tauri/target/CACHEDIR.TAG":
          "Signature: 8a477f597d28d172789f06886806bc55\n",
      });

      const resBad = verifyRepository({
        dir: repoDir,
        cargoHomeDir: sharedCargoHome,
        env: { CARGO_TARGET_DIR: "src-tauri/target" },
      });
      const cargoViolations = resBad.violations.filter(
        (v) => v.rule === "cargo-hygiene",
      );
      expect(
        cargoViolations.some(
          (v) =>
            v.file === "src-tauri/.cargo/config.toml" &&
            v.message.includes("build.target-dir"),
        ),
      ).toBe(true);
      expect(
        cargoViolations.some(
          (v) =>
            v.file === "package.json" &&
            v.message.includes("scripts.tauri:bad"),
        ),
      ).toBe(true);
      expect(
        cargoViolations.some(
          (v) => v.file === "." && v.message.includes("CARGO_TARGET_DIR"),
        ),
      ).toBe(true);
      expect(cargoViolations.some((v) => v.file === "src-tauri/target")).toBe(
        true,
      );

      // CI 環境または共有 target-dir 未設定環境では標準の src-tauri/target が存在しても誤爆しない
      writeFiles(repoDir, {
        "package.json": JSON.stringify({
          name: "beluga-demo",
          version: "1.0.0",
          private: true,
          license: "UNLICENSED",
          scripts: { build: "bun --bun vite build" },
        }),
      });
      const localCargoConfig = path.join(
        repoDir,
        "src-tauri",
        ".cargo",
        "config.toml",
      );
      writeFileSync(
        localCargoConfig,
        '[profile.dev]\ndebug = "line-tables-only"\n',
        "utf8",
      );

      const resCi = verifyRepository({
        dir: repoDir,
        cargoHomeDir: sharedCargoHome,
        env: { CI: "true" },
      });
      expect(resCi.violations).toEqual([]);

      const resUnshared = verifyRepository({
        dir: repoDir,
        cargoHomeDir: unsharedCargoHome,
        env: {},
      });
      expect(resUnshared.violations).toEqual([]);
    });
  });

  test("セキュリティ境界 (Tauri CSP / Private Updater / CI / Wrangler / Public リンク / 機密混入) を検出する", async () => {
    await withTempDir("ank-verify-sec-bound-", (dir) => {
      const fakeGhToken = `ghp_${"A1b2C3d4E5f6".repeat(3)}`;
      writeFiles(
        dir,
        makeBaseValidApp({
          LICENSE: "Copyright (c) ANKRED. All Rights Reserved.\n",
          "package.json": JSON.stringify({
            name: "priv-tauri",
            version: "1.0.0",
            private: true,
            license: "UNLICENSED",
            dependencies: {
              beercss: "^5.0.0",
              "@tauri-apps/plugin-updater": "^2.0.0",
            },
          }),
          "src-tauri/tauri.conf.json": JSON.stringify({
            version: "1.0.0",
            app: { security: { csp: "default-src * 'unsafe-eval'" } },
            bundle: { createUpdaterArtifacts: true },
            plugins: { updater: { pubkey: "abc" } },
          }),
          ".github/workflows/ci.yml": [
            "jobs:",
            "  verify:",
            "    steps:",
            "      - name: Inline",
            '        run: bun -e "console.log(1)"',
            "      - name: Release",
            "        run: bunx @ankred/toolkit-dev@latest ci-release --draft",
          ].join("\n"),
          "cloudflare/wrangler.jsonc":
            '// worker\n{ "name": "api", "main": "worker.ts" }\n',
          ".env.production": "SECRET=1\n",
          "src/core/leaked.ts": `export const t = "${fakeGhToken}";\n`,
        }),
      );

      const res = verifyRepository({
        dir,
        skipRules: ["cargo-hygiene"],
      });
      const sec = res.violations.filter(
        (v) => v.rule === "security-boundaries",
      );
      expect(sec.some((v) => v.message.includes("CSP"))).toBe(true);
      expect(sec.some((v) => v.message.includes("plugins.updater"))).toBe(true);
      expect(
        sec.some((v) => v.message.includes("createUpdaterArtifacts")),
      ).toBe(true);
      expect(
        sec.some((v) => v.message.includes("@tauri-apps/plugin-updater")),
      ).toBe(true);
      expect(sec.some((v) => v.message.includes("bun -e"))).toBe(true);
      expect(
        sec.some((v) => v.message.includes("@ankred/toolkit-dev@latest")),
      ).toBe(true);
      expect(sec.some((v) => v.message.includes("--require-private"))).toBe(
        true,
      );
      expect(sec.some((v) => v.message.includes("workers_dev = false"))).toBe(
        true,
      );

      const secrets = res.violations.filter((v) => v.rule === "secret-hygiene");
      expect(secrets.some((v) => v.file === ".env.production")).toBe(true);
      expect(secrets.some((v) => v.file === "src/core/leaked.ts")).toBe(true);
    });

    await withTempDir("ank-verify-pub-md-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "AGENTS.md":
            "# AGENTS\n- [共通規約](../ankred-handler-one/README/agents.md)\n",
        }),
      );
      const res = verifyRepository({ dir });
      expect(
        res.violations.some(
          (v) => v.rule === "security-boundaries" && v.file === "AGENTS.md",
        ),
      ).toBe(true);
    });
  });

  test("無料枠保護境界 (_routes.json・run_worker_first・upload-artifact retention-days) を検証する", async () => {
    await withTempDir("ank-verify-free-tier-ng-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "functions/api/ping.ts":
            "/** Ping */\nexport function onRequest(): Response { return new Response('ok'); }\n",
          "wrangler.toml":
            'name = "demo"\nmain = "cloudflare/worker.ts"\nworkers_dev = false\n\n[assets]\ndirectory = "./dist"\nrun_worker_first = true\n',
          ".github/workflows/ci.yml": [
            "jobs:",
            "  build:",
            "    steps:",
            "      - name: Upload bundle",
            "        uses: actions/upload-artifact@v4",
            "        with:",
            "          name: out",
            "          path: dist/",
          ].join("\n"),
        }),
      );
      const res = verifyRepository({ dir });
      const sec = res.violations.filter(
        (v) => v.rule === "security-boundaries",
      );
      expect(sec.some((v) => v.file === "public/_routes.json")).toBe(true);
      expect(
        sec.some((v) => v.message.includes("run_worker_first = true")),
      ).toBe(true);
      expect(sec.some((v) => v.message.includes("retention-days"))).toBe(true);

      writeFiles(dir, {
        "public/_routes.json": JSON.stringify({
          version: 1,
          include: ["/*"],
          exclude: [],
        }),
      });
      const resWildcard = verifyRepository({ dir });
      expect(
        resWildcard.violations.some(
          (v) =>
            v.file === "public/_routes.json" && v.message.includes("exclude"),
        ),
      ).toBe(true);
    });

    await withTempDir("ank-verify-free-tier-ok-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "functions/api/ping.ts":
            "/** Ping */\nexport function onRequest(): Response { return new Response('ok'); }\n",
          "public/_routes.json": JSON.stringify({
            version: 1,
            include: ["/*"],
            exclude: ["/assets/*"],
          }),
          "wrangler.toml":
            'name = "demo"\nmain = "cloudflare/worker.ts"\nworkers_dev = false\n\n[assets]\ndirectory = "./dist"\nrun_worker_first = ["/api/*"]\n',
          ".github/workflows/ci.yml": [
            "jobs:",
            "  build:",
            "    steps:",
            "      - name: Upload bundle",
            "        uses: actions/upload-artifact@v4",
            "        with:",
            "          name: out",
            "          path: dist/",
            "          retention-days: 7",
          ].join("\n"),
        }),
      );
      const res = verifyRepository({ dir });
      expect(res.violations).toEqual([]);
    });
  });

  test("UI ライブラリパッケージ向け CSS A11y 衛生検査 (:focus-visible / prefers-reduced-motion) をテーブル駆動で検証する", async () => {
    interface UiLibA11yCase {
      readonly title: string;
      readonly pkg: Record<string, unknown>;
      readonly extraFiles: Record<string, string>;
      readonly expectedMissing: readonly string[];
    }

    const cases: readonly UiLibA11yCase[] = [
      {
        title:
          "package.json#exports で ./styles.css を公開するライブラリで両方欠落している場合は検出する",
        pkg: {
          name: "@ankred/demo-ui",
          version: "1.0.0",
          license: "MPL-2.0",
          exports: {
            ".": "./dist/index.js",
            "./styles.css": "./dist/styles.css",
          },
          peerDependencies: { svelte: "^5.0.0" },
        },
        extraFiles: {
          "src/styles.css": ".btn { color: red; }\n",
          "src/components/Button.svelte":
            '<button type="button">Click</button>\n',
        },
        expectedMissing: [":focus-visible", "prefers-reduced-motion"],
      },
      {
        title:
          "公開 styles.css に :focus-visible、.svelte <style> に prefers-reduced-motion が分散実装されている場合は合格する",
        pkg: {
          name: "@ankred/demo-ui-split",
          version: "1.0.0",
          license: "MPL-2.0",
          exports: {
            "./styles.css": { default: "./dist/styles.css" },
          },
          peerDependencies: { svelte: "^5.0.0" },
        },
        extraFiles: {
          "src/styles.css": ".btn:focus-visible { outline: 2px solid; }\n",
          "src/components/MotionBox.svelte":
            "<div>box</div>\n<style>\n@media (prefers-reduced-motion: reduce) { div { transition: none; } }\n</style>\n",
        },
        expectedMissing: [],
      },
      {
        title:
          "exports に CSS が無くても svelte 依存と src/styles.css を持つ UI パッケージなら prefers-reduced-motion 欠落を検出する",
        pkg: {
          name: "@ankred/demo-svelte-pkg",
          version: "1.0.0",
          license: "MPL-2.0",
          dependencies: { svelte: "^5.0.0" },
        },
        extraFiles: {
          "src/styles.css": ":focus-visible { outline: 2px solid; }\n",
        },
        expectedMissing: ["prefers-reduced-motion"],
      },
      {
        title:
          "CSS を一切持たないヘッドレス Svelte ライブラリは CSS A11y 必須対象外となり誤爆しない",
        pkg: {
          name: "@ankred/demo-headless",
          version: "1.0.0",
          license: "MPL-2.0",
          peerDependencies: { svelte: "^5.0.0" },
        },
        extraFiles: {
          "src/components/HeadlessSlot.svelte":
            '<script lang="ts">\nconst label = "ok";\n</script>\n<span>{label}</span>\n',
        },
        expectedMissing: [],
      },
    ];

    for (const c of cases) {
      await withTempDir("ank-verify-uilib-a11y-", (dir) => {
        writeFiles(dir, {
          "AGENTS.md": "# AGENTS\n",
          "README.md": "# UI Lib\n",
          LICENSE: "Mozilla Public License Version 2.0\n",
          "package.json": JSON.stringify(c.pkg, null, 2),
          ...c.extraFiles,
        });
        const res = verifyRepository({ dir });
        const a11yViolations = res.violations.filter(
          (v) => v.rule === "svelte-a11y-hygiene",
        );
        for (const token of c.expectedMissing) {
          expect(a11yViolations.some((v) => v.message.includes(token))).toBe(
            true,
          );
        }
        if (c.expectedMissing.length === 0) {
          expect(a11yViolations).toEqual([]);
        }
      });
    }
  });

  test("isForbiddenSecretPath が機密ファイル・保護ディレクトリを遮断し、テンプレート拡張子は許可する", () => {
    const cases: ReadonlyArray<{
      readonly relPath: string;
      readonly expected: boolean;
    }> = [
      { relPath: ".env", expected: true },
      { relPath: ".env.local", expected: true },
      { relPath: "apps/web/.env.production", expected: true },
      { relPath: ".dev.vars", expected: true },
      { relPath: ".dev.vars.staging", expected: true },
      { relPath: "certs/server.pem", expected: true },
      { relPath: "keys/private.key", expected: true },
      { relPath: "secrets/config.json", expected: true },
      { relPath: ".wrangler/state/v3.sqlite", expected: true },
      { relPath: "id_ed25519", expected: true },
      { relPath: ".env.example", expected: false },
      { relPath: ".env.sample", expected: false },
      { relPath: ".dev.vars.template", expected: false },
      { relPath: "src/core/environment.ts", expected: false },
      { relPath: "src/core/monkeyPatch.ts", expected: false },
    ];

    for (const c of cases) {
      expect(isForbiddenSecretPath(c.relPath)).toBe(c.expected);
    }
  });
});
