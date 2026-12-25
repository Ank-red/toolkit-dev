/**
 * 共通セキュリティ検証ヘルパー (`@ankred/toolkit-dev/security`)
 *
 * URL スキーム・SSRF（プライベート／ループバック／予約 IP）防御および
 * プロトタイプ汚染防御を提供する。外部ランタイム依存および `Bun.` グローバル非依存。
 */

const CONTROL_CHARS_PATTERN = /[\u0000-\u001f\u007f]/;
const SCHEME_PREFIX_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const NUMERIC_LABEL_PATTERN = /^(?:\d+|0x[0-9a-f]+|0[0-7]+)$/i;

const DISALLOWED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
  ".lan",
  ".home",
  ".corp",
  ".intranet",
] as const;

const DISALLOWED_EXACT_HOSTS = new Set([
  "localhost",
  "local",
  "ip6-localhost",
  "ip6-loopback",
]);

/** プロトタイプ汚染を引き起こす危険なオブジェクトキー集合 */
export const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * 値がプロトタイプ汚染キーを含まない安全なプレーンレコードかどうかを判定する
 */
export function isSafePlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return false;
    }
  }
  return true;
}

/**
 * 外部由来 URL が安全な `http:` / `https:` URL か検証し、正規化済み URL 文字列を返す
 *
 * `javascript:` / `vbscript:` / `data:` / プロトコル相対 (`//`) / 認証情報付き /
 * バックスラッシュ / 制御文字を含む URL は `undefined` で拒否する。
 */
export function sanitizeExternalHttpUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== "string") {
    return undefined;
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return undefined;
  }

  if (
    CONTROL_CHARS_PATTERN.test(trimmed) ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\")
  ) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return undefined;
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return undefined;
  }

  if (!parsed.hostname) {
    return undefined;
  }

  return parsed.toString();
}

function parseIpv4Octets(
  host: string,
): [number, number, number, number] | null {
  const match = IPV4_PATTERN.exec(host);
  if (!match) {
    return null;
  }
  const [a, b, c, d] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
  ];
  if (
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    !Number.isInteger(c) ||
    !Number.isInteger(d) ||
    a < 0 ||
    a > 255 ||
    b < 0 ||
    b > 255 ||
    c < 0 ||
    c > 255 ||
    d < 0 ||
    d > 255
  ) {
    return null;
  }
  return [a, b, c, d];
}

function isDisallowed192OrTestIpv4(a: number, b: number, c: number): boolean {
  if (a === 192) {
    if (b === 168) return true; // 192.168.0.0/16 (RFC 1918)
    if (b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
    return b === 88 && c === 99; // 192.88.99.0/24 (6to4 Relay)
  }
  if (a === 198) {
    return b === 18 || b === 19 || (b === 51 && c === 100); // Benchmarking, TEST-NET-2
  }
  return a === 203 && b === 0 && c === 113; // 203.0.113.0/24 (TEST-NET-3)
}

/**
 * IPv4 アドレスの 4 オクテットがプライベート・ループバック・予約帯域など
 * SSRF リスクのある禁止帯域かどうかを判定する
 */
export function isDisallowedIpv4Octets(
  octets: [number, number, number, number],
): boolean {
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (リンクローカル / メタデータ)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  return isDisallowed192OrTestIpv4(a, b, c);
}

function parseIpv6Groups(rawAddress: string): number[] | null {
  let addr = rawAddress;
  const lastColon = addr.lastIndexOf(":");
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes(".")) {
    const ipv4 = parseIpv4Octets(addr.slice(lastColon + 1));
    if (!ipv4) {
      return null;
    }
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = addr.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) {
      return [];
    }
    const items = segment.split(":");
    const parsed: number[] = [];
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/i.test(item)) {
        return null;
      }
      parsed.push(Number.parseInt(item, 16));
    }
    return parsed;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegment(doubleColonParts[0] ?? "");
    return groups && groups.length === 8 ? groups : null;
  }

  const head = parseSegment(doubleColonParts[0] ?? "");
  const tail = parseSegment(doubleColonParts[1] ?? "");
  if (!head || !tail || head.length + tail.length > 7) {
    return null;
  }

  const zeros = Array.from({ length: 8 - head.length - tail.length }, () => 0);
  return [...head, ...zeros, ...tail];
}

