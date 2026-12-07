import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  hasHelpFlag,
  parseCliArgs,
  parseNonNegativeIntegerOption,
  parseNonNegativeNumberOption,
} from "../tools/cliArgs.ts";
import {
  assertSafeGitRef,
  assertValidPreTag,
  resolveSafeRepoPath,
} from "../tools/semver.ts";

describe("cliArgs: parseCliArgs", () => {
  const spec = {
    booleanFlags: ["--dry-run", "--no-push", "--help", "-h"],
    valueFlags: ["--pre-tag", "--cwd"],
    multiValueFlags: ["--ignore"],
  };

  test("オプションが位置引数より前に来ても正しくパースする", () => {
    const parsed = parseCliArgs(
      ["--dry-run", "--pre-tag", "beta", "pre", "--cwd=/tmp/repo"],
      spec,
    );
    expect(parsed.positionals).toEqual(["pre"]);
    expect(parsed.flags.has("--dry-run")).toBe(true);
    expect(parsed.flags.has("--no-push")).toBe(false);
    expect(parsed.values.get("--pre-tag")).toBe("beta");
    expect(parsed.values.get("--cwd")).toBe("/tmp/repo");
  });

  test("複数値フラグをスペース区切り・イコール区切り混在で収集する", () => {
    const parsed = parseCliArgs(["--ignore", "dist/", "--ignore=tmp/"], spec);
    expect(parsed.multiValues.get("--ignore")).toEqual(["dist/", "tmp/"]);
  });

  test("未知フラグはエラーを投げる", () => {
    expect(() => parseCliArgs(["--dryrun"], spec)).toThrow(/未知のオプション/);
    expect(() => parseCliArgs(["--nopush=1"], spec)).toThrow(
      /未知のオプション/,
    );
  });

  test("値を取るフラグの直後が末尾または別フラグの場合は値欠落エラーを投げる", () => {
    expect(() => parseCliArgs(["--pre-tag"], spec)).toThrow(
      /値が指定されていません/,
    );
    expect(() => parseCliArgs(["--pre-tag", "--dry-run"], spec)).toThrow(
      /値が指定されていません/,
    );
    expect(() => parseCliArgs(["--pre-tag="], spec)).toThrow(/値が空です/);
  });

  test("真偽値フラグに =value を付けた場合はエラーを投げる", () => {
    expect(() => parseCliArgs(["--dry-run=true"], spec)).toThrow(
      /値を受け取りません/,
    );
  });

  test("--help / -h が -- より前にあれば未知フラグ検査より先に短絡返却する", () => {
    const parsedHelp = parseCliArgs(["--unknown-flag", "--help"], spec);
    expect(parsedHelp.flags.has("--help")).toBe(true);

    const parsedShort = parseCliArgs(["--pre-tag", "-h"], spec);
    expect(parsedShort.flags.has("-h")).toBe(true);

    expect(hasHelpFlag(["--unknown", "--help"], spec)).toBe(true);
    expect(hasHelpFlag(["--", "--help"], spec)).toBe(false);

    // `--` の後ろにある `--help` は位置引数として扱い、短絡しない
    const afterDash = parseCliArgs(["--", "--help"], spec);
    expect(afterDash.flags.has("--help")).toBe(false);
    expect(afterDash.positionals).toEqual(["--help"]);
  });

  test("--flag=value 形式で - 始まりの値も values へ格納し後段バリデータへ渡せる", () => {
    const parsed = parseCliArgs(["--pre-tag=--output=/tmp/pwn"], spec);
    expect(parsed.values.get("--pre-tag")).toBe("--output=/tmp/pwn");
  });
});

