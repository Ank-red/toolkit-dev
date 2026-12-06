import { describe, expect, test } from "bun:test";
import { createAppDefines, extractAppMeta } from "../tools/vite.ts";

describe("vite: extractAppMeta / createAppDefines", () => {
  test("package.json から正規化済みメタ情報と Vite define マップを生成する", () => {
    const pkg = {
      name: "money-keeper",
      appTitle: "MoneyKeeper",
      version: "0.1.4",
      description: "Keeper for your Wallet",
      homepage: "https://github.com/Ank-red/money-keeper",
      repository: {
        type: "git",
        url: "git+https://github.com/Ank-red/money-keeper.git",
      },
      author: {
        name: "ANKRED",
        url: "https://ank.red",
      },
      license: "GPL-3.0-only",
    };

    const meta = extractAppMeta(pkg);
    expect(meta.APP_TITLE).toBe("MoneyKeeper");
    expect(meta.APP_REPOSITORY_URL).toBe(
      "https://github.com/Ank-red/money-keeper",
    );
    expect(meta.APP_REPOSITORY_NAME).toBe("money-keeper");

    const defines = createAppDefines({
      packageJson: pkg,
      includeChangelog: false,
      overrides: { APP_TITLE: "MoneyKeeper Custom" },
    });
    expect(defines.__APP_TITLE__).toBe('"MoneyKeeper Custom"');
    expect(defines.__APP_VERSION__).toBe('"0.1.4"');
    expect(defines.__APP_CHANGELOG__).toBeUndefined();
  });
});
