// src/vite.ts
import { lstatSync, readdirSync, readFileSync as readFileSync2 } from "node:fs";
import path3 from "node:path";

// src/commitHistory.ts
import { spawnSync } from "node:child_process";
import path from "node:path";

// src/semver.ts
function parseSemver(version) {
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-([a-zA-Z][a-zA-Z0-9-]*)\.(\d+))?$/.exec(
      version.trim(),
    );
  if (!match) {
    throw new Error(`サポートされていないバージョン形式です: ${version}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    preTag: match[4] ?? null,
    preNum: match[5] !== undefined ? Number(match[5]) : null,
  };
}
function compareSemver(a, b) {
  const va = parseSemver(a.trim().replace(/^v/, ""));
  const vb = parseSemver(b.trim().replace(/^v/, ""));
  if (va.major !== vb.major) return va.major - vb.major;
  if (va.minor !== vb.minor) return va.minor - vb.minor;
  if (va.patch !== vb.patch) return va.patch - vb.patch;
  const aIsStable = va.preTag === null;
  const bIsStable = vb.preTag === null;
  if (aIsStable && bIsStable) return 0;
  if (aIsStable) return 1;
  if (bIsStable) return -1;
  const aTag = va.preTag ?? "";
  const bTag = vb.preTag ?? "";
  if (aTag !== bTag) return aTag < bTag ? -1 : 1;
  return (va.preNum ?? 0) - (vb.preNum ?? 0);
}

// src/commitHistory.ts
var HIDDEN_PREFIXES = new Set([
  "dev",
  "chore",
  "ci",
  "test",
  "build",
  "init",
  "temp",
  "wip",
]);
var IGNORED_STANDALONE_SUBJECT =
  /^(?:temp|wip|init|initial(?:\s+commit)?)\s*[:：.。]?$/i;
var CATEGORY_RULES = [
  { key: "add", prefixes: ["add", "feat", "feature", "new"] },
  {
    key: "change",
    prefixes: ["change", "update", "improve", "refactor", "perf", "style"],
  },
  { key: "fix", prefixes: ["fix", "bugfix", "hotfix"] },
  { key: "remove", prefixes: ["remove", "del", "delete", "clean"] },
];
function classifyCommitSubject(subject) {
  const subj = subject.trim();
  if (
    !subj ||
    IGNORED_STANDALONE_SUBJECT.test(subj) ||
    /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(subj)
  ) {
    return null;
  }
  const m = /^([a-zA-Z]+)(?:\([^)]+\))?!?\s*[:：]\s*(.+)$/.exec(subj);
  let category = "other";
  let summary = subj;
  if (m?.[1] && m[2]) {
    const prefix = m[1].toLowerCase();
    if (HIDDEN_PREFIXES.has(prefix)) return null;
    summary = m[2].trim();
    const hit = CATEGORY_RULES.find((r) => r.prefixes.includes(prefix));
    if (hit) category = hit.key;
  }
  return { category, summary, rawSubject: subj };
}
function normalizeRepositoryUrl(rawRepoUrl) {
  let normalized = rawRepoUrl.trim();
  if (!normalized) return "";
  normalized = normalized.replace(/^git\+/, "");
  const ghShort = /^github:([^/\s#]+)\/([^/\s#]+?)(?:\.git)?(?:#.*)?$/i.exec(
    normalized,
  );
  if (ghShort?.[1] && ghShort[2]) {
    return `https://github.com/${ghShort[1]}/${ghShort[2]}`;
  }
  const scpSsh = /^git@([^:\s/]+):([^/\s#]+)\/([^/\s#]+?)(?:\.git)?\/?$/i.exec(
    normalized,
  );
  if (scpSsh?.[1] && scpSsh[2] && scpSsh[3]) {
    return `https://${scpSsh[1]}/${scpSsh[2]}/${scpSsh[3]}`;
  }
  const protoSsh =
    /^ssh:\/\/(?:[^@\s/]+@)?([^/\s]+)\/([^/\s#]+)\/([^/\s#]+?)(?:\.git)?\/?$/i.exec(
      normalized,
    );
  if (protoSsh?.[1] && protoSsh[2] && protoSsh[3]) {
    return `https://${protoSsh[1]}/${protoSsh[2]}/${protoSsh[3]}`;
  }
  return normalized
    .replace(/#.*$/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
}
function compareTagSafely(a, b) {
  try {
    return compareSemver(a, b);
  } catch {
    const aStable = !a.includes("-");
    const bStable = !b.includes("-");
    if (aStable !== bStable) return aStable ? 1 : -1;
    return a.localeCompare(b);
  }
}
var SEMVER_TAG_NAME_RE = /^(?:app-v|v)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
function normalizeSemverTagName(tagName, includePrereleaseTags) {
  const m = SEMVER_TAG_NAME_RE.exec(tagName.trim());
  const raw = m?.[1];
  if (!raw) return null;
  if (!includePrereleaseTags && raw.includes("-")) return null;
  return `v${raw}`;
}
function parseRangeLog(raw) {
  if (!raw) return [];
  const commits = [];
  for (const record of raw.split("\x1E")) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const [hash, date, ...rest] = trimmed.split("\x1F");
    const subject = rest.join("\x1F").trim();
    if (!hash?.trim() || !subject) continue;
    commits.push({ hash: hash.trim(), date: (date ?? "").trim(), subject });
  }
  return commits;
}
function collectSortedSemverTags(refsRaw, includePrereleaseTags) {
  const bestByCommit = new Map();
  for (const line of refsRaw.split(/\r?\n/)) {
    const [name, objectId, peeledId] = line.split("\x1F");
    if (!name) continue;
    const version = normalizeSemverTagName(name, includePrereleaseTags);
    const commitId = (peeledId?.trim() || objectId?.trim()) ?? "";
    if (!version || !commitId) continue;
    const current = bestByCommit.get(commitId);
    if (!current || compareTagSafely(version, current) > 0) {
      bestByCommit.set(commitId, version);
    }
  }
  return [...bestByCommit.entries()]
    .map(([commit, version]) => ({ commit, version }))
    .sort((a, b) => compareTagSafely(a.version, b.version));
}
function collectCommitsByTag(runGit, options) {
  const refsRaw =
    runGit([
      "for-each-ref",
      "--merged=HEAD",
      "--format=%(refname:short)%1f%(objectname)%1f%(*objectname)",
      "refs/tags",
    ]) ?? "";
  const tags = collectSortedSemverTags(refsRaw, options.includePrereleaseTags);
  const logRange = (range) =>
    parseRangeLog(
      runGit([
        "log",
        "--no-merges",
        "--format=%h%x1f%cs%x1f%s%x1e",
        "--end-of-options",
        range,
        "--",
      ]),
    );
  const ranges = [];
  const seenHashes = new Set();
  const dedupeCommits = (commits) =>
    commits.filter((c) => {
      if (seenHashes.has(c.hash)) return false;
      seenHashes.add(c.hash);
      return true;
    });
  let prevCommit = null;
  for (const tag of tags) {
    const range = prevCommit ? `${prevCommit}..${tag.commit}` : tag.commit;
    const date =
      runGit([
        "log",
        "-1",
        "--format=%cs",
        "--end-of-options",
        tag.commit,
        "--",
      ])?.trim() ?? "";
    ranges.push({
      version: tag.version,
      date,
      commits: dedupeCommits(logRange(range)),
    });
    prevCommit = tag.commit;
  }
  const headCommits = dedupeCommits(
    logRange(prevCommit ? `${prevCommit}..HEAD` : "HEAD"),
  );
  ranges.push({
    version: null,
    date: headCommits[0]?.date ?? "",
    commits: headCommits,
  });
  const newestFirst = ranges.reverse();
  if (options.limit > 0) {
    let remaining = options.limit;
    for (const range of newestFirst) {
      range.commits = range.commits.slice(0, Math.max(0, remaining));
      remaining -= range.commits.length;
    }
  }
  return newestFirst;
}
function runGitRaw(args, cwd) {
  const proc = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: proc.status,
    stdout: typeof proc.stdout === "string" ? proc.stdout : "",
    stderr: typeof proc.stderr === "string" ? proc.stderr : "",
    error: proc.error,
  };
}
function formatGitError(res) {
  if (res.error) return res.error.message;
  const stderr = res.stderr.trim();
  if (stderr) return stderr;
  return `exitCode=${String(res.status)}`;
}
function formatTodayLocalDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
function normalizeTagVersion(tag) {
  const trimmed = tag.trim();
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}
function verifyStrictGitHead(cwd) {
  const workTreeRes = runGitRaw(["rev-parse", "--is-inside-work-tree"], cwd);
  if (
    workTreeRes.error ||
    workTreeRes.status !== 0 ||
    workTreeRes.stdout.trim() !== "true"
  ) {
    throw new Error(
      `Git リポジトリの確認に失敗しました: ${formatGitError(workTreeRes)}`,
    );
  }
  const headRes = runGitRaw(
    ["rev-parse", "--verify", "--quiet", "--end-of-options", "HEAD"],
    cwd,
  );
  if (headRes.error) {
    throw new Error(
      `Git HEAD の確認に失敗しました: ${formatGitError(headRes)}`,
    );
  }
  if (headRes.status !== 0) {
    const symbolicRes = runGitRaw(
      ["symbolic-ref", "--quiet", "--end-of-options", "HEAD"],
      cwd,
    );
    if (
      !symbolicRes.error &&
      symbolicRes.status === 0 &&
      symbolicRes.stdout.trim().startsWith("refs/heads/") &&
      headRes.stderr.trim() === ""
    ) {
      return "unborn";
    }
    throw new Error(
      `Git HEAD の確認に失敗しました: ${formatGitError(headRes)}`,
    );
  }
  return "ready";
}
function resolveRangeReleaseHeading(params) {
  const { range, pendingTag, pendingDate, includeUnreleased } = params;
  if (range.version) {
    return { version: range.version, date: range.date };
  }
  if (pendingTag) {
    return { version: pendingTag, date: pendingDate };
  }
  if (includeUnreleased) {
    return { version: "開発中 (未リリース)", date: range.date };
  }
  return null;
}
function createChangelogGitRunner(cwd, strict) {
  return (args) => {
    const res = runGitRaw(args, cwd);
    if (res.error || res.status !== 0) {
      if (strict) {
        throw new Error(
          `git ${args[0] ?? ""} の実行に失敗しました: ${formatGitError(res)}`,
        );
      }
      return null;
    }
    return res.stdout.trim();
  };
}
function collectClassifiedRangeCommits(rawCommits, maxRemaining) {
  const commits = [];
  for (const commit of rawCommits) {
    if (commits.length >= maxRemaining) break;
    const classified = classifyCommitSubject(commit.subject);
    if (!classified) continue;
    commits.push({
      hash: commit.hash,
      date: commit.date,
      category: classified.category,
      message: classified.rawSubject,
      summary: classified.summary,
    });
  }
  return commits;
}
function collectGitChangelog(options = {}) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const limit = options.limit ?? 300;
  const strict = options.strict ?? true;
  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error(
      `limit には 0 以上の整数を指定してください: ${String(limit)}`,
    );
  }
  const includeUnreleased = options.includeUnreleased ?? true;
  const includePrereleaseTags = options.includePrereleaseTags ?? true;
  const pendingTag = options.pendingReleaseTag?.trim()
    ? normalizeTagVersion(options.pendingReleaseTag)
    : null;
  const pendingDate =
    options.pendingReleaseDate?.trim() || formatTodayLocalDate();
  if (strict && verifyStrictGitHead(cwd) === "unborn") {
    return [];
  }
  const runGit = createChangelogGitRunner(cwd, strict);
  const releases = [];
  let remainingClassified = limit > 0 ? limit : Number.POSITIVE_INFINITY;
  for (const range of collectCommitsByTag(runGit, {
    includePrereleaseTags,
    limit: 0,
  })) {
    const heading = resolveRangeReleaseHeading({
      range,
      pendingTag,
      pendingDate,
      includeUnreleased,
    });
    if (!heading) continue;
    const commits = collectClassifiedRangeCommits(
      range.commits,
      remainingClassified,
    );
    remainingClassified -= commits.length;
    if (commits.length > 0) {
      releases.push({ ...heading, commits });
    }
    if (remainingClassified <= 0) break;
  }
  return releases;
}
function toFlatChangelogEntries(releases) {
  const entries = [];
  for (const rel of releases) {
    const bareVersion = rel.version.startsWith("v")
      ? rel.version.slice(1)
      : undefined;
    const isStable = bareVersion !== undefined && !bareVersion.includes("-");
    for (let i = 0; i < rel.commits.length; i++) {
      const c = rel.commits[i];
      if (!c) continue;
      entries.push({
        hash: c.hash,
        date: c.date,
        subject: c.message,
        ...(i === 0 && isStable && bareVersion
          ? { versionTag: bareVersion }
          : {}),
      });
    }
  }
  return entries;
}