function isIpv4TransitionOrDiscardIpv6(groups: readonly number[]): boolean {
  // 未指定 (::/128)・ループバック (::1/128)・IPv4-compatible (::/96)
  if (groups.slice(0, 6).every((g) => g === 0)) return true;
  // IPv4-mapped (::ffff:0:0/96)
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return true;
  }
  // IPv4-translated / SIIT (::ffff:0:0:0/96)
  if (
    groups.slice(0, 4).every((g) => g === 0) &&
    groups[4] === 0xffff &&
    groups[5] === 0
  ) {
    return true;
  }
  // NAT64 Well-Known (64:ff9b::/96) & Local-Use (64:ff9b:1::/48)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    if (groups[2] === 0x0001) return true;
    if (groups.slice(2, 6).every((g) => g === 0)) return true;
  }
  // Discard-Only (100::/64)
  return groups[0] === 0x0100 && groups.slice(1, 4).every((g) => g === 0);
}

function isDisallowed2001OrLocalIpv6(groups: readonly number[]): boolean {
  const first = groups[0] ?? 0;
  const second = groups[1] ?? 0;

  if (first === 0x2001) {
    if (second === 0x0000 || second === 0x0db8) return true; // Teredo, Documentation
    if (second === 0x0002 && groups[2] === 0) return true; // Benchmarking
    const masked = second & 0xfff0;
    if (masked === 0x0010 || masked === 0x0020) return true; // ORCHID / IETF
  }
  if (first === 0x2002) return true; // 6to4 (2002::/16)

  if ((first & 0xfe00) === 0xfc00) return true; // ユニークローカル (fc00::/7)
  if ((first & 0xffc0) === 0xfe80) return true; // リンクローカル (fe80::/10)
  if ((first & 0xffc0) === 0xfec0) return true; // 旧サイトローカル (fec0::/10)
  return (first & 0xff00) === 0xff00; // マルチキャスト (ff00::/8)
}

/**
 * IPv6 アドレスがループバック・ULA・リンクローカル・IPv4 射影/変換/トンネリング帯域など
 * SSRF リスクのある禁止帯域かどうかを判定する
 */
export function isDisallowedIpv6(address: string): boolean {
  if (address.includes("%")) {
    return true;
  }

  const groups = parseIpv6Groups(address);
  if (!groups) {
    return true;
  }

  return (
    isIpv4TransitionOrDiscardIpv6(groups) || isDisallowed2001OrLocalIpv6(groups)
  );
}

/**
 * 外部通信先のホスト名がローカル・プライベートネットワーク・予約 IP 等の
 * 禁止宛先かどうかを判定する
 */
export function isDisallowedRemoteHost(hostname: string): boolean {
  const trimmed = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!trimmed) {
    return true;
  }

  const host =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;

  if (host.includes("%")) {
    return true;
  }

  if (
    DISALLOWED_EXACT_HOSTS.has(host) ||
    DISALLOWED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return true;
  }

  if (host.includes(":")) {
    return isDisallowedIpv6(host);
  }

  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    return isDisallowedIpv4Octets(ipv4);
  }

  // 単一ラベルおよび数値バイパス表記（10進整数/16進/8進等）を拒否
  const labels = host.split(".");
  if (labels.length < 2 || labels.every((l) => NUMERIC_LABEL_PATTERN.test(l))) {
    return true;
  }

  return false;
}

/**
 * リモートサービス URL を検証し、`https://host` 形式のオリジン文字列へ正規化する
 *
 * `https:` のみ許可（スキーム省略時は `https://` を補完）し、
 * 認証情報付き URL およびローカル・プライベート宛て（SSRF リスク）を拒否する。
 */
export function normalizeSecureRemoteOrigin(
  endpoint: string,
  serviceLabel = "リモートURL",
): string {
  const trimmed = endpoint.trim();
  if (!trimmed) {
    throw new Error(`${serviceLabel}を入力してください。`);
  }

  if (
    CONTROL_CHARS_PATTERN.test(trimmed) ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\")
  ) {
    throw new Error(`${serviceLabel}の形式が正しくありません: ${endpoint}`);
  }

  const withProtocol = SCHEME_PREFIX_PATTERN.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    throw new Error(`${serviceLabel}の形式が正しくありません: ${endpoint}`);
  }

  if (parsed.protocol !== "https:") {
    throw new Error(`${serviceLabel}は https:// で指定してください。`);
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(
      `認証情報（ユーザー名・パスワード）を含む${serviceLabel}は指定できません。`,
    );
  }

  if (isDisallowedRemoteHost(parsed.hostname)) {
    throw new Error(
      `ローカルまたはプライベートネットワーク宛ての${serviceLabel}はセキュリティ上指定できません。`,
    );
  }

  return parsed.origin;
}
