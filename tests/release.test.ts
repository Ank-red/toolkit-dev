import { describe, expect, test } from "bun:test";
import {
  computeNextVersion,
  parseSemver,
  readCargoPackageField,
  replaceCargoTomlVersion,
} from "../tools/release.ts";

describe("release: parseSemver & computeNextVersion", () => {
  test("安定版からの major / minor / patch / pre 更新", () => {
    expect(computeNextVersion("1.2.3", "major")).toBe("2.0.0");
    expect(computeNextVersion("1.2.3", "minor")).toBe("1.3.0");
    expect(computeNextVersion("1.2.3", "patch")).toBe("1.2.4");
    expect(computeNextVersion("1.2.3", "pre")).toBe("1.2.4-pre.1");
    expect(computeNextVersion("1.2.3", "pre", "alpha")).toBe("1.2.4-alpha.1");
    expect(computeNextVersion("1.2.3", "release")).toBe("1.2.3");
  });

  test("プレリリース版からの major / minor / patch / pre 更新（Beluga 仕様準拠）", () => {
    expect(computeNextVersion("1.0.2-pre.1", "major")).toBe("2.0.0");
    expect(computeNextVersion("1.0.2-pre.1", "minor")).toBe("1.1.0");
    expect(computeNextVersion("1.0.2-pre.1", "patch")).toBe("1.0.2");
    expect(computeNextVersion("1.0.2-pre.1", "pre")).toBe("1.0.2-pre.2");
    expect(computeNextVersion("1.0.2-alpha.2", "pre", "beta")).toBe(
      "1.0.2-beta.1",
    );
    expect(computeNextVersion("1.0.2-canary.3", "pre")).toBe("1.0.2-canary.4");
  });

  test("不正なバージョン文字列はエラーを投げる", () => {
    expect(() => parseSemver("v1.0.0")).toThrow();
    expect(() => parseSemver("1.0")).toThrow();
  });
});

describe("release: Cargo.toml 操作", () => {
  const sampleCargo = `[package]
name = "sample-crate"
version = "0.1.0"
edition = "2024"

[dependencies]
serde = { version = "1.0", features = ["derive"] }
`;

  test("[package] セクションの name と version を正確に読み取る", () => {
    expect(readCargoPackageField(sampleCargo, "name")).toBe("sample-crate");
    expect(readCargoPackageField(sampleCargo, "version")).toBe("0.1.0");
  });

  test("[package] セクションの version のみを書き換え依存側は変更しない", () => {
    const updated = replaceCargoTomlVersion(sampleCargo, "1.0.0-pre.1");
    expect(updated).toContain('version = "1.0.0-pre.1"');
    expect(updated).toContain('serde = { version = "1.0"');
  });
});
