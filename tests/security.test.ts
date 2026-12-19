import { describe, expect, test } from "bun:test";
import {
  FORBIDDEN_OBJECT_KEYS,
  isDisallowedIpv4Octets,
  isDisallowedIpv6,
  isDisallowedRemoteHost,
  isSafePlainRecord,
  normalizeSecureRemoteOrigin,
  sanitizeExternalHttpUrl,
} from "../src/security.ts";

describe("security: URL / SSRF / プロトタイプ汚染防御", () => {
  test("sanitizeExternalHttpUrl が安全な http/https のみ許可し危険 URL を遮断する", () => {
    expect(sanitizeExternalHttpUrl("https://ank.red/docs")).toBe(
      "https://ank.red/docs",
    );
    expect(sanitizeExternalHttpUrl("http://example.com")).toBe(
      "http://example.com/",
    );

    const blocked: unknown[] = [
      null,
      undefined,
      123,
      "",
      "   ",
      "javascript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "//evil.example/a",
      "https://user:pass@example.com/",
      "https://example.com/a\\b",
      "https://example.com/\u0000x",
    ];
    for (const raw of blocked) {
      expect(sanitizeExternalHttpUrl(raw)).toBeUndefined();
    }
  });

  test("IPv4 / IPv6 / ホスト名の SSRF 禁止帯域を正確に判定する", () => {
    expect(isDisallowedIpv4Octets([127, 0, 0, 1])).toBe(true);
    expect(isDisallowedIpv4Octets([10, 0, 0, 1])).toBe(true);
    expect(isDisallowedIpv4Octets([172, 16, 0, 1])).toBe(true);
    expect(isDisallowedIpv4Octets([192, 168, 1, 1])).toBe(true);
    expect(isDisallowedIpv4Octets([169, 254, 169, 254])).toBe(true);
    expect(isDisallowedIpv4Octets([100, 64, 0, 1])).toBe(true);
    expect(isDisallowedIpv4Octets([1, 1, 1, 1])).toBe(false);
    expect(isDisallowedIpv4Octets([8, 8, 8, 8])).toBe(false);

    expect(isDisallowedIpv6("::1")).toBe(true);
    expect(isDisallowedIpv6("::ffff:127.0.0.1")).toBe(true);
    expect(isDisallowedIpv6("fe80::1")).toBe(true);
    expect(isDisallowedIpv6("fc00::1")).toBe(true);
    expect(isDisallowedIpv6("64:ff9b::192.0.2.1")).toBe(true);
    expect(isDisallowedIpv6("2606:4700:4700::1111")).toBe(false);

    expect(isDisallowedRemoteHost("localhost")).toBe(true);
    expect(isDisallowedRemoteHost("api.internal")).toBe(true);
    expect(isDisallowedRemoteHost("metadata")).toBe(true);
    expect(isDisallowedRemoteHost("0x7f000001")).toBe(true);
    expect(isDisallowedRemoteHost("[::1]")).toBe(true);
    expect(isDisallowedRemoteHost("example.com")).toBe(false);
  });

  test("normalizeSecureRemoteOrigin が https オリジンへ正規化し危険宛先を拒否する", () => {
    expect(normalizeSecureRemoteOrigin("misskey.io/api")).toBe(
      "https://misskey.io",
    );
    expect(() => normalizeSecureRemoteOrigin("http://example.com")).toThrow(
      /https:\/\//,
    );
    expect(() => normalizeSecureRemoteOrigin("https://127.0.0.1:8080")).toThrow(
      /セキュリティ/,
    );
    expect(() =>
      normalizeSecureRemoteOrigin("https://user:pw@example.com"),
    ).toThrow(/認証情報/);
  });

  test("FORBIDDEN_OBJECT_KEYS と isSafePlainRecord がプロトタイプ汚染キーを遮断する", () => {
    expect(FORBIDDEN_OBJECT_KEYS.has("__proto__")).toBe(true);
    expect(FORBIDDEN_OBJECT_KEYS.has("constructor")).toBe(true);
    expect(FORBIDDEN_OBJECT_KEYS.has("prototype")).toBe(true);

    expect(isSafePlainRecord({ ok: 1, name: "ank" })).toBe(true);
    expect(isSafePlainRecord(Object.create(null))).toBe(true);
    expect(isSafePlainRecord(null)).toBe(false);
    expect(isSafePlainRecord([])).toBe(false);
    expect(isSafePlainRecord(new Date())).toBe(false);

    const poisoned = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    expect(isSafePlainRecord(poisoned)).toBe(false);
    expect(isSafePlainRecord({ constructor: "evil" })).toBe(false);
  });
});
