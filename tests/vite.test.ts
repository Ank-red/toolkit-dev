import { describe, expect, test } from "bun:test";
import {
  ANKRED_LIGHTNINGCSS_TARGETS,
  ankredCssPlugin,
  appHtmlPlaceholdersPlugin,
  beerCssFontSanitizerPlugin,
  createAppDefines,
  createStandardCssConfig,
  encodeLightningCssVersion,
  escapeHtmlText,
  extractAppMeta,
  sanitizeBeerCssFonts,
} from "../src/vite.ts";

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
    expect(defines["__APP_TITLE__"]).toBe('"MoneyKeeper Custom"');
    expect(defines["__APP_VERSION__"]).toBe('"0.1.4"');
    expect(defines["__APP_REPOSITORY_NAME__"]).toBe('"money-keeper"');
    expect(defines["__APP_CHANGELOG__"]).toBeUndefined();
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
    expect(defines["__APP_REPOSITORY_NAME__"]).toBe('"sample-app"');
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

  test("appHtmlPlaceholdersPlugin が {APP_*} と追加キーを HTML エスケープして置換する", () => {
    expect(escapeHtmlText(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );

    const plugin = appHtmlPlaceholdersPlugin({
      packageJson: {
        name: "demo",
        appTitle: 'Demo <App> & "Co"',
        version: "2.1.0",
        description: "Test 'desc'",
        homepage: "https://example.test/app",
        author: { name: "ANKRED", url: "https://ank.red" },
        repository: "https://github.com/Ank-red/demo",
        license: "GPL-3.0-only",
      },
      replacements: {
        EXTRA_BADGE: "<beta>",
      },
    });

    const html = plugin.transformIndexHtml?.(
      '<title>{APP_TITLE} v{APP_VERSION}</title><meta content="{APP_DESCRIPTION}" /><span data-author="{APP_AUTHOR}" data-extra="{EXTRA_BADGE}">{UNKNOWN_KEY}</span>',
    );
    expect(html).toBe(
      '<title>Demo &lt;App&gt; &amp; &quot;Co&quot; v2.1.0</title><meta content="Test &#39;desc&#39;" /><span data-author="ANKRED" data-extra="&lt;beta&gt;">{UNKNOWN_KEY}</span>',
    );
  });

  test("createStandardCssConfig と ankredCssPlugin が Lightning CSS ターゲットと既定設定を構築する", () => {
    expect(encodeLightningCssVersion(15, 4, 0)).toBe((15 << 16) | (4 << 8));
    expect(ANKRED_LIGHTNINGCSS_TARGETS.safari).toBe((15 << 16) | (4 << 8));
    expect(ANKRED_LIGHTNINGCSS_TARGETS.chrome).toBe(105 << 16);

    const cssCfg = createStandardCssConfig({
      targets: { chrome: encodeLightningCssVersion(120, 0) },
      errorRecovery: true,
    });
    expect(cssCfg.transformer).toBe("lightningcss");
    expect(cssCfg.lightningcss.targets.chrome).toBe(120 << 16);
    expect(cssCfg.lightningcss.targets.safari).toBe((15 << 16) | (4 << 8));
    expect(cssCfg.lightningcss.errorRecovery).toBe(true);

    const plugin = ankredCssPlugin();
    expect(plugin.name).toBe("ankred-lightningcss");
    const injected = plugin.config?.({});
    expect(injected).toEqual({
      css: createStandardCssConfig(),
      build: { cssMinify: "lightningcss" },
    });

    // 利用者側で明示指定がある場合は上書きしない
    const preserved = plugin.config?.({
      css: { transformer: "postcss" },
      build: { cssMinify: "esbuild" },
    });
    expect(preserved).toEqual({
      css: { lightningcss: createStandardCssConfig().lightningcss },
      build: {},
    });

    // ankredCssPlugin / beerCssFontSanitizerPlugin が BeerCSS の未使用フォントと jsDelivr URL を除去する
    const sampleBeerCss = [
      "@font-face{font-family:'Material Symbols Rounded';src:url(https://cdn.jsdelivr.net/npm/beercss/rounded.woff2) format('woff2')}",
      "@font-face{font-family:'Material Symbols Outlined';src:url(material-symbols-outlined.woff2) format('woff2'), url(https://cdn.jsdelivr.net/npm/beercss/outlined.woff2) format('woff2')}",
    ].join("\n");
    const sanitizedCss = sanitizeBeerCssFonts(sampleBeerCss);
    expect(sanitizedCss).not.toContain("Material Symbols Rounded");
    expect(sanitizedCss).not.toContain("cdn.jsdelivr.net");
    expect(sanitizedCss).toContain("material-symbols-outlined.woff2");

    const transformed = plugin.transform?.(
      sampleBeerCss,
      "/project/node_modules/beercss/dist/cdn/beer.min.css",
    );
    expect(transformed?.code).toBe(sanitizedCss);
    expect(
      beerCssFontSanitizerPlugin().transform?.(
        sampleBeerCss,
        "/project/src/app.css",
      ),
    ).toBeNull();
  });
});
