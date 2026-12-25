import { describe, expect, test } from "bun:test";
import {
  decodeCssEscapes,
  inspectCustomCss,
  isValidCssTokenName,
  MAX_CUSTOM_CSS_LENGTH,
  sanitizeCssTokenValue,
  sanitizeCustomCss,
  serializeJsonForHtmlScript,
  stripCssComments,
} from "../src/sanitizeCss.ts";

describe("sanitizeCss: カスタム CSS サニタイザ", () => {
  test("最大長定数が 65,536 であり超過時は切り詰めてレポートする", () => {
    expect(MAX_CUSTOM_CSS_LENGTH).toBe(65_536);
    const huge = "a".repeat(MAX_CUSTOM_CSS_LENGTH + 50);
    const report = inspectCustomCss(huge);
    expect(report.truncated).toBe(true);
    expect(report.css.length).toBe(MAX_CUSTOM_CSS_LENGTH);
    expect(report.blockedReasons.some((r) => r.includes("最大長超過"))).toBe(
      true,
    );
  });

  test("コメント除去・CSS エスケープ復号で偽装された @import / javascript: / expression() を遮断する", () => {
    expect(stripCssComments("body { /* secret */ color: red; }")).toBe(
      "body {  color: red; }",
    );
    expect(decodeCssEscapes("\\69 mport")).toBe("import");

    const malicious = [
      "/* comment */",
      "@\\69 mport url('https://evil.example/x.css');",
      "@charset 'utf-8';",
      "body {",
      "  color: #112233;",
      "  background: url(java/*x*/script:alert(1));",
      "  width: expr\\65 ssion(alert(1));",
      "  -moz-binding: url('https://evil.example/xss.xml#x');",
      "  behavior: url(xss.htc);",
      "  clip-path: url(#safe-clip);",
      "}",
    ].join("\n");

    const report = inspectCustomCss(malicious);
    expect(report.css).not.toContain("@import");
    expect(report.css).not.toContain("@charset");
    expect(report.css).not.toContain("javascript:");
    expect(report.css).not.toContain("expression(");
    expect(report.css).not.toContain("-moz-binding");
    expect(report.css).not.toContain("behavior:");
    expect(report.css).toContain("color: #112233;");
    expect(report.css).toContain("url(#safe-clip)");
    expect(report.blockedReasons.length).toBeGreaterThanOrEqual(4);
  });

  test("allowHttpsUrls オプションで https URL のみを切り替え許可できる", () => {
    const css =
      "body { background-image: url('https://cdn.example.com/bg.png'); }";
    expect(sanitizeCustomCss(css)).toContain("background-image: none;");
    expect(sanitizeCustomCss(css, { allowHttpsUrls: true })).toContain(
      "url('https://cdn.example.com/bg.png')",
    );
    expect(
      sanitizeCustomCss("a { background: url(data:image/svg+xml,xxx); }", {
        allowHttpsUrls: true,
      }),
    ).toContain("background: none;");
  });

  test("未閉じコメント・改行 @import・image-set・SVG data URI・style タグ脱出を遮断しラスタ data URI を許可する", () => {
    const validPngData =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const css = [
      "@im\\\nport\n  url('https://evil.example/a.css');",
      `a { background: url("${validPngData}"); }`,
      "b { background: url('data:image/svg+xml;base64,PHN2Zz4='); }",
      "c { background: image-set('https://evil.example/x.png' 1x, 'https://evil.example/y.png' 2x); }",
      "d { background: -webkit-image-set(url(https://evil.example/z.png) 1x); }",
      "e { background: src('https://evil.example/s.png'); }",
      "f { color: red; }</style><script>alert(1)</script>/* unclosed",
    ].join("\n");

    const report = inspectCustomCss(css);
    expect(report.css).not.toContain("@import");
    expect(report.css).not.toContain("evil.example");
    expect(report.css).not.toContain("svg+xml");
    expect(report.css).not.toContain("image-set(");
    expect(report.css).not.toContain("src(");
    expect(report.css).not.toContain("</style>");
    expect(report.css).not.toContain("<script>");
    expect(report.css).not.toContain("unclosed");
    expect(report.css).toContain(validPngData);

    // allowSafeDataImages: false 時はラスタ data URI も遮断
    const strict = sanitizeCustomCss(
      `a { background: url("${validPngData}"); }`,
      {
        allowSafeDataImages: false,
      },
    );
    expect(strict).toBe("a { background: none; }");

    // 未閉じ url( は Fail-Closed で none に置換
    expect(sanitizeCustomCss("a { background: url('https://evil.example")).toBe(
      "a { background: none",
    );
  });

  test("トークン名/値検証および HTML script 埋込 JSON エスケープが安全に機能する", () => {
    expect(isValidCssTokenName("--brand-color_1")).toBe(true);
    expect(isValidCssTokenName("brand-color")).toBe(false);
    expect(isValidCssTokenName("--x;background:red")).toBe(false);

    expect(sanitizeCssTokenValue("rgba(10, 20, 30, 0.5)")).toBe(
      "rgba(10, 20, 30, 0.5)",
    );
    expect(sanitizeCssTokenValue("red; color: blue")).toBeNull();
    expect(sanitizeCssTokenValue("url(https://evil.example/a.png)")).toBeNull();
    expect(sanitizeCssTokenValue("calc(1px + 2px")).toBeNull();

    const escaped = serializeJsonForHtmlScript({
      html: "</script><img src=x>&\u2028\u2029",
    });
    expect(escaped).not.toContain("<");
    expect(escaped).not.toContain(">");
    expect(escaped).not.toContain("&");
    expect(escaped).toContain("\\u003c/script\\u003e");
    expect(escaped).toContain("\\u0026");
    expect(escaped).toContain("\\u2028");
    expect(escaped).toContain("\\u2029");
  });
});
