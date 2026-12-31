import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadToolkitDevConfig } from "../src/config.ts";

describe("config: loadToolkitDevConfig", () => {
  test("toolkit-dev.config.json や package.json が null・配列・プリミティブでもクラッシュせず安全に処理する", () => {
    const invalidRoots = ["null", "[]", "123", '"hello"', "true"];

    for (const raw of invalidRoots) {
      const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-config-"));
      try {
        writeFileSync(path.join(dir, "package.json"), raw, "utf8");
        writeFileSync(path.join(dir, "toolkit-dev.config.json"), raw, "utf8");
        expect(loadToolkitDevConfig(dir)).toEqual({});
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("個別セクションが null・配列・プリミティブの場合は無視し、有効な設定のみ安全にマージする", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-config-merge-"));
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          name: "sample",
          toolkitDev: {
            release: { defaultPreTag: "alpha" },
            verify: { maxFileLines: 800, skipRules: ["repo-docs"] },
            changelog: "invalid-string",
          },
        }),
        "utf8",
      );
      writeFileSync(
        path.join(dir, "toolkit-dev.config.json"),
        JSON.stringify({
          release: { changelogFile: "README/CHANGELOG.md" },
          verify: null,
          releaseNotes: ["not-an-object"],
          changelog: { limit: 100 },
        }),
        "utf8",
      );

      const loaded = loadToolkitDevConfig(dir);
      expect(loaded.release).toEqual({
        defaultPreTag: "alpha",
        changelogFile: "README/CHANGELOG.md",
      });
      expect(loaded.verify).toEqual({
        maxFileLines: 800,
        skipRules: ["repo-docs"],
      });
      expect(loaded.releaseNotes).toBeUndefined();
      expect(loaded.changelog).toEqual({ limit: 100 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