// src/readme.ts
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path2 from "node:path";

// src/readmeInline.ts
var CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;
var HAS_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
var FORBIDDEN_SCHEME_RE = /^(?:javascript|vbscript|data|file|blob):/i;
var MAX_INLINE_DEPTH = 8;
function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function hasUnsafeRelativeSegment(rawPath) {
  const pathOnly = rawPath.split(/[?#]/, 1)[0] ?? "";
  const segments = pathOnly.split("/");
  for (const seg of segments) {
    if (seg === "..") return true;
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return true;
    }
    if (
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      HAS_CONTROL_CHAR_RE.test(decoded)
    ) {
      return true;
    }
  }
  return false;
}
function normalizeImageBaseUrl(rawBase) {
  const cleaned = rawBase.replace(CONTROL_CHARS_RE, "").trim();
  if (!cleaned) return "";
  if (cleaned.includes("\\") || cleaned.startsWith("//")) return null;
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return null;
      }
      return cleaned.replace(/\/+$/, "");
    } catch {
      return null;
    }
  }
  if (cleaned.startsWith("/")) {
    if (hasUnsafeRelativeSegment(cleaned)) return null;
    return cleaned === "/" ? "/" : cleaned.replace(/\/+$/, "");
  }
  return null;
}
function decodeNumericHtmlEntities(text) {
  return text
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code <= 1114111
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d{1,7});?/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code <= 1114111
        ? String.fromCodePoint(code)
        : "";
    });
}
function resolveWithImageBaseUrl(cleaned, rawBaseUrl) {
  const base = normalizeImageBaseUrl(rawBaseUrl);
  if (base === null) return null;
  if (base.length === 0) return cleaned;
  if (cleaned.startsWith("/")) {
    return /^https?:\/\//i.test(base) ? `${base}${cleaned}` : cleaned;
  }
  const stripped = cleaned.replace(/^(?:\.\/)+/, "");
  if (!stripped) return null;
  return base === "/" ? `/${stripped}` : `${base}/${stripped}`;
}
function isAllowedHttpUrl(cleaned) {
  try {
    const parsed = new URL(cleaned);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
function sanitizeReadmeUrl(rawUrl, options = {}) {
  const cleaned = rawUrl.replace(CONTROL_CHARS_RE, "").trim();
  if (!cleaned || cleaned.includes("\\")) return null;
  const compactLower = cleaned.replace(/\s+/g, "").toLowerCase();
  if (compactLower.startsWith("//") || FORBIDDEN_SCHEME_RE.test(compactLower)) {
    return null;
  }
  const decodedCompact = decodeNumericHtmlEntities(cleaned)
    .replace(CONTROL_CHARS_RE, "")
    .replace(/\s+/g, "")
    .toLowerCase();
  if (
    decodedCompact.startsWith("//") ||
    FORBIDDEN_SCHEME_RE.test(decodedCompact)
  ) {
    return null;
  }
  if (cleaned.startsWith("#")) {
    return cleaned;
  }
  if (/^https?:\/\//i.test(cleaned)) {
    return isAllowedHttpUrl(cleaned) ? cleaned : null;
  }
  const firstDelimiter = cleaned.search(/[/?#]/);
  const head =
    firstDelimiter === -1 ? cleaned : cleaned.slice(0, firstDelimiter);
  if (head.includes(":")) return null;
  if (!(options.allowRelative ?? true) || hasUnsafeRelativeSegment(cleaned)) {
    return null;
  }
  if (options.imageBaseUrl !== undefined) {
    return resolveWithImageBaseUrl(cleaned, options.imageBaseUrl);
  }
  return cleaned;
}
function stripLineHtmlComments(line, initialInComment) {
  let inComment = initialInComment;
  let result = "";
  let i = 0;
  while (i < line.length) {
    if (inComment) {
      const endIdx = line.indexOf("-->", i);
      if (endIdx === -1) {
        break;
      }
      inComment = false;
      i = endIdx + 3;
      continue;
    }
    if (line[i] === "`") {
      let tickEnd = i;
      while (tickEnd < line.length && line[tickEnd] === "`") {
        tickEnd++;
      }
      const ticks = line.slice(i, tickEnd);
      const closeTick = line.indexOf(ticks, tickEnd);
      if (closeTick !== -1) {
        result += line.slice(i, closeTick + ticks.length);
        i = closeTick + ticks.length;
        continue;
      }
      result += ticks;
      i = tickEnd;
      continue;
    }
    if (line.startsWith("<!--", i)) {
      const endIdx = line.indexOf("-->", i + 4);
      if (endIdx === -1) {
        inComment = true;
        break;
      }
      i = endIdx + 3;
      continue;
    }
    result += line[i] ?? "";
    i++;
  }
  return { text: result, inComment };
}
function stripHtmlCommentsOutsideFences(markdown) {
  const lines = markdown.split(`
`);
  const out = [];
  let inFenceLen = 0;
  let inComment = false;
  for (const line of lines) {
    if (inFenceLen > 0) {
      out.push(line);
      const closeMatch = /^ {0,3}(`{3,})\s*$/.exec(line);
      if (closeMatch?.[1] && closeMatch[1].length >= inFenceLen) {
        inFenceLen = 0;
      }
      continue;
    }
    if (!inComment) {
      const openMatch = /^ {0,3}(`{3,})([^`]*)$/.exec(line);
      if (openMatch?.[1]) {
        inFenceLen = openMatch[1].length;
        out.push(line);
        continue;
      }
    }
    const stripped = stripLineHtmlComments(line, inComment);
    inComment = stripped.inComment;
    if (stripped.text.length === 0 && line.trim().length > 0) {
      continue;
    }
    out.push(stripped.text);
  }
  return out.join(`
`);
}
function findMatchingBracket(text, openIdx) {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let tickEnd = i;
      while (tickEnd < text.length && text[tickEnd] === "`") tickEnd++;
      const ticks = text.slice(i, tickEnd);
      const closeTick = text.indexOf(ticks, tickEnd);
      if (closeTick !== -1) {
        i = closeTick + ticks.length;
        continue;
      }
      i = tickEnd;
      continue;
    }
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}
function scanBareLinkUrl(text, startIdx) {
  let parenDepth = 0;
  let i = startIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ")") {
      if (parenDepth === 0) break;
      parenDepth--;
      i++;
      continue;
    }
    if (/\s/.test(ch ?? "")) break;
    i++;
  }
  return { url: text.slice(startIdx, i), nextIdx: i };
}
function scanQuotedLinkTitle(text, quoteIdx) {
  const quote = text[quoteIdx];
  let i = quoteIdx + 1;
  const titleStart = i;
  while (i < text.length && text[i] !== quote) {
    if (text[i] === "\\") i++;
    i++;
  }
  if (text[i] !== quote) return null;
  const title = text.slice(titleStart, i);
  i++;
  while (i < text.length && /\s/.test(text[i] ?? "")) i++;
  return { title, nextIdx: i };
}
function parseLinkDestination(text, openParenIdx) {
  if (text[openParenIdx] !== "(") return null;
  let i = openParenIdx + 1;
  while (i < text.length && /\s/.test(text[i] ?? "")) i++;
  let url = "";
  if (text[i] === "<") {
    const closeAngle = text.indexOf(">", i + 1);
    if (closeAngle === -1) return null;
    url = text.slice(i + 1, closeAngle);
    i = closeAngle + 1;
  } else {
    const bare = scanBareLinkUrl(text, i);
    url = bare.url;
    i = bare.nextIdx;
  }
  while (i < text.length && /\s/.test(text[i] ?? "")) i++;
  let title;
  if (text[i] === '"' || text[i] === "'") {
    const parsedTitle = scanQuotedLinkTitle(text, i);
    if (!parsedTitle) return null;
    title = parsedTitle.title;
    i = parsedTitle.nextIdx;
  }
  if (text[i] !== ")") return null;
  return { url, title, endIdx: i };
}
function findInlineClosingDelimiter(text, startIdx, delim) {
  let i = startIdx;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      let tickEnd = i;
      while (tickEnd < text.length && text[tickEnd] === "`") tickEnd++;
      const ticks = text.slice(i, tickEnd);
      const closeTick = text.indexOf(ticks, tickEnd);
      if (closeTick !== -1) {
        i = closeTick + ticks.length;
        continue;
      }
      i = tickEnd;
      continue;
    }
    if (text.startsWith(delim, i)) {
      const prev = text[i - 1] ?? "";
      if (i > startIdx && !/\s/.test(prev)) {
        return i;
      }
    }
    i++;
  }
  return -1;
}
function isWordChar(ch) {
  return Boolean(ch && /[0-9A-Za-z_]/.test(ch));
}
function renderInlineCodeSpan(text, startIdx) {
  let tickEnd = startIdx;
  while (tickEnd < text.length && text[tickEnd] === "`") tickEnd++;
  const ticks = text.slice(startIdx, tickEnd);
  let searchFrom = tickEnd;
  let closeIdx = -1;
  while (searchFrom < text.length) {
    const candidate = text.indexOf(ticks, searchFrom);
    if (candidate === -1) break;
    const beforeOk = candidate === 0 || text[candidate - 1] !== "`";
    const afterOk =
      candidate + ticks.length >= text.length ||
      text[candidate + ticks.length] !== "`";
    if (beforeOk && afterOk) {
      closeIdx = candidate;
      break;
    }
    searchFrom = candidate + 1;
  }
  if (closeIdx === -1) {
    return { html: escapeHtml(ticks), nextIdx: tickEnd };
  }
  let code = text.slice(tickEnd, closeIdx);
  if (
    code.length >= 2 &&
    code.startsWith(" ") &&
    code.endsWith(" ") &&
    code.trim().length > 0
  ) {
    code = code.slice(1, -1);
  }
  return {
    html: `<code>${escapeHtml(code)}</code>`,
    nextIdx: closeIdx + ticks.length,
  };
}
function tryRenderInlineImage(text, startIdx, options) {
  if (text[startIdx] !== "!" || text[startIdx + 1] !== "[") return null;
  const closeBracket = findMatchingBracket(text, startIdx + 1);
  if (closeBracket === -1 || text[closeBracket + 1] !== "(") return null;
  const dest = parseLinkDestination(text, closeBracket + 1);
  if (!dest) return null;
  const alt = text.slice(startIdx + 2, closeBracket);
  const safeSrc = sanitizeReadmeUrl(dest.url, {
    allowRelative: true,
    imageBaseUrl: options.imageBaseUrl,
  });
  if (safeSrc === null) {
    return {
      html: `<span class="readme-blocked-image">${escapeHtml(alt)}</span>`,
      nextIdx: dest.endIdx + 1,
    };
  }
  const titleAttr = dest.title ? ` title="${escapeHtml(dest.title)}"` : "";
  return {
    html: `<img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(alt)}" loading="lazy"${titleAttr} />`,
    nextIdx: dest.endIdx + 1,
  };
}
function tryRenderInlineLink(text, startIdx, options, depth) {
  if (text[startIdx] === "[") {
    const closeBracket = findMatchingBracket(text, startIdx);
    if (closeBracket === -1 || text[closeBracket + 1] !== "(") return null;
    const dest = parseLinkDestination(text, closeBracket + 1);
    if (!dest) return null;
    const label = text.slice(startIdx + 1, closeBracket);
    const renderedLabel = renderInline(label, options, depth + 1);
    const safeHref = sanitizeReadmeUrl(dest.url, {
      allowRelative: true,
      ...(options.linkBaseUrl !== undefined
        ? { imageBaseUrl: options.linkBaseUrl }
        : {}),
    });
    if (safeHref === null) {
      return {
        html: `<span class="readme-blocked-link">${renderedLabel}</span>`,
        nextIdx: dest.endIdx + 1,
      };
    }
    const isExternal = /^https?:\/\//i.test(safeHref);
    const relAttrs = isExternal
      ? ' target="_blank" rel="noopener noreferrer"'
      : "";
    const titleAttr = dest.title ? ` title="${escapeHtml(dest.title)}"` : "";
    return {
      html: `<a href="${escapeHtml(safeHref)}"${relAttrs}${titleAttr}>${renderedLabel}</a>`,
      nextIdx: dest.endIdx + 1,
    };
  }
  if (text[startIdx] === "<") {
    const closeAngle = text.indexOf(">", startIdx + 1);
    if (closeAngle === -1) return null;
    const candidate = text.slice(startIdx + 1, closeAngle);
    if (!/^https?:\/\/[^\s<>]+$/i.test(candidate)) return null;
    const safeHref = sanitizeReadmeUrl(candidate, { allowRelative: false });
    if (!safeHref) return null;
    return {
      html: `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safeHref)}</a>`,
      nextIdx: closeAngle + 1,
    };
  }
  return null;
}
function tryRenderSymmetricDelim(params) {
  const {
    text,
    startIdx,
    delim,
    openTag,
    closeTag,
    requireWordBoundary,
    options,
    depth,
  } = params;
  const len = delim.length;
  if (!text.startsWith(delim, startIdx)) return null;
  if (requireWordBoundary && isWordChar(text[startIdx - 1])) return null;
  if (/\s/.test(text[startIdx + len] ?? "")) return null;
  const closeIdx = findInlineClosingDelimiter(text, startIdx + len, delim);
  if (closeIdx === -1) return null;
  if (requireWordBoundary && isWordChar(text[closeIdx + len])) return null;
  const inner = renderInline(
    text.slice(startIdx + len, closeIdx),
    options,
    depth + 1,
  );
  return {
    html: `${openTag}${inner}${closeTag}`,
    nextIdx: closeIdx + len,
  };
}
function tryRenderInlineDecoration(text, startIdx, options, depth) {
  const multiCandidates = [
    {
      delim: "~~",
      openTag: "<del>",
      closeTag: "</del>",
      requireWordBoundary: false,
    },
    {
      delim: "***",
      openTag: "<strong><em>",
      closeTag: "</em></strong>",
      requireWordBoundary: false,
    },
    {
      delim: "**",
      openTag: "<strong>",
      closeTag: "</strong>",
      requireWordBoundary: false,
    },
    {
      delim: "__",
      openTag: "<strong>",
      closeTag: "</strong>",
      requireWordBoundary: true,
    },
  ];
  for (const spec of multiCandidates) {
    const matched = tryRenderSymmetricDelim({
      text,
      startIdx,
      ...spec,
      options,
      depth,
    });
    if (matched) return matched;
  }
  const ch = text[startIdx] ?? "";
  if ((ch === "*" || ch === "_") && text[startIdx + 1] !== ch) {
    return tryRenderSymmetricDelim({
      text,
      startIdx,
      delim: ch,
      openTag: "<em>",
      closeTag: "</em>",
      requireWordBoundary: ch === "_",
      options,
      depth,
    });
  }
  return null;
}
function renderInline(text, options, depth = 0) {
  if (depth > MAX_INLINE_DEPTH) {
    return escapeHtml(text);
  }
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1] ?? "";
      if (/^[\\`*_{}[\]()#+\-.!~|<>]$/.test(next)) {
        out += escapeHtml(next);
        i += 2;
        continue;
      }
    }
    if (ch === "`") {
      const codeRes = renderInlineCodeSpan(text, i);
      out += codeRes.html;
      i = codeRes.nextIdx;
      continue;
    }
    const imgRes = tryRenderInlineImage(text, i, options);
    if (imgRes) {
      out += imgRes.html;
      i = imgRes.nextIdx;
      continue;
    }
    const linkRes = tryRenderInlineLink(text, i, options, depth);
    if (linkRes) {
      out += linkRes.html;
      i = linkRes.nextIdx;
      continue;
    }
    const decRes = tryRenderInlineDecoration(text, i, options, depth);
    if (decRes) {
      out += decRes.html;
      i = decRes.nextIdx;
      continue;
    }
    out += escapeHtml(ch);
    i++;
  }
  return out;
}
function extractPlainText(markdownInline) {
  return markdownInline
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`+([^`]+)`+/g, "$1")
    .replace(/(\*\*\*|\*\*|\*|___|__|_|~~)/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!~|<>])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
function slugifyHeading(plainText) {
  const slug = plainText
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "section";
}
function allocateHeadingId(plainText, usedIds) {
  const base = slugifyHeading(plainText);
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  let suffix = 2;
  while (usedIds.has(`${base}-${suffix}`)) {
    suffix++;
  }
  const unique = `${base}-${suffix}`;
  usedIds.add(unique);
  return unique;
}

// src/markdown.ts
function escapeHtml2(text) {
  return escapeHtml(text);
}
function sanitizeReadmeUrl2(rawUrl, options) {
  return sanitizeReadmeUrl(rawUrl, options);
}
var SAFE_LANG_RE = /^[a-zA-Z0-9_+-]+$/;
var ALERT_HEADER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;
var MAX_BLOCK_DEPTH = 8;
function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells = [];
  let current = "";
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 2;
      continue;
    }
    if (ch === "`") {
      let tickEnd = i;
      while (tickEnd < trimmed.length && trimmed[tickEnd] === "`") tickEnd++;
      const ticks = trimmed.slice(i, tickEnd);
      const closeTick = trimmed.indexOf(ticks, tickEnd);
      if (closeTick !== -1) {
        current += trimmed
          .slice(i, closeTick + ticks.length)
          .replace(/\\\|/g, "|");
        i = closeTick + ticks.length;
        continue;
      }
      current += ticks;
      i = tickEnd;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  cells.push(current.trim());
  return cells;
}
function parseTableDelimiterRow(line) {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) {
      alignments.push("center");
    } else if (right) {
      alignments.push("right");
    } else if (left) {
      alignments.push("left");
    } else {
      alignments.push(null);
    }
  }
  return alignments;
}
function matchListItem(line) {
  const ulMatch = /^(\s*)[-*+]\s+(.*)$/.exec(line);
  if (ulMatch?.[1] !== undefined && ulMatch[2] !== undefined) {
    return {
      indent: ulMatch[1].replace(/\t/g, "  ").length,
      ordered: false,
      body: ulMatch[2],
    };
  }
  const olMatch = /^(\s*)\d+\.\s+(.*)$/.exec(line);
  if (olMatch?.[1] !== undefined && olMatch[2] !== undefined) {
    return {
      indent: olMatch[1].replace(/\t/g, "  ").length,
      ordered: true,
      body: olMatch[2],
    };
  }
  return null;
}
function isHorizontalRule(line) {
  return /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line);
}
function isBlockStart(lines, index) {
  const line = lines[index] ?? "";
  if (!line.trim()) return true;
  if (/^ {0,3}`{3,}[^`]*$/.test(line)) return true;
  if (/^ {0,3}#{1,6}\s+/.test(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^ {0,3}>\s?/.test(line)) return true;
  if (matchListItem(line) !== null) return true;
  if (
    index + 1 < lines.length &&
    line.includes("|") &&
    parseTableDelimiterRow(lines[index + 1] ?? "") !== null
  ) {
    return true;
  }
  return false;
}
function formatReadmeListItemHtml(body, options) {
  const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(body);
  if (taskMatch?.[1] !== undefined && taskMatch[2] !== undefined) {
    const checkedAttr = taskMatch[1].toLowerCase() === "x" ? " checked" : "";
    return `<li class="task-list-item"><input type="checkbox" disabled${checkedAttr} /> ${renderInline(taskMatch[2], options)}</li>`;
  }
  return `<li>${renderInline(body, options)}</li>`;
}
function appendNestedListToItems(items, nestedHtml) {
  const lastIdx = items.length - 1;
  if (lastIdx >= 0 && items[lastIdx]) {
    items[lastIdx] = items[lastIdx].replace(
      /<\/li>$/,
      `
${nestedHtml}
</li>`,
    );
    return;
  }
  items.push(`<li>${nestedHtml}</li>`);
}
function renderListBlock(lines, startIdx, ctx) {
  const first = matchListItem(lines[startIdx] ?? "");
  if (!first) return { html: "", nextIdx: startIdx };
  const baseIndent = first.indent;
  const tag = first.ordered ? "ol" : "ul";
  const items = [];
  let i = startIdx;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      const nextMatch = lines[i + 1] ? matchListItem(lines[i + 1] ?? "") : null;
      if (
        nextMatch &&
        nextMatch.indent === baseIndent &&
        nextMatch.ordered === first.ordered
      ) {
        i++;
        continue;
      }
      break;
    }
    const itemMatch = matchListItem(line);
    if (
      !itemMatch ||
      itemMatch.indent < baseIndent ||
      (itemMatch.indent === baseIndent && itemMatch.ordered !== first.ordered)
    ) {
      break;
    }
    if (itemMatch.indent > baseIndent) {
      const nested = renderListBlock(lines, i, ctx);
      appendNestedListToItems(items, nested.html);
      i = nested.nextIdx;
      continue;
    }
    items.push(formatReadmeListItemHtml(itemMatch.body, ctx.options));
    i++;
  }
  return {
    html: `<${tag}>
${items.join(`
`)}
</${tag}>`,
    nextIdx: i,
  };
}
function renderQuoteOrAlertBlock(lines, startIdx, ctx) {
  const quoteLines = [];
  let i = startIdx;
  while (i < lines.length) {
    const cur = lines[i] ?? "";
    const qm = /^ {0,3}>\s?(.*)$/.exec(cur);
    if (!qm) break;
    quoteLines.push(qm[1] ?? "");
    i++;
  }
  const firstQuoteLine = (quoteLines[0] ?? "").trim();
  const alertMatch = ALERT_HEADER_RE.exec(firstQuoteLine);
  if (alertMatch?.[1]) {
    const alertType = alertMatch[1].toUpperCase();
    const alertClass = alertType.toLowerCase();
    const bodyHtml = renderBlocks(quoteLines.slice(1), {
      ...ctx,
      collectToc: false,
      depth: ctx.depth + 1,
    });
    return {
      html: `<div class="markdown-alert markdown-alert-${alertClass}" data-alert="${alertType}">
<p class="markdown-alert-title">${alertType}</p>${
        bodyHtml
          ? `
${bodyHtml}`
          : ""
      }
</div>`,
      nextIdx: i,
    };
  }
  const innerHtml = renderBlocks(quoteLines, {
    ...ctx,
    collectToc: false,
    depth: ctx.depth + 1,
  });
  return {
    html: `<blockquote>
${innerHtml}
</blockquote>`,
    nextIdx: i,
  };
}
function renderTableBlock(lines, startIdx, alignments, ctx) {
  const headerCells = splitTableRow(lines[startIdx] ?? "");
  const colCount = Math.max(headerCells.length, alignments.length);
  const renderCell = (tag, content, colIdx) => {
    const align = alignments[colIdx] ?? null;
    const styleAttr = align ? ` style="text-align:${align}"` : "";
    return `<${tag}${styleAttr}>${renderInline(content, ctx.options)}</${tag}>`;
  };
  const headerHtml = Array.from({ length: colCount }, (_, idx) =>
    renderCell("th", headerCells[idx] ?? "", idx),
  ).join("");
  let i = startIdx + 2;
  const bodyRows = [];
  while (i < lines.length) {
    const rowLine = lines[i] ?? "";
    if (!rowLine.trim() || !rowLine.includes("|")) break;
    const rowCells = splitTableRow(rowLine);
    const rowHtml = Array.from({ length: colCount }, (_, idx) =>
      renderCell("td", rowCells[idx] ?? "", idx),
    ).join("");
    bodyRows.push(`<tr>${rowHtml}</tr>`);
    i++;
  }
  const tbodyHtml =
    bodyRows.length > 0
      ? `
<tbody>
${bodyRows.join(`
`)}
</tbody>`
      : "";
  return {
    html: `<table>
<thead>
<tr>${headerHtml}</tr>
</thead>${tbodyHtml}
</table>`,
    nextIdx: i,
  };
}
function renderFenceCodeBlock(lines, startIdx, fenceLen, rawMeta) {
  const rawLang = rawMeta.trim().split(/\s+/)[0] ?? "";
  const langClass = SAFE_LANG_RE.test(rawLang)
    ? ` class="language-${escapeHtml2(rawLang)}"`
    : "";
  const codeLines = [];
  let i = startIdx + 1;
  while (i < lines.length) {
    const cur = lines[i] ?? "";
    const fenceClose = /^ {0,3}(`{3,})\s*$/.exec(cur);
    if (fenceClose?.[1] && fenceClose[1].length >= fenceLen) {
      i++;
      break;
    }
    codeLines.push(cur);
    i++;
  }
  return {
    html: `<pre><code${langClass}>${escapeHtml2(
      codeLines.join(`
`),
    )}</code></pre>`,
    nextIdx: i,
  };
}
function resolveHeadingShift(minHeadingLevel) {
  if (
    minHeadingLevel === undefined ||
    !Number.isInteger(minHeadingLevel) ||
    minHeadingLevel <= 1
  ) {
    return 0;
  }
  return Math.min(3, minHeadingLevel - 1);
}
function renderHeadingBlock(rawLevel, rawText, ctx) {
  const plainText = extractPlainText(rawText);
  const id = allocateHeadingId(plainText, ctx.usedIds);
  const shift = resolveHeadingShift(ctx.options.minHeadingLevel);
  const level = Math.min(6, rawLevel + shift);
  if (ctx.collectToc && level <= 4) {
    ctx.toc.push({
      level,
      id,
      text: plainText,
    });
  }
  if (!ctx.title && rawLevel === 1) {
    ctx.title = plainText;
  }
  return `<h${level} id="${escapeHtml2(id)}">${renderInline(rawText, ctx.options)}</h${level}>`;
}
function renderParagraphBlock(lines, startIdx, options) {
  const paraLines = [];
  let i = startIdx;
  while (i < lines.length) {
    const cur = lines[i] ?? "";
    if (!cur.trim()) break;
    if (paraLines.length > 0 && isBlockStart(lines, i)) break;
    paraLines.push(cur);
    i++;
  }
  const paraHtml = paraLines
    .map((pl, idx) => {
      const isLast = idx === paraLines.length - 1;
      const hasHardBreak = /(?: {2,}|\\)$/.test(pl);
      const content = hasHardBreak ? pl.replace(/(?: {2,}|\\)$/, "") : pl;
      const rendered = renderInline(content.trim(), options);
      if (isLast) return rendered;
      return hasHardBreak
        ? `${rendered}<br />`
        : `${rendered}
`;
    })
    .join("");
  return { html: `<p>${paraHtml}</p>`, nextIdx: i };
}
function renderBlocks(lines, ctx) {
  if (ctx.depth > MAX_BLOCK_DEPTH) {
    return `<p>${escapeHtml2(
      lines.join(`
`),
    )}</p>`;
  }
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i++;
      continue;
    }
    const fenceOpen = /^ {0,3}(`{3,})([^`]*)$/.exec(line);
    if (fenceOpen?.[1]) {
      const renderedFence = renderFenceCodeBlock(
        lines,
        i,
        fenceOpen[1].length,
        fenceOpen[2] ?? "",
      );
      blocks.push(renderedFence.html);
      i = renderedFence.nextIdx;
      continue;
    }
    const headingMatch = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (headingMatch?.[1] && headingMatch[2] !== undefined) {
      blocks.push(
        renderHeadingBlock(headingMatch[1].length, headingMatch[2].trim(), ctx),
      );
      i++;
      continue;
    }
    if (isHorizontalRule(line)) {
      blocks.push("<hr />");
      i++;
      continue;
    }
    if (/^ {0,3}>\s?/.test(line)) {
      const renderedQuote = renderQuoteOrAlertBlock(lines, i, ctx);
      blocks.push(renderedQuote.html);
      i = renderedQuote.nextIdx;
      continue;
    }
    if (i + 1 < lines.length && line.includes("|")) {
      const alignments = parseTableDelimiterRow(lines[i + 1] ?? "");
      if (alignments) {
        const renderedTable = renderTableBlock(lines, i, alignments, ctx);
        blocks.push(renderedTable.html);
        i = renderedTable.nextIdx;
        continue;
      }
    }
    if (matchListItem(line) !== null) {
      const rendered = renderListBlock(lines, i, ctx);
      if (rendered.html) {
        blocks.push(rendered.html);
      }
      i = rendered.nextIdx;
      continue;
    }
    const renderedPara = renderParagraphBlock(lines, i, ctx.options);
    blocks.push(renderedPara.html);
    i = renderedPara.nextIdx;
  }
  return blocks.join(`
`);
}
function renderSafeReadmeMarkdown(markdown, options = {}) {
  const normalized = markdown.replace(
    /\r\n?/g,
    `
`,
  );
  const withoutComments = stripHtmlCommentsOutsideFences(normalized);
  const lines = withoutComments.split(`
`);
  const ctx = {
    options,
    toc: [],
    usedIds: new Set(),
    collectToc: true,
    title: "",
    depth: 0,
  };
  const html = renderBlocks(lines, ctx);
  const title = ctx.title || ctx.toc[0]?.text || "";
  return {
    title,
    html,
    toc: ctx.toc,
  };
}

// src/readme.ts
function resolveSafeReadmeFile(cwd, readmeFile) {
  const trimmed = readmeFile.trim();
  if (!trimmed || HAS_CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error(`不正な README ファイルパスです: ${readmeFile}`);
  }
  if (path2.isAbsolute(trimmed)) {
    throw new Error(`README ファイルに絶対パスは指定できません: ${readmeFile}`);
  }
  const normalizedRel = trimmed.replace(/\\/g, "/");
  const segments = normalizedRel.split("/");
  if (segments.some((seg) => seg === "..")) {
    throw new Error(
      `README ファイルパスで上位ディレクトリ参照 (..) は禁止されています: ${readmeFile}`,
    );
  }
  const resolvedCwd = path2.resolve(cwd);
  const resolvedPath = path2.resolve(resolvedCwd, normalizedRel);
  const rel = path2.relative(resolvedCwd, resolvedPath).replace(/\\/g, "/");
  if (
    !rel ||
    rel === "." ||
    rel === ".." ||
    rel.startsWith("../") ||
    path2.isAbsolute(rel)
  ) {
    throw new Error(
      `README ファイルパスが基準ディレクトリ外を指しています: ${readmeFile}`,
    );
  }
  return resolvedPath;
}
function loadAndRenderAppReadme(options = {}) {
  const cwd = path2.resolve(options.cwd ?? process.cwd());
  const readmeFile = options.readmeFile ?? "README.md";
  const resolvedPath = resolveSafeReadmeFile(cwd, readmeFile);
  if (!existsSync(resolvedPath)) {
    return { title: "", html: "", toc: [] };
  }
  const realCwd = realpathSync(cwd);
  const realTarget = realpathSync(resolvedPath);
  const realRel = path2.relative(realCwd, realTarget).replace(/\\/g, "/");
  if (
    !realRel ||
    realRel === "." ||
    realRel === ".." ||
    realRel.startsWith("../") ||
    path2.isAbsolute(realRel)
  ) {
    throw new Error(
      `シンボリックリンクにより基準ディレクトリ外を参照しています: ${readmeFile}`,
    );
  }
  if (!statSync(realTarget).isFile()) {
    return { title: "", html: "", toc: [] };
  }
  const markdown = readFileSync(realTarget, "utf8");
  return renderSafeReadmeMarkdown(markdown, {
    imageBaseUrl: options.imageBaseUrl,
    linkBaseUrl: options.linkBaseUrl,
    minHeadingLevel: options.minHeadingLevel,
  });
}

// src/vite.ts
function normalizeRepositoryUrl2(rawRepoUrl) {
  return normalizeRepositoryUrl(rawRepoUrl);
}
var README_ASSET_MIME_TYPES = {
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
};
function asNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}
function extractRawRepositoryUrl(rawRepo) {
  if (typeof rawRepo === "string") return rawRepo;
  if (
    rawRepo &&
    typeof rawRepo === "object" &&
    "url" in rawRepo &&
    typeof rawRepo.url === "string"
  ) {
    return rawRepo.url;
  }
  return "";
}
function extractAuthorInfo(rawAuthor) {
  let name = "ANKRED";
  let url = "https://ank.red";
  if (typeof rawAuthor === "string" && rawAuthor.trim()) {
    name = rawAuthor.trim();
  } else if (rawAuthor && typeof rawAuthor === "object") {
    const a = rawAuthor;
    name = asNonEmptyString(a.name) ?? name;
    url = asNonEmptyString(a.url) ?? url;
  }
  return { name, url };
}
function extractAppMeta(packageJson, overrides = {}) {
  const pkgName = asNonEmptyString(packageJson["name"]) ?? "app";
  const normalizedRepoUrl = normalizeRepositoryUrl2(
    extractRawRepositoryUrl(packageJson["repository"]),
  );
  const repoNameFromUrl = normalizedRepoUrl
    ? normalizedRepoUrl.replace(/^https?:\/\/[^/]+\/[^/]+\//, "")
    : pkgName;
  const author = extractAuthorInfo(packageJson["author"]);
  const fallbackLicense = packageJson["private"] === true ? "UNLICENSED" : "";
  const base = {
    APP_TITLE: asNonEmptyString(packageJson["appTitle"]) ?? pkgName,
    APP_VERSION: asNonEmptyString(packageJson["version"]) ?? "0.0.0",
    APP_HOMEPAGE:
      asNonEmptyString(packageJson["homepage"]) ?? normalizedRepoUrl,
    APP_DESCRIPTION: asNonEmptyString(packageJson["description"]) ?? "",
    APP_AUTHOR_NAME: author.name,
    APP_AUTHOR_URL: author.url,
    APP_REPOSITORY_URL: normalizedRepoUrl,
    APP_REPOSITORY_NAME: repoNameFromUrl || pkgName,
    APP_LICENSE: asNonEmptyString(packageJson["license"]) ?? fallbackLicense,
  };
  return {
    ...base,
    ...overrides,
  };
}
function createAppDefines(options) {
  const meta = extractAppMeta(options.packageJson, options.overrides);
  const defines = {
    __APP_TITLE__: JSON.stringify(meta.APP_TITLE),
    __APP_VERSION__: JSON.stringify(meta.APP_VERSION),
    __APP_HOMEPAGE__: JSON.stringify(meta.APP_HOMEPAGE),
    __APP_DESCRIPTION__: JSON.stringify(meta.APP_DESCRIPTION),
    __APP_AUTHOR_NAME__: JSON.stringify(meta.APP_AUTHOR_NAME),
    __APP_AUTHOR_URL__: JSON.stringify(meta.APP_AUTHOR_URL),
    __APP_REPOSITORY_URL__: JSON.stringify(meta.APP_REPOSITORY_URL),
    __APP_REPOSITORY_NAME__: JSON.stringify(meta.APP_REPOSITORY_NAME),
    __APP_LICENSE__: JSON.stringify(meta.APP_LICENSE),
  };
  if (options.includeChangelog) {
    try {
      const releases = collectGitChangelog({
        cwd: options.cwd ?? process.cwd(),
        limit: options.changelogLimit ?? 120,
        includeUnreleased: options.includeUnreleased ?? true,
        includePrereleaseTags: options.includePrereleaseTags ?? true,
        strict: false,
      });
      const payload =
        options.changelogFormat === "flat"
          ? toFlatChangelogEntries(releases)
          : releases;
      defines["__APP_CHANGELOG__"] = JSON.stringify(payload);
    } catch {
      defines["__APP_CHANGELOG__"] = "[]";
    }
  }
  if (options.includeReadme) {
    try {
      let resolvedLinkBaseUrl = options.readmeLinkBaseUrl;
      if (
        resolvedLinkBaseUrl === undefined &&
        options.rewriteReadmeRelativeLinks &&
        meta.APP_REPOSITORY_URL
      ) {
        const branch =
          asNonEmptyString(options.readmeLinkBranch)?.replace(
            /^\/+|\/+$/g,
            "",
          ) ?? "prime";
        resolvedLinkBaseUrl = `${meta.APP_REPOSITORY_URL.replace(/\/+$/, "")}/blob/${branch}`;
      }
      const rendered = loadAndRenderAppReadme({
        cwd: options.cwd ?? process.cwd(),
        readmeFile: options.readmeFile,
        imageBaseUrl: options.readmeImageBaseUrl,
        linkBaseUrl: resolvedLinkBaseUrl,
      });
      defines["__APP_README_HTML__"] = JSON.stringify(rendered.html);
      defines["__APP_README_TOC__"] = JSON.stringify(rendered.toc);
    } catch {
      defines["__APP_README_HTML__"] = '""';
      defines["__APP_README_TOC__"] = "[]";
    }
  }
  return defines;
}
function normalizeUrlPrefix(raw) {
  const trimmed = raw?.trim() || "/README/img/";
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}
function readmeAssetsPlugin(options = {}) {
  const normalized =
    typeof options === "string" ? { rootDir: options } : options;
  const projectRoot = path3.resolve(normalized.rootDir ?? process.cwd());
  const imgDir = path3.resolve(projectRoot, "README", "img");
  const imgDirWithSep = `${imgDir}${path3.sep}`;
  const urlPrefix = normalizeUrlPrefix(normalized.urlPrefix);
  const bundlePrefix = urlPrefix.replace(/^\/+/, "");
  const registerMiddleware = (middlewares) => {
    middlewares.use((req, res, next) => {
      const reqUrl = (req.url ?? "").split("?")[0] ?? "";
      const idx = reqUrl.indexOf(urlPrefix);
      if (idx < 0) {
        next();
        return;
      }
      let relName;
      try {
        relName = decodeURIComponent(reqUrl.slice(idx + urlPrefix.length));
      } catch {
        next();
        return;
      }
      if (
        !relName ||
        relName.includes("..") ||
        relName.includes("/") ||
        relName.includes("\\") ||
        relName.includes("\x00")
      ) {
        next();
        return;
      }
      const fullPath = path3.resolve(imgDir, relName);
      if (!fullPath.startsWith(imgDirWithSep)) {
        next();
        return;
      }
      try {
        const lstat = lstatSync(fullPath);
        if (lstat.isSymbolicLink() || !lstat.isFile()) {
          next();
          return;
        }
        const mime =
          README_ASSET_MIME_TYPES[path3.extname(relName).toLowerCase()] ??
          "application/octet-stream";
        res.statusCode = 200;
        res.setHeader("Content-Type", mime);
        res.end(readFileSync2(fullPath));
      } catch {
        next();
      }
    });
  };
  return {
    name: "ankred-readme-assets",
    configureServer(server) {
      registerMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      registerMiddleware(server.middlewares);
    },
    generateBundle() {
      let entries = [];
      try {
        entries = readdirSync(imgDir);
      } catch {
        return;
      }
      for (const name of entries) {
        const fullPath = path3.join(imgDir, name);
        try {
          const lstat = lstatSync(fullPath);
          if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
          this.emitFile({
            type: "asset",
            fileName: `${bundlePrefix}${name}`,
            source: readFileSync2(fullPath),
          });
        } catch {}
      }
    },
  };
}
function escapeHtmlText(value) {
  return escapeHtml(value);
}
function appHtmlPlaceholdersPlugin(options) {
  const meta =
    options.meta ??
    (options.packageJson ? extractAppMeta(options.packageJson) : undefined);
  const table = {};
  if (meta) {
    table["APP_TITLE"] = meta.APP_TITLE;
    table["APP_VERSION"] = meta.APP_VERSION;
    table["APP_HOMEPAGE"] = meta.APP_HOMEPAGE;
    table["APP_DESCRIPTION"] = meta.APP_DESCRIPTION;
    table["APP_AUTHOR"] = meta.APP_AUTHOR_NAME;
    table["APP_AUTHOR_NAME"] = meta.APP_AUTHOR_NAME;
    table["APP_AUTHOR_URL"] = meta.APP_AUTHOR_URL;
    table["APP_URL"] = meta.APP_HOMEPAGE;
    table["APP_REPOSITORY_URL"] = meta.APP_REPOSITORY_URL;
    table["APP_REPOSITORY_NAME"] = meta.APP_REPOSITORY_NAME;
    table["APP_LICENSE"] = meta.APP_LICENSE;
  }
  if (options.replacements) {
    for (const [key, value] of Object.entries(options.replacements)) {
      table[key] = value;
    }
  }
  return {
    name: "ankred-app-html-placeholders",
    transformIndexHtml(html) {
      return html.replace(/\{([A-Z0-9_]+)\}/g, (match, key) => {
        if (!Object.prototype.hasOwnProperty.call(table, key)) {
          return match;
        }
        return escapeHtmlText(table[key] ?? "");
      });
    },
  };
}
function encodeLightningCssVersion(major, minor = 0, patch = 0) {
  return ((major & 255) << 16) | ((minor & 255) << 8) | (patch & 255);
}
var ANKRED_LIGHTNINGCSS_TARGETS = Object.freeze({
  chrome: encodeLightningCssVersion(105, 0),
  edge: encodeLightningCssVersion(105, 0),
  firefox: encodeLightningCssVersion(115, 0),
  safari: encodeLightningCssVersion(15, 4),
  ios_saf: encodeLightningCssVersion(15, 4),
});
function createStandardCssConfig(options = {}) {
  const targets = {
    ...ANKRED_LIGHTNINGCSS_TARGETS,
    ...options.targets,
  };
  return {
    transformer: "lightningcss",
    lightningcss: {
      targets,
      ...(options.errorRecovery !== undefined
        ? { errorRecovery: options.errorRecovery }
        : {}),
    },
  };
}
var UNUSED_BEERCSS_FONT_FACE_RE =
  /@font-face\s*\{[^{}]*font-family\s*:\s*["']?Material Symbols (?:Rounded|Sharp|Subset)["']?\s*;[^{}]*\}/gi;
var BEERCSS_JSDELIVR_FALLBACK_RE =
  /,\s*url\(\s*["']?https:\/\/cdn\.jsdelivr\.net\/[^)"']+["']?\s*\)(?:\s*format\(\s*["'][^"']*["']\s*\))?/gi;
var BEERCSS_CSS_PATH_RE =
  /\/node_modules\/beercss\/dist\/cdn\/beer(?:\.min)?\.css$/i;
function sanitizeBeerCssFonts(css) {
  return css
    .replace(UNUSED_BEERCSS_FONT_FACE_RE, "")
    .replace(BEERCSS_JSDELIVR_FALLBACK_RE, "");
}
function transformBeerCssModule(code, id) {
  const normalized = id.replaceAll("\\", "/").split("?")[0] ?? "";
  if (!BEERCSS_CSS_PATH_RE.test(normalized)) {
    return null;
  }
  const sanitized = sanitizeBeerCssFonts(code);
  if (sanitized === code) {
    return null;
  }
  return { code: sanitized, map: null };
}
function beerCssFontSanitizerPlugin() {
  return {
    name: "ankred-beercss-font-sanitizer",
    enforce: "pre",
    transform: transformBeerCssModule,
  };
}
function ankredCssPlugin(options = {}) {
  const standardCss = createStandardCssConfig(options);
  const enableBeerCssSanitizer = options.sanitizeBeerCss !== false;
  return {
    name: "ankred-lightningcss",
    enforce: "pre",
    config(userConfig) {
      const existingCss =
        userConfig["css"] && typeof userConfig["css"] === "object"
          ? userConfig["css"]
          : {};
      const existingBuild =
        userConfig["build"] && typeof userConfig["build"] === "object"
          ? userConfig["build"]
          : {};
      const cssPatch = {};
      if (existingCss["transformer"] === undefined) {
        cssPatch["transformer"] = standardCss.transformer;
      }
      if (existingCss["lightningcss"] === undefined) {
        cssPatch["lightningcss"] = standardCss.lightningcss;
      }
      const buildPatch = {};
      if (existingBuild["cssMinify"] === undefined) {
        buildPatch["cssMinify"] = "lightningcss";
      }
      return {
        css: cssPatch,
        build: buildPatch,
      };
    },
    ...(enableBeerCssSanitizer ? { transform: transformBeerCssModule } : {}),
  };
}
export {
  ANKRED_LIGHTNINGCSS_TARGETS,
  ankredCssPlugin,
  appHtmlPlaceholdersPlugin,
  beerCssFontSanitizerPlugin,
  createAppDefines,
  createStandardCssConfig,
  encodeLightningCssVersion,
  escapeHtmlText,
  extractAppMeta,
  normalizeRepositoryUrl2 as normalizeRepositoryUrl,
  readmeAssetsPlugin,
  sanitizeBeerCssFonts,
};