describe("cliArgs: parseNonNegativeNumberOption / parseNonNegativeIntegerOption", () => {
  test("0 を有効値として返し、負数・非数値はエラーを投げる", () => {
    expect(parseNonNegativeNumberOption(undefined, "--limit")).toBeUndefined();
    expect(parseNonNegativeNumberOption("0", "--limit")).toBe(0);
    expect(parseNonNegativeNumberOption("300", "--limit")).toBe(300);
    expect(() => parseNonNegativeNumberOption("-1", "--limit")).toThrow();
    expect(() => parseNonNegativeNumberOption("abc", "--limit")).toThrow();
  });

  test("parseNonNegativeIntegerOption は非負整数のみ受理し小数・負数を拒否する", () => {
    expect(parseNonNegativeIntegerOption(undefined, "--limit")).toBeUndefined();
    expect(parseNonNegativeIntegerOption("0", "--limit")).toBe(0);
    expect(parseNonNegativeIntegerOption("25", "--limit")).toBe(25);
    expect(() => parseNonNegativeIntegerOption("1.5", "--limit")).toThrow();
    expect(() => parseNonNegativeIntegerOption("1.0", "--limit")).toThrow();
    expect(() => parseNonNegativeIntegerOption("-1", "--limit")).toThrow();
    expect(() => parseNonNegativeIntegerOption("abc", "--limit")).toThrow();
  });
});

describe("semver: assertValidPreTag / assertSafeGitRef / resolveSafeRepoPath", () => {
  test("英字始まりの英数字・ハイフンを受理し不正値を拒否する", () => {
    expect(assertValidPreTag("pre")).toBe("pre");
    expect(assertValidPreTag("rc-1")).toBe("rc-1");
    expect(() => assertValidPreTag("1beta")).toThrow();
    expect(() => assertValidPreTag("pre.1")).toThrow();
    expect(() => assertValidPreTag("")).toThrow();
  });

  test("assertSafeGitRef は通常の参照を受理しオプション注入・危険文字を拒否する", () => {
    expect(assertSafeGitRef("HEAD")).toBe("HEAD");
    expect(assertSafeGitRef("v1.0.0-preview.1")).toBe("v1.0.0-preview.1");
    expect(assertSafeGitRef("feat/hardening-1")).toBe("feat/hardening-1");

    const badRefs = [
      "",
      "-n",
      "--output=/tmp/pwn",
      "v1.0.0 --stat",
      "v1.0.0\nHEAD",
      "v1.0.0..v2.0.0",
      "HEAD~1",
      "HEAD^",
      "HEAD:file",
      "a\\b",
      "v1.0.?",
      "v1.0.*",
      "v1.0.[0]",
      "refs/heads/main.lock",
    ];
    for (const bad of badRefs) {
      expect(() => assertSafeGitRef(bad)).toThrow();
    }
  });

  test("resolveSafeRepoPath は安全な相対パスを解決し、脱出・.git・絶対パス・Symlink を拒否する", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-safepath-"));
    const outsideDir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-outside-"));
    try {
      expect(resolveSafeRepoPath(dir, "README/CHANGELOG.md")).toBe(
        path.resolve(dir, "README/CHANGELOG.md"),
      );
      expect(resolveSafeRepoPath(dir, "./out.md")).toBe(
        path.resolve(dir, "out.md"),
      );

      expect(() => resolveSafeRepoPath(dir, "")).toThrow();
      expect(() => resolveSafeRepoPath(dir, "-out.md")).toThrow();
      expect(() => resolveSafeRepoPath(dir, ".")).toThrow();
      expect(() => resolveSafeRepoPath(dir, "../escape.md")).toThrow();
      expect(() => resolveSafeRepoPath(dir, "sub/../../escape.md")).toThrow();
      expect(() => resolveSafeRepoPath(dir, ".git/config")).toThrow();
      expect(() => resolveSafeRepoPath(dir, ".GIT/hooks/pre-commit")).toThrow();
      expect(() => resolveSafeRepoPath(dir, "/etc/passwd")).toThrow();
      expect(() => resolveSafeRepoPath(dir, "C:\\Windows\\evil.md")).toThrow();

      // 外部ディレクトリへのシンボリックリンク / ジャンクション経由の脱出を拒否
      writeFileSync(path.join(outsideDir, "target.md"), "outside", "utf8");
      const linkDir = path.join(dir, "linked-out");
      symlinkSync(
        outsideDir,
        linkDir,
        process.platform === "win32" ? "junction" : "dir",
      );
      expect(() => resolveSafeRepoPath(dir, "linked-out/evil.md")).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
