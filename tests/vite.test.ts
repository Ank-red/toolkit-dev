import { describe, expect, test } from "bun:test";
import { createAppDefines, extractAppMeta } from "../src/vite.ts";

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
    expect(defines.__APP_REPOSITORY_NAME__).toBe('"money-keeper"');
    expect(defines.__APP_CHANGELOG__).toBeUndefined();
  });

  test("repository.url の末尾スラッシュを除去してリポジトリ名を正しく抽出する", () => {
    const meta = extractAppMeta({
      name: "fallback-name",
      repository: {
        type: "git",
        url: "https://github.com/Ank-red/money-keeper///",
      },
    });
    expect(meta.APP_REPOSITORY_URL).toBe(
      "https://github.com/Ank-red/money-keeper",
    );
    expect(meta.APP_REPOSITORY_NAME).toBe("money-keeper");

    const defines = createAppDefines({
      packageJson: {
        name: "fallback-name",
        repository: "git+https://github.com/Ank-red/sample-app.git/",
      },
    });
    expect(defines.__APP_REPOSITORY_NAME__).toBe('"sample-app"');
  });

  test("license 未指定時は private に応じて安全な既定値（UNLICENSED / 空文字）へフォールバックする", () => {
    expect(
      extractAppMeta({ name: "private-app", private: true }).APP_LICENSE,
    ).toBe("UNLICENSED");
    expect(extractAppMeta({ name: "public-app" }).APP_LICENSE).toBe("");
    expect(
      extractAppMeta({
        name: "explicit-app",
        private: true,
        license: "MPL-2.0 OR GPL-3.0-only",
      }).APP_LICENSE,
    ).toBe("MPL-2.0 OR GPL-3.0-only");
  });
});
