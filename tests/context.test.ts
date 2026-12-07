import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildMarkdownFence,
  DEFAULT_EXT_LANG_MAP,
  DEFAULT_EXTRA_IGNORE,
  filterTargetFiles,
  generateContextMarkdown,
} from "../tools/context.ts";

describe("context: filterTargetFiles", () => {
  test("対象拡張子のみ抽出し、除外パターン・context*.md・ロックファイルをスキップする", () => {
    const files = [
      "src/index.ts",
      "src/App.svelte",
      "src-tauri/src/main.rs",
      "src-tauri/icons/icon.png",
      "src-tauri/binaries/ffmpeg.exe",
      "public/map/index.html",
      "work/shots_grid.json",
      "nested/shots_grid.json",
      "bun.lock",
      "Cargo.lock",
      "packages/web/package-lock.json",
      "packages/app/bun.lock",
      "src-tauri/Cargo.lock",
      "context_sample.md",
      ".env",
      ".env.local",
      "certs/private.key",
      "config/client_secret.json",
      "README.md",
    ];

    const filtered = filterTargetFiles(files, {
      extLangMap: DEFAULT_EXT_LANG_MAP,
      extraIgnore: [...DEFAULT_EXTRA_IGNORE, "public/map/", "work/"],
      ignoreBasenames: new Set(["shots_grid.json"]),
    });

    expect(filtered).toEqual([
      "README.md",
      "src-tauri/src/main.rs",
      "src/App.svelte",
      "src/index.ts",
    ]);
  });
});

describe("context: buildMarkdownFence", () => {
  test("本文内の最長連続バッククォート数 + 1（最低 3）を返す", () => {
    expect(buildMarkdownFence("plain text")).toBe("```");
    expect(buildMarkdownFence("inline `code` and ``two``")).toBe("```");
    expect(buildMarkdownFence("```ts\nconst x = 1;\n```")).toBe("````");
    expect(buildMarkdownFence("````md\n```ts\n```\n````")).toBe("`````");
  });
});

describe("context: generateContextMarkdown", () => {
  test("先頭 ./ 付き outputFile を正規化して自己除外し、4連バッククォート含むファイルも破綻しない", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-context-"));
    try {
      const runGit = (args: string[]) => {
        const proc = Bun.spawnSync(["git", ...args], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
        });
        if (proc.exitCode !== 0) {
          throw new Error(new TextDecoder().decode(proc.stderr));
        }
      };
      runGit(["init", "-b", "main"]);
      writeFileSync(
        path.join(dir, "README.md"),
        "````md\n```ts\nconst a = 1;\n```\n````\n",
        "utf8",
      );
      writeFileSync(path.join(dir, "out.md"), "old output\n", "utf8");

      const res = await generateContextMarkdown({
        cwd: dir,
        outputFile: "./out.md",
      });
      expect(res.fileCount).toBe(1);
      const md = readFileSync(res.outputPath, "utf8");
      expect(md).toContain("`````markdown");
      expect(md).not.toContain("## out.md");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
