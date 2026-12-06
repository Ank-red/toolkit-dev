import { describe, expect, test } from "bun:test";
import {
  parseCliArgs,
  parseNonNegativeNumberOption,
} from "../tools/cliArgs.ts";
import { assertValidPreTag } from "../tools/semver.ts";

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
});

describe("cliArgs: parseNonNegativeNumberOption", () => {
  test("0 を有効値として返し、負数・非数値はエラーを投げる", () => {
    expect(parseNonNegativeNumberOption(undefined, "--limit")).toBeUndefined();
    expect(parseNonNegativeNumberOption("0", "--limit")).toBe(0);
    expect(parseNonNegativeNumberOption("300", "--limit")).toBe(300);
    expect(() => parseNonNegativeNumberOption("-1", "--limit")).toThrow();
    expect(() => parseNonNegativeNumberOption("abc", "--limit")).toThrow();
  });
});

describe("semver: assertValidPreTag", () => {
  test("英字始まりの英数字・ハイフンを受理し不正値を拒否する", () => {
    expect(assertValidPreTag("pre")).toBe("pre");
    expect(assertValidPreTag("rc-1")).toBe("rc-1");
    expect(() => assertValidPreTag("1beta")).toThrow();
    expect(() => assertValidPreTag("pre.1")).toThrow();
    expect(() => assertValidPreTag("")).toThrow();
  });
});
