import { describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  verifyDistExportsSync,
  verifyPackageJsonFiles,
} from "../src/packageVerify.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

function createTempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

describe("packageVerify: verifyDistExportsSync", () => {
  test("dist/ の内容一致・ランタイム衛生検証を通過する", () => {
    const dir = createTempDir("toolkit-dev-pv-ok-");
    try {
      mkdirSync(path.join(dir, "dist", "sub"), { recursive: true });
      writeFileSync(
        path.join(dir, "dist", "index.js"),
        'export { value } from "./sub/mod.js";\n',
        "utf8",
      );
      writeFileSync(
        path.join(dir, "dist", "sub", "mod.js"),
        "export const value = 1;\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "dist", "App.svelte"),
        "<script>\n  const n = 1;\n</script>\n<p>{n}</p>\n",
        "utf8",
      );

      const res = verifyDistExportsSync({
        rootDir: dir,
        expectedFiles: {
          "index.js": 'export { value } from "./sub/mod.js";\r\n',
          "sub/mod.js": "export const value = 1;\n",
          "App.svelte": "<script>\n  const n = 1;\n</script>\n<p>{n}</p>\n",
        },
        forbidBunGlobal: true,
      });

      expect(res.files).toEqual(["App.svelte", "index.js", "sub/mod.js"]);
      expect(res.runtimeFiles).toEqual([
        "App.svelte",
        "index.js",
        "sub/mod.js",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("dist/ 不在・余剰ファイル・内容不一致を検知する", () => {
    const dir = createTempDir("toolkit-dev-pv-sync-");
    try {
      expect(() =>
        verifyDistExportsSync({ rootDir: dir, expectedFiles: {} }),
      ).toThrow(/公開成果物ディレクトリが存在しません/);

      mkdirSync(path.join(dir, "dist"), { recursive: true });
      writeFileSync(
        path.join(dir, "dist", "index.js"),
        "export const x = 1;\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "dist", "stale.js"),
        "export const old = 0;\n",
        "utf8",
      );

      expect(() =>
        verifyDistExportsSync({
          rootDir: dir,
          expectedFiles: { "index.js": "export const x = 1;\n" },
        }),
      ).toThrow(/余剰: stale\.js/);

      // allowExtraDistFiles: true なら余剰を許容しつつ内容不一致を検知できる
      expect(() =>
        verifyDistExportsSync({
          rootDir: dir,
          expectedFiles: { "index.js": "export const x = 2;\n" },
          allowExtraDistFiles: true,
        }),
      ).toThrow(/一致しません: index\.js/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(".ts import・import type・インライン type・<script lang='ts'>・Bun. グローバル残留を検知する", () => {
    const cases: {
      name: string;
      fileName: string;
      content: string;
      forbidBunGlobal?: boolean;
      pattern: RegExp;
    }[] = [
      {
        name: ".ts import",
        fileName: "index.js",
        content: 'import { x } from "./helper.ts";\nexport { x };\n',
        pattern: /\.ts モジュール参照/,
      },
      {
        name: "import type 文",
        fileName: "index.js",
        content: 'import type { Foo } from "./types.js";\n',
        pattern: /型専用 import\/export/,
      },
      {
        name: "インライン type 指定子",
        fileName: "index.js",
        content: 'import { value, type Foo } from "./types.js";\n',
        pattern: /型専用 import\/export/,
      },
      {
        name: "Svelte lang='ts'",
        fileName: "Comp.svelte",
        content: '<script lang="ts">\n  let x = 1;\n</script>\n',
        pattern: /<script lang="ts">/,
      },
      {
        name: "Bun. グローバル参照",
        fileName: "vite.js",
        content: "export const ver = Bun.version;\n",
        forbidBunGlobal: true,
        pattern: /Bun\. グローバル参照/,
      },
    ];

    for (const c of cases) {
      const dir = createTempDir("toolkit-dev-pv-hygiene-");
      try {
        mkdirSync(path.join(dir, "dist"), { recursive: true });
        writeFileSync(path.join(dir, "dist", c.fileName), c.content, "utf8");
        expect(() =>
          verifyDistExportsSync({
            rootDir: dir,
            expectedFiles: { [c.fileName]: c.content },
            forbidBunGlobal: c.forbidBunGlobal,
          }),
        ).toThrow(c.pattern);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe("packageVerify: verifyPackageJsonFiles", () => {
  test("toolkit-dev 自身の package.json がリンク切れ・収録漏れなく通過する", () => {
    const res = verifyPackageJsonFiles({ rootDir: REPO_ROOT });
    expect(res.checkedTargets).toContain("dist/env.d.ts");
    expect(res.checkedTargets).toContain("src/packageVerify.ts");
    expect(res.checkedTargets).toContain("cli.ts");
    expect(res.checkedFilesEntries).toContain("dist");
  });

  test("exports リンク切れ・bin 先頭 ./・files エントリ不在・files 未収録を検知する", () => {
    const dir = createTempDir("toolkit-dev-pv-pkg-");
    try {
      mkdirSync(path.join(dir, "dist"), { recursive: true });
      mkdirSync(path.join(dir, "extra"), { recursive: true });
      writeFileSync(path.join(dir, "dist", "index.js"), "export {};\n", "utf8");
      writeFileSync(
        path.join(dir, "extra", "secret.js"),
        "export {};\n",
        "utf8",
      );

      // 1) exports リンク切れ
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          name: "demo",
          files: ["dist"],
          exports: { ".": "./dist/missing.js" },
        }),
        "utf8",
      );
      expect(() => verifyPackageJsonFiles({ rootDir: dir })).toThrow(
        /参照先ファイルが存在しません/,
      );

      // 2) bin 先頭 ./
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          name: "demo",
          files: ["dist"],
          bin: { demo: "./dist/index.js" },
        }),
        "utf8",
      );
      expect(() => verifyPackageJsonFiles({ rootDir: dir })).toThrow(
        /先頭 "\.\/" なし/,
      );

      // 3) files エントリ不在
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          name: "demo",
          files: ["dist", "NO_SUCH_FILE"],
          main: "./dist/index.js",
        }),
        "utf8",
      );
      expect(() => verifyPackageJsonFiles({ rootDir: dir })).toThrow(
        /package\.json#files のエントリが存在しません/,
      );

      // 4) exports 先が files 未収録
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          name: "demo",
          files: ["dist"],
          exports: {
            ".": "./dist/index.js",
            "./extra": "./extra/secret.js",
          },
        }),
        "utf8",
      );
      expect(() => verifyPackageJsonFiles({ rootDir: dir })).toThrow(
        /package\.json#files の公開対象に含まれていません/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("@ankred/toolkit-dev/env: アンビエント型定義の実コンパイラ統合検証", () => {
  test("/// <reference types='@ankred/toolkit-dev/env' /> で既定型・readonly 代入・AnkredAppEnvOverrides 上書きが bun check を通過する", () => {
    const dir = createTempDir("toolkit-dev-env-check-");
    try {
      const pkgDir = path.join(dir, "node_modules", "@ankred", "toolkit-dev");
      mkdirSync(path.join(pkgDir, "dist"), { recursive: true });
      copyFileSync(
        path.join(REPO_ROOT, "package.json"),
        path.join(pkgDir, "package.json"),
      );
      copyFileSync(
        path.join(REPO_ROOT, "dist", "env.d.ts"),
        path.join(pkgDir, "dist", "env.d.ts"),
      );

      // ケース 1: 既定型（AppChangelogRelease[] / readonly AppChangelogRelease[] 両対応）
      const defaultAppDir = path.join(dir, "app-default");
      mkdirSync(path.join(defaultAppDir, "src"), { recursive: true });
      writeFileSync(
        path.join(defaultAppDir, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ESNext",
            module: "ESNext",
            moduleResolution: "bundler",
            strict: true,
            noEmit: true,
          },
          include: ["src/**/*.ts", "src/**/*.d.ts"],
        }),
        "utf8",
      );
      writeFileSync(
        path.join(defaultAppDir, "src", "app.d.ts"),
        '/// <reference types="@ankred/toolkit-dev/env" />\n',
        "utf8",
      );
      writeFileSync(
        path.join(defaultAppDir, "src", "main.ts"),
        [
          "export const title: string = __APP_TITLE__;",
          "export const version: string = __APP_VERSION__;",
          "export const homepage: string = __APP_HOMEPAGE__;",
          "export const description: string = __APP_DESCRIPTION__;",
          "export const authorName: string = __APP_AUTHOR_NAME__;",
          "export const authorUrl: string = __APP_AUTHOR_URL__;",
          "export const repoUrl: string = __APP_REPOSITORY_URL__;",
          "export const repoName: string = __APP_REPOSITORY_NAME__;",
          "export const license: string = __APP_LICENSE__;",
          "export const mutableLog: AppChangelogRelease[] = __APP_CHANGELOG__;",
          "export const readonlyLog: readonly AppChangelogRelease[] = __APP_CHANGELOG__;",
          "export const readmeHtml: string = __APP_README_HTML__;",
          "export const readmeToc: readonly AppReadmeTocItem[] = __APP_README_TOC__;",
          "",
        ].join("\n"),
        "utf8",
      );

      const defaultProc = Bun.spawnSync(["bun", "check", "--no-script"], {
        cwd: defaultAppDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      if (defaultProc.exitCode !== 0) {
        const stderr = new TextDecoder().decode(defaultProc.stderr);
        const stdout = new TextDecoder().decode(defaultProc.stdout);
        throw new Error(`default env check failed:\n${stdout}\n${stderr}`);
      }
      expect(defaultProc.exitCode).toBe(0);

      // ケース 2: changelogFormat: "flat" 向け AnkredAppEnvOverrides 上書き
      const flatAppDir = path.join(dir, "app-flat");
      mkdirSync(path.join(flatAppDir, "src"), { recursive: true });
      writeFileSync(
        path.join(flatAppDir, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ESNext",
            module: "ESNext",
            moduleResolution: "bundler",
            strict: true,
            noEmit: true,
          },
          include: ["src/**/*.ts", "src/**/*.d.ts"],
        }),
        "utf8",
      );
      writeFileSync(
        path.join(flatAppDir, "src", "app.d.ts"),
        [
          '/// <reference types="@ankred/toolkit-dev/env" />',
          "interface AnkredAppEnvOverrides {",
          "  changelog: AppFlatCommitEntry[];",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        path.join(flatAppDir, "src", "main.ts"),
        [
          "export const flatLog: AppFlatCommitEntry[] = __APP_CHANGELOG__;",
          "export const firstSubject: string | undefined = flatLog[0]?.subject;",
          "",
        ].join("\n"),
        "utf8",
      );

      const flatProc = Bun.spawnSync(["bun", "check", "--no-script"], {
        cwd: flatAppDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      if (flatProc.exitCode !== 0) {
        const stderr = new TextDecoder().decode(flatProc.stderr);
        const stdout = new TextDecoder().decode(flatProc.stdout);
        throw new Error(`flat env check failed:\n${stdout}\n${stderr}`);
      }
      expect(flatProc.exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
