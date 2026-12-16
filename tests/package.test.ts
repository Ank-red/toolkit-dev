import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

interface PackageJsonShape {
  bin?: Record<string, string>;
}

describe("package.json: bin エントリ検証", () => {
  test("bin に toolkit-dev が登録されており cli.ts を指している（先頭 ./ なし）", () => {
    const pkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ) as PackageJsonShape;

    expect(pkg.bin).toBeDefined();
    expect(pkg.bin?.["toolkit-dev"]).toBe("cli.ts");
    expect(pkg.bin?.["ank-dev"]).toBe("cli.ts");
    for (const [, relPath] of Object.entries(pkg.bin ?? {})) {
      expect(relPath.startsWith("./")).toBe(false);
    }
  });

  test("bin に登録されたすべてのエントリファイルが実在する", () => {
    const pkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ) as PackageJsonShape;

    const entries = Object.entries(pkg.bin ?? {});
    expect(entries.length).toBeGreaterThan(0);

    for (const [, relPath] of entries) {
      const absPath = path.resolve(REPO_ROOT, relPath);
      expect(existsSync(absPath)).toBe(true);
    }
  });

  test("toolkit-dev の実体である cli.ts が --help で正常終了する", () => {
    const pkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ) as PackageJsonShape;
    const entry = pkg.bin?.["toolkit-dev"];
    expect(entry).toBeDefined();

    const proc = Bun.spawnSync(
      ["bun", "run", path.resolve(REPO_ROOT, entry ?? ""), "--help"],
      {
        cwd: REPO_ROOT,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(proc.exitCode).toBe(0);
    const stdout = new TextDecoder().decode(proc.stdout);
    expect(stdout).toContain("ANKRED Toolkit Dev");
  });
});
