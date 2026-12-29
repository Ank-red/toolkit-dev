// src/contract.ts
var FALLBACK_ISSUE = {
  code: "C_CONTRACT_UNEXPECTED",
  message: "不明なエラーが発生しました。",
};
function brand(value) {
  return value;
}
function buildErrorCode(options) {
  const layer = options.layer ?? "C";
  const normalizedDomain =
    options.domain
      .trim()
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .toUpperCase() || "GENERAL";
  return `${layer}_${normalizedDomain}_${options.reason}`;
}
function createIssue(issue) {
  return issue.field !== undefined
    ? { code: issue.code, message: issue.message, field: issue.field }
    : { code: issue.code, message: issue.message };
}
function ok(value) {
  return { ok: true, value };
}
function err(issueOrIssues) {
  if (!Array.isArray(issueOrIssues)) {
    const single = createIssue(issueOrIssues);
    return { ok: false, issues: [single] };
  }
  const list = issueOrIssues;
  const first = list[0];
  if (!first) {
    return { ok: false, issues: [FALLBACK_ISSUE] };
  }
  const rest = list.slice(1).map((item) => createIssue(item));
  return { ok: false, issues: [createIssue(first), ...rest] };
}
function mapResult(result, mapper) {
  if (!result.ok) {
    return result;
  }
  return ok(mapper(result.value));
}
function unwrapOr(result, fallback) {
  return result.ok ? result.value : fallback;
}

