// src/security.ts
var CONTROL_CHARS_PATTERN = /[\u0000-\u001f\u007f]/;
var SCHEME_PREFIX_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
var IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
var NUMERIC_LABEL_PATTERN = /^(?:\d+|0x[0-9a-f]+|0[0-7]+)$/i;
var DISALLOWED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
  ".lan",
  ".home",
  ".corp",
  ".intranet",
];
var DISALLOWED_EXACT_HOSTS = new Set([
  "localhost",
  "local",
  "ip6-localhost",
  "ip6-loopback",
]);
var FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
function isSafePlainRecord(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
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
function sanitizeExternalHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return;
  }
  if (
    CONTROL_CHARS_PATTERN.test(trimmed) ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\")
  ) {
    return;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return;
  }
  if (!parsed.hostname) {
    return;
  }
  return parsed.toString();
}
function parseIpv4Octets(host) {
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
function isDisallowedIpv4Octets(octets) {
  const [a, b, c] = octets;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}
function parseIpv6Groups(rawAddress) {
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
  const parseSegment = (segment) => {
    if (!segment) {
      return [];
    }
    const items = segment.split(":");
    const parsed = [];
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
function isDisallowedIpv6(address) {
  if (address.includes("%")) {
    return true;
  }
  const groups = parseIpv6Groups(address);
  if (!groups) {
    return true;
  }
  if (groups.slice(0, 6).every((g) => g === 0)) {
    return true;
  }
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 65535) {
    return true;
  }
  if (
    groups.slice(0, 4).every((g) => g === 0) &&
    groups[4] === 65535 &&
    groups[5] === 0
  ) {
    return true;
  }
  if (
    groups[0] === 100 &&
    groups[1] === 65435 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0
  ) {
    return true;
  }
  if (groups[0] === 100 && groups[1] === 65435 && groups[2] === 1) {
    return true;
  }
  if (
    groups[0] === 256 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0
  ) {
    return true;
  }
  const first = groups[0] ?? 0;
  const second = groups[1] ?? 0;
  if (first === 8193 && second === 0) return true;
  if (first === 8193 && second === 2 && groups[2] === 0) return true;
  if (first === 8193 && ((second & 65520) === 16 || (second & 65520) === 32)) {
    return true;
  }
  if (first === 8193 && second === 3512) return true;
  if (first === 8194) return true;
  if ((first & 65024) === 64512) return true;
  if ((first & 65472) === 65152) return true;
  if ((first & 65472) === 65216) return true;
  if ((first & 65280) === 65280) return true;
  return false;
}
function isDisallowedRemoteHost(hostname) {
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
  const labels = host.split(".");
  if (labels.length < 2 || labels.every((l) => NUMERIC_LABEL_PATTERN.test(l))) {
    return true;
  }
  return false;
}
function normalizeSecureRemoteOrigin(endpoint, serviceLabel = "リモートURL") {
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
  let parsed;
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
export {
  FORBIDDEN_OBJECT_KEYS,
  isDisallowedIpv4Octets,
  isDisallowedIpv6,
  isDisallowedRemoteHost,
  isSafePlainRecord,
  normalizeSecureRemoteOrigin,
  sanitizeExternalHttpUrl,
};
