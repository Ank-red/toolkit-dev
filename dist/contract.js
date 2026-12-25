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
export {
  IssueCollector,
  brand,
  buildErrorCode,
  createIssue,
  err,
  mapResult,
  ok,
  unwrapOr,
};