class IssueCollector {
  #issues = [];
  get hasIssues() {
    return this.#issues.length > 0;
  }
  get items() {
    return [...this.#issues];
  }
  add(issue) {
    this.#issues.push(createIssue(issue));
    return this;
  }
  addAll(issues) {
    for (const item of issues) {
      this.#issues.push(createIssue(item));
    }
    return this;
  }
  absorb(result) {
    if (result.ok) {
      return result.value;
    }
    this.addAll(result.issues);
    return;
  }
  toResult(buildValue) {
    if (this.#issues.length > 0) {
      return err(this.#issues);
    }
    return ok(buildValue());
  }
}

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
function isDisallowed192OrTestIpv4(a, b, c) {
  if (a === 192) {
    if (b === 168) return true;
    if (b === 0 && (c === 0 || c === 2)) return true;
    return b === 88 && c === 99;
  }
  if (a === 198) {
    return b === 18 || b === 19 || (b === 51 && c === 100);
  }
  return a === 203 && b === 0 && c === 113;
}
function isDisallowedIpv4Octets(octets) {
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return isDisallowed192OrTestIpv4(a, b, c);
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
function isIpv4TransitionOrDiscardIpv6(groups) {
  if (groups.slice(0, 6).every((g) => g === 0)) return true;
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
  if (groups[0] === 100 && groups[1] === 65435) {
    if (groups[2] === 1) return true;
    if (groups.slice(2, 6).every((g) => g === 0)) return true;
  }
  return groups[0] === 256 && groups.slice(1, 4).every((g) => g === 0);
}
function isDisallowed2001OrLocalIpv6(groups) {
  const first = groups[0] ?? 0;
  const second = groups[1] ?? 0;
  if (first === 8193) {
    if (second === 0 || second === 3512) return true;
    if (second === 2 && groups[2] === 0) return true;
    const masked = second & 65520;
    if (masked === 16 || masked === 32) return true;
  }
  if (first === 8194) return true;
  if ((first & 65024) === 64512) return true;
  if ((first & 65472) === 65152) return true;
  if ((first & 65472) === 65216) return true;
  return (first & 65280) === 65280;
}
function isDisallowedIpv6(address) {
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

// src/schema.ts
function resolveContext(options) {
  return {
    layer: options?.layer ?? "C",
    domain: options?.domain ?? "SCHEMA",
    path: options?.path && options.path.length > 0 ? options.path : undefined,
  };
}
function joinPath(base, segment) {
  if (typeof segment === "number") {
    return base ? `${base}[${segment}]` : `[${segment}]`;
  }
  return base ? `${base}.${segment}` : segment;
}
function makeSchemaIssue(ctx, details) {
  const field = details.fieldOverride ?? ctx.path;
  return createIssue({
    code: buildErrorCode({
      layer: ctx.layer,
      domain: ctx.domain,
      reason: details.reason,
    }),
    message: details.message,
    ...(field !== undefined ? { field } : {}),
  });
}
function formatTargetLabel(label, ctx) {
  return label ?? ctx.path ?? "値";
}
function createSchema(runner) {
  return {
    parse(input, options) {
      return runner(input, resolveContext(options));
    },
    parseOrThrow(input, options) {
      const result = runner(input, resolveContext(options));
      if (result.ok) {
        return result.value;
      }
      const summary = result.issues
        .map((issue) =>
          issue.field
            ? `[${issue.code}] ${issue.field}: ${issue.message}`
            : `[${issue.code}] ${issue.message}`,
        )
        .join("; ");
      throw new Error(summary);
    },
    is(input) {
      return runner(input, resolveContext()).ok;
    },
  };
}
function unknownSchema() {
  return createSchema((input) => ok(input));
}
function stringSchema(options = {}) {
  return createSchema((input, ctx) => {
    const target = formatTargetLabel(options.label, ctx);
    if (typeof input !== "string") {
      return err(
        makeSchemaIssue(ctx, {
          reason: input === undefined || input === null ? "EMPTY" : "FORMAT",
          message: `${target}は文字列で指定してください。`,
        }),
      );
    }
    const value = options.trim ? input.trim() : input;
    if (options.nonEmpty && value.length === 0) {
      return err(
        makeSchemaIssue(ctx, {
          reason: "EMPTY",
          message: `${target}を入力してください。`,
        }),
      );
    }
    const collector = new IssueCollector();
    if (options.minLength !== undefined && value.length < options.minLength) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.minLength}文字以上で指定してください。`,
        }),
      );
    }
    if (options.maxLength !== undefined && value.length > options.maxLength) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.maxLength}文字以下で指定してください。`,
        }),
      );
    }
    if (options.pattern !== undefined && !options.pattern.test(value)) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "FORMAT",
          message: `${target}の形式が正しくありません。`,
        }),
      );
    }
    return collector.toResult(() => value);
  });
}
function clampNumberValue(input, options) {
  let value = input;
  if (options.min !== undefined && value < options.min) {
    value = options.min;
  }
  if (options.max !== undefined && value > options.max) {
    value = options.max;
  }
  return options.integer ? Math.round(value) : value;
}
function numberSchema(options = {}) {
  if (
    options.min !== undefined &&
    options.max !== undefined &&
    options.min > options.max
  ) {
    throw new Error(
      `numberSchema の範囲指定が不正です: min (${options.min}) は max (${options.max}) 以下にしてください。`,
    );
  }
  return createSchema((input, ctx) => {
    const target = formatTargetLabel(options.label, ctx);
    if (typeof input !== "number" || !Number.isFinite(input)) {
      return err(
        makeSchemaIssue(ctx, {
          reason: input === undefined || input === null ? "EMPTY" : "FORMAT",
          message: `${target}は有効な数値で指定してください。`,
        }),
      );
    }
    if (options.clamp) {
      return ok(clampNumberValue(input, options));
    }
    const collector = new IssueCollector();
    if (options.integer && !Number.isInteger(input)) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "FORMAT",
          message: `${target}は整数で指定してください。`,
        }),
      );
    }
    if (options.min !== undefined && input < options.min) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.min}以上で指定してください。`,
        }),
      );
    }
    if (options.max !== undefined && input > options.max) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.max}以下で指定してください。`,
        }),
      );
    }
    return collector.toResult(() => input);
  });
}
function booleanSchema(options = {}) {
  return createSchema((input, ctx) => {
    if (typeof input !== "boolean") {
      const target = formatTargetLabel(options.label, ctx);
      return err(
        makeSchemaIssue(ctx, {
          reason: input === undefined || input === null ? "EMPTY" : "FORMAT",
          message: `${target}は真偽値（true / false）で指定してください。`,
        }),
      );
    }
    return ok(input);
  });
}
function literalSchema(expected) {
  return createSchema((input, ctx) => {
    if (input !== expected) {
      return err(
        makeSchemaIssue(ctx, {
          reason: "FORMAT",
          message: `${formatTargetLabel(undefined, ctx)}は ${JSON.stringify(expected)} である必要があります。`,
        }),
      );
    }
    return ok(expected);
  });
}
function enumSchema(values, options = {}) {
  const allowed = new Set(values);
  return createSchema((input, ctx) => {
    if (typeof input !== "string" || !allowed.has(input)) {
      const target = formatTargetLabel(options.label, ctx);
      return err(
        makeSchemaIssue(ctx, {
          reason: "FORMAT",
          message: `${target}は次のいずれかで指定してください: ${values.join(", ")}`,
        }),
      );
    }
    return ok(input);
  });
}
function arraySchema(itemSchema, options = {}) {
  return createSchema((input, ctx) => {
    const target = formatTargetLabel(options.label, ctx);
    if (!Array.isArray(input)) {
      return err(
        makeSchemaIssue(ctx, {
          reason: input === undefined || input === null ? "EMPTY" : "FORMAT",
          message: `${target}は配列で指定してください。`,
        }),
      );
    }
    const rawItems =
      options.truncate &&
      options.maxLength !== undefined &&
      input.length > options.maxLength
        ? input.slice(0, options.maxLength)
        : input;
    const collector = new IssueCollector();
    if (
      options.minLength !== undefined &&
      rawItems.length < options.minLength
    ) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.minLength}件以上必要です。`,
        }),
      );
    }
    if (
      !options.truncate &&
      options.maxLength !== undefined &&
      rawItems.length > options.maxLength
    ) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}は${options.maxLength}件以下で指定してください。`,
        }),
      );
    }
    const parsedItems = [];
    for (let idx = 0; idx < rawItems.length; idx += 1) {
      const res = itemSchema.parse(rawItems[idx], {
        layer: ctx.layer,
        domain: ctx.domain,
        path: joinPath(ctx.path, idx),
      });
      const val = collector.absorb(res);
      if (res.ok) {
        parsedItems.push(val);
      }
    }
    return collector.toResult(() => parsedItems);
  });
}
function recordSchema(valueSchema, options = {}) {
  return createSchema((input, ctx) => {
    const target = formatTargetLabel(options.label, ctx);
    if (!isSafePlainRecord(input)) {
      return err(
        makeSchemaIssue(ctx, {
          reason: "FORMAT",
          message: `${target}は安全なオブジェクト形式で指定してください。`,
        }),
      );
    }
    const entries = Object.entries(input);
    const collector = new IssueCollector();
    if (
      options.maxEntries !== undefined &&
      entries.length > options.maxEntries
    ) {
      collector.add(
        makeSchemaIssue(ctx, {
          reason: "RANGE",
          message: `${target}の項目数は${options.maxEntries}件以下で指定してください。`,
        }),
      );
    }
    const out = {};
    for (const [key, rawVal] of entries) {
      const res = valueSchema.parse(rawVal, {
        layer: ctx.layer,
        domain: ctx.domain,
        path: joinPath(ctx.path, key),
      });
      const val = collector.absorb(res);
      if (res.ok) {
        out[key] = val;
      }
    }
    return collector.toResult(() => out);
  });
}
function objectSchema(shape, options = {}) {
  const shapeEntries = Object.entries(shape);
  const knownKeys = new Set(Object.keys(shape));
  return createSchema((input, ctx) => {
    const target = formatTargetLabel(options.label, ctx);
    if (!isSafePlainRecord(input)) {
      return err(
        makeSchemaIssue(ctx, {
          reason: input === undefined || input === null ? "EMPTY" : "FORMAT",
          message: `${target}は安全なオブジェクト形式で指定してください。`,
        }),
      );
    }
    const collector = new IssueCollector();
    if (options.strict) {
      for (const actualKey of Object.keys(input)) {
        if (!knownKeys.has(actualKey)) {
          collector.add(
            makeSchemaIssue(ctx, {
              reason: "FORMAT",
              message: `未定義のプロパティ "${actualKey}" は指定できません。`,
              fieldOverride: joinPath(ctx.path, actualKey),
            }),
          );
        }
      }
    }
    const output = {};
    for (const [key, fieldSchema] of shapeEntries) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
      const fieldResult = fieldSchema.parse(input[key], {
        layer: ctx.layer,
        domain: ctx.domain,
        path: joinPath(ctx.path, key),
      });
      if (!fieldResult.ok) {
        collector.addAll(fieldResult.issues);
        continue;
      }
      if (fieldResult.value !== undefined) {
        output[key] = fieldResult.value;
      }
    }
    return collector.toResult(() => output);
  });
}
function optionalSchema(inner) {
  return createSchema((input, ctx) => {
    if (input === undefined) {
      return ok(undefined);
    }
    return inner.parse(input, ctx);
  });
}
function nullableSchema(inner) {
  return createSchema((input, ctx) => {
    if (input === null) {
      return ok(null);
    }
    return inner.parse(input, ctx);
  });
}
function withDefaultSchema(inner, defaultValue) {
  return createSchema((input, ctx) => {
    if (input === undefined) {
      return ok(defaultValue);
    }
    return inner.parse(input, ctx);
  });
}
function unionSchema(schemas, options = {}) {
  return createSchema((input, ctx) => {
    for (const candidate of schemas) {
      const res = candidate.parse(input, ctx);
      if (res.ok) {
        return res;
      }
    }
    const target = formatTargetLabel(options.label, ctx);
    return err(
      makeSchemaIssue(ctx, {
        reason: "FORMAT",
        message: `${target}がいずれの許可形式にも一致しません。`,
      }),
    );
  });
}
function refineSchema(inner, rule) {
  return createSchema((input, ctx) => {
    const base = inner.parse(input, ctx);
    if (!base.ok) {
      return base;
    }
    if (!rule.check(base.value)) {
      const fieldOverride = rule.field
        ? joinPath(ctx.path, rule.field)
        : ctx.path;
      return err(
        makeSchemaIssue(ctx, {
          reason: rule.reason ?? "FORMAT",
          message: rule.message,
          fieldOverride,
        }),
      );
    }
    return base;
  });
}
function transformSchema(inner, mapper) {
  return createSchema((input, ctx) => {
    const base = inner.parse(input, ctx);
    if (!base.ok) {
      return base;
    }
    return ok(mapper(base.value));
  });
}
var s = {
  unknown: unknownSchema,
  string: stringSchema,
  number: numberSchema,
  boolean: booleanSchema,
  literal: literalSchema,
  enum: enumSchema,
  array: arraySchema,
  record: recordSchema,
  object: objectSchema,
  optional: optionalSchema,
  nullable: nullableSchema,
  withDefault: withDefaultSchema,
  union: unionSchema,
  refine: refineSchema,
  transform: transformSchema,
};
export {
  arraySchema,
  booleanSchema,
  createSchema,
  enumSchema,
  literalSchema,
  nullableSchema,
  numberSchema,
  objectSchema,
  optionalSchema,
  recordSchema,
  refineSchema,
  s,
  stringSchema,
  transformSchema,
  unionSchema,
  unknownSchema,
  withDefaultSchema,
};
