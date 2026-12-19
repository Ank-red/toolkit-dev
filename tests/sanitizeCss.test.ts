import { describe, expect, test } from "bun:test";
import {
  decodeCssEscapes,
  inspectCustomCss,
  MAX_CUSTOM_CSS_LENGTH,
  sanitizeCustomCss,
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
});
