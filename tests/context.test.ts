import { describe, expect, test } from "bun:test";
import {
  DEFAULT_EXT_LANG_MAP,
  DEFAULT_EXTRA_IGNORE,
  filterTargetFiles,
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
