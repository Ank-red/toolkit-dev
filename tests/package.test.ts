import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { verifyPackageJsonFiles } from "../src/packageVerify.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

interface PackageJsonShape {
  bin?: Record<string, string>;
}

describe("package.json: 公開ターゲット・bin エントリ検証", () => {
  test("main / types / bin / exports / files の整合性と正規化済み bin パスを満たす", () => {
    const result = verifyPackageJsonFiles({ rootDir: REPO_ROOT });
    expect(result.checkedTargets.length).toBeGreaterThan(0);

    const pkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ) as PackageJsonShape;

    expect(pkg.bin?.["toolkit-dev"]).toBe("cli.ts");
    expect(pkg.bin?.["ank-dev"]).toBe("cli.ts");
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
