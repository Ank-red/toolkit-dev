/**
 * 機密パス・秘密鍵マテリアル・認証トークン検出の単一正本モジュール
 *
 * `verifyManifests.ts`（追跡ファイル機密混入検査）および `files.ts`（リポジトリ構造一覧の機密自動除外）から共通参照する。
 */

import path from "node:path";

/** 無条件で除外・遮断する機密ファイル拡張子（小文字） */
export const FORBIDDEN_SECRET_EXTENSIONS: ReadonlySet<string> = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".age",
  ".kdbx",
  ".asc",
  ".gpg",
]);

/** セグメント単位で無条件除外・遮断する機密・保護ディレクトリ名（小文字） */
export const FORBIDDEN_SECRET_DIRS: ReadonlySet<string> = new Set([
  ".git",
  ".worktrees",
  ".wrangler",
  "secrets",
  "private",
  "credentials",
]);

/** 無条件で除外・遮断する機密ファイル名（小文字） */
export const FORBIDDEN_SECRET_BASENAMES: ReadonlySet<string> = new Set([
  ".envrc",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
]);

/** PEM / OpenSSH / age 等の秘密鍵マテリアル検出パターン */
export const PRIVATE_KEY_MATERIAL_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|AGE-SECRET-KEY-1[0-9A-Z]{50,}/;

/** 外部送信・リポジトリ混入を遮断すべき秘密トークン・認証情報の検出パターン一覧 */
export const SECRET_TOKEN_PATTERNS: ReadonlyArray<{
  readonly label: string;
  readonly pattern: RegExp;
}> = [
  {
    label: "秘密鍵ヘッダまたは age 秘密鍵",
    pattern: PRIVATE_KEY_MATERIAL_PATTERN,
  },
  {
    label: "age 秘密鍵プレフィックス (AGE-SECRET-KEY-)",
    pattern: /\bAGE-SECRET-KEY-1[0-9A-Za-z]{8,}/,
  },
  {
    label: "GitHub パーソナルアクセストークン (ghp_)",
    pattern: /\bghp_[A-Za-z0-9_]{8,}/,
  },
  {
    label: "GitHub OAuth トークン (gho_)",
    pattern: /\bgho_[A-Za-z0-9_]{8,}/,
  },
  {
    label: "GitHub Fine-grained トークン (github_pat_)",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{8,}/,
  },
  {
    label: "Slack Bot トークン (xoxb-)",
    pattern: /\bxoxb-[0-9A-Za-z]{4,}-[0-9A-Za-z-]+/,
  },
  {
    label: "Discord Webhook URL",
    pattern:
      /https?:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+/i,
  },
];

const ENV_OR_VARS_SECRET_RE =
  /^(?:\.env(?:\..+)?|.*\.env(?:\..+)?|\.dev\.vars(?:\..+)?)$/;
const ENV_TEMPLATE_SUFFIX_RE = /\.(?:example|sample|template)$/;

/** 文字列内に PEM / OpenSSH 形式秘密鍵ヘッダや age 秘密鍵が含まれるか判定する */
export function containsPrivateKeyMaterial(content: string): boolean {
  return PRIVATE_KEY_MATERIAL_PATTERN.test(content);
}

/** テキスト内に秘密鍵・認証トークン・追加指定の秘密値が含まれていれば、秘密値を含まない検出理由を返す */
export function findSecretMaterialReason(
  content: string,
  extraSecrets: readonly string[] = [],
): string | null {
  for (const rule of SECRET_TOKEN_PATTERNS) {
    if (rule.pattern.test(content)) {
      return rule.label;
    }
  }
  for (const secret of extraSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 6 && content.includes(trimmed)) {
      return "設定済みの秘密値（Webhook URL またはトークン本体）";
    }
  }
  return null;
}

/** 機密ファイル（`.env` / `.dev.vars` / 秘密鍵 / 機密ディレクトリ等）に該当するか判定する */
export function isForbiddenSecretPath(filePath: string): boolean {
  const segments = filePath
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== ".");
  if (segments.length === 0) return true;

  if (
    segments
      .slice(0, -1)
      .some((seg) => FORBIDDEN_SECRET_DIRS.has(seg.toLowerCase()))
  ) {
    return true;
  }

  const base = (segments[segments.length - 1] ?? "").toLowerCase();
  if (!base) return true;

  if (ENV_OR_VARS_SECRET_RE.test(base) && !ENV_TEMPLATE_SUFFIX_RE.test(base)) {
    return true;
  }

  return (
    FORBIDDEN_SECRET_BASENAMES.has(base) ||
    FORBIDDEN_SECRET_EXTENSIONS.has(path.extname(base)) ||
    base.includes("secret") ||
    base.includes("credential")
  );
}
