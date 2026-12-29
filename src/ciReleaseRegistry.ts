/** CI リリース向け外部レジストリ（npm / crates.io）検証・公開ハンドラ */

import { readFileSync } from "node:fs";
import type { CommandRunner, RegistryFetcher } from "./processRunner.ts";
import { runCheckedCommand } from "./processRunner.ts";
import { parseSemver } from "./semver.ts";
import type { DetectedVersionTargets } from "./versionFiles.ts";

/** Crates.io API 照会時に送信する User-Agent */
const CRATES_USER_AGENT =
  "ankred-toolkit-dev-ci-release (+https://github.com/Ank-red/toolkit-dev)";

/** 公開ハンドラの入力コンテキスト */
export interface RegistryPublishContext {
  /** 対象リポジトリのルートディレクトリ */
  cwd: string;
  /** 環境変数マップ */
  env: Record<string, string | undefined>;
  /** 検出済みのバージョン管理対象ファイル情報 */
  targets: DetectedVersionTargets;
  /** 安定版として検証済みのバージョン文字列 */
  version: string;
  /** LTS ブランチ公開時のメジャー番号（非 LTS は `null`） */
  ltsMajor?: number | null;
  /** 外部コマンドを実行せずログ出力のみ行うか */
  dryRun: boolean;
  /** 外部コマンド実行関数 */
  runner: CommandRunner;
  /** レジストリ HTTP 照会関数 */
  fetchRegistry: RegistryFetcher;
}

/** 単一レジストリの公開実行結果 */
export interface RegistryPublishOutcome {
  /** 当該レジストリへの公開処理を実行したか */
  published: boolean;
  /** 後続ステップ（OIDC 等）へ公開を引き渡す必要があるか */
  shouldPublishExternally: boolean;
}

/** レジストリ公開戦略インターフェース */
export interface RegistryPublisher {
  /** レジストリ識別子 */
  readonly id: "npm" | "crates";
  /** 指定バージョンが公開済みかどうかを照会する */
  isPublished(
    name: string,
    version: string,
    fetchRegistry: RegistryFetcher,
  ): Promise<boolean>;
  /** 未公開かつ条件を満たす場合に公開処理を実行する */
  publish(ctx: RegistryPublishContext): Promise<RegistryPublishOutcome>;
}

/**
 * バージョン文字列が安定版（プレリリース識別子を含まない `MAJOR.MINOR.PATCH`）であることを検証する
 *
 * プレリリース版または不正な SemVer の場合は例外を送出する（多層防御の第 3・第 4 防衛線）。
 */
export function assertStableVersion(version: string): string {
  const normalized = version.trim().replace(/^v/, "");
  const parsed = parseSemver(normalized);
  if (parsed.preTag !== null) {
    throw new Error(
      `プレリリース版 (${version.trim()}) は正式版レジストリ（npm / crates.io）へ公開できません。安定版（MAJOR.MINOR.PATCH）へ昇格してから実行してください。`,
    );
  }
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

/** Npm レジストリに指定パッケージの指定バージョンが公開済みかを照会する */
export async function isNpmVersionPublished(
  packageName: string,
  version: string,
  fetchRegistry: RegistryFetcher,
): Promise<boolean> {
  const encodedName = encodeURIComponent(packageName).replace(/^%40/, "@");
  const url = `https://registry.npmjs.org/${encodedName}`;
  const res = await fetchRegistry(url, {
    headers: { Accept: "application/vnd.npm.install-v1+json" },
  });
  if (res.status === 404) return false;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(
      `npm レジストリ照会に失敗しました (${packageName}: HTTP ${res.status})`,
    );
  }
  const data = (await res.json()) as {
    versions?: Record<string, unknown>;
  } | null;
  return Boolean(
    data &&
    typeof data === "object" &&
    data.versions &&
    Object.hasOwn(data.versions, version),
  );
}

/** Crates.io レジストリに指定クレートの指定バージョンが公開済みかを照会する */
export async function isCratesVersionPublished(
  crateName: string,
  version: string,
  fetchRegistry: RegistryFetcher,
): Promise<boolean> {
  const url = `https://crates.io/api/v1/crates/${encodeURIComponent(crateName)}`;
  const res = await fetchRegistry(url, {
    headers: { "User-Agent": CRATES_USER_AGENT },
  });
  if (res.status === 404) return false;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(
      `crates.io レジストリ照会に失敗しました (${crateName}: HTTP ${res.status})`,
    );
  }
  const data = (await res.json()) as {
    versions?: Array<{ num?: unknown }>;
  } | null;
  if (!data || !Array.isArray(data.versions)) return false;
  return data.versions.some((entry) => entry?.num === version);
}

function readPackageJsonMeta(packageJsonPath: string): {
  name: string | null;
  isPrivate: boolean;
} {
  const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
    name?: unknown;
    private?: unknown;
  };
  return {
    name:
      typeof pkg.name === "string" && pkg.name.trim().length > 0
        ? pkg.name.trim()
        : null,
    isPrivate: pkg.private === true,
  };
}

/** Npm レジストリ公開ハンドラ */
const npmPublisher: RegistryPublisher = {
  id: "npm",
  isPublished: isNpmVersionPublished,
  async publish(ctx: RegistryPublishContext): Promise<RegistryPublishOutcome> {
    const stableVersion = assertStableVersion(ctx.version);
    if (!ctx.targets.packageJsonPath) {
      throw new Error("--npm の実行には package.json が必要です");
    }
    const pkgMeta = readPackageJsonMeta(ctx.targets.packageJsonPath);
    if (pkgMeta.isPrivate) {
      console.log(
        `[ci-release] package.json が "private": true のため npm 公開をスキップします。`,
      );
      return { published: false, shouldPublishExternally: false };
    }
    if (!pkgMeta.name) {
      throw new Error("package.json の name フィールドが未設定です");
    }
    const alreadyPublished = await isNpmVersionPublished(
      pkgMeta.name,
      stableVersion,
      ctx.fetchRegistry,
    );
    if (alreadyPublished) {
      console.log(
        `[ci-release] npm に ${pkgMeta.name}@${stableVersion} は公開済みのためスキップします。`,
      );
      return { published: false, shouldPublishExternally: false };
    }
    const publishArgs =
      ctx.ltsMajor != null
        ? [
            "npm",
            "publish",
            "--access",
            "public",
            "--tag",
            `lts-v${ctx.ltsMajor}`,
          ]
        : ["npm", "publish", "--access", "public"];
    if (ctx.dryRun) {
      console.log(
        `[ci-release][dry-run] ${publishArgs.join(" ")} (${pkgMeta.name}@${stableVersion})`,
      );
      return { published: false, shouldPublishExternally: false };
    }
    runCheckedCommand(
      ctx.runner,
      publishArgs,
      { cwd: ctx.cwd, env: ctx.env },
      `npm publish (${pkgMeta.name}@${stableVersion})`,
    );
    console.log(
      `[ci-release] npm へ ${pkgMeta.name}@${stableVersion} を公開しました。`,
    );
    return { published: true, shouldPublishExternally: false };
  },
};

/** Crates.io レジストリ公開ハンドラ */
const cratesPublisher: RegistryPublisher = {
  id: "crates",
  isPublished: isCratesVersionPublished,
  async publish(ctx: RegistryPublishContext): Promise<RegistryPublishOutcome> {
    const stableVersion = assertStableVersion(ctx.version);
    if (
      !ctx.targets.cargoTomlPath ||
      !ctx.targets.crateName ||
      !ctx.targets.cargoDir
    ) {
      throw new Error(
        "--crates の実行には Cargo.toml の [package] name が必要です",
      );
    }
    const alreadyPublished = await isCratesVersionPublished(
      ctx.targets.crateName,
      stableVersion,
      ctx.fetchRegistry,
    );
    if (alreadyPublished) {
      console.log(
        `[ci-release] crates.io に ${ctx.targets.crateName} v${stableVersion} は公開済みのためスキップします。`,
      );
      return { published: false, shouldPublishExternally: false };
    }
    if (ctx.env["CARGO_REGISTRY_TOKEN"]) {
      if (ctx.dryRun) {
        console.log(
          `[ci-release][dry-run] cargo publish (${ctx.targets.crateName} v${stableVersion})`,
        );
        return { published: false, shouldPublishExternally: false };
      }
      runCheckedCommand(
        ctx.runner,
        ["cargo", "publish"],
        { cwd: ctx.targets.cargoDir, env: ctx.env },
        `cargo publish (${ctx.targets.crateName} v${stableVersion})`,
      );
      console.log(
        `[ci-release] crates.io へ ${ctx.targets.crateName} v${stableVersion} を公開しました。`,
      );
      return { published: true, shouldPublishExternally: false };
    }
    // GitHub Actions の次ステップ（rust-lang/crates-io-auth-action）へ公開必要フラグを引き渡す
    console.log(
      `[ci-release] crates.io への公開が必要です (${ctx.targets.crateName} v${stableVersion})。should_publish_crates=true を出力します。`,
    );
    return { published: false, shouldPublishExternally: true };
  },
};

/** サポート対象レジストリ公開ハンドラマップ */
export const REGISTRY_PUBLISHERS: Readonly<
  Record<RegistryPublisher["id"], RegistryPublisher>
> = {
  npm: npmPublisher,
  crates: cratesPublisher,
};

/** Crates.io 専用公開ステップ（OIDC トークン発行直後の呼び出し用）を実行する */
export async function executePublishCratesOnly(
  ctx: RegistryPublishContext,
): Promise<{ skipped: boolean; reason?: string; published: boolean }> {
  const stableVersion = assertStableVersion(ctx.version);
  if (
    !ctx.targets.cargoTomlPath ||
    !ctx.targets.crateName ||
    !ctx.targets.cargoDir
  ) {
    throw new Error(
      "--publish-crates-only には Cargo.toml の [package] name が必要です",
    );
  }
  const alreadyPublished = await isCratesVersionPublished(
    ctx.targets.crateName,
    stableVersion,
    ctx.fetchRegistry,
  );
  if (alreadyPublished) {
    console.log(
      `[ci-release] crates.io に ${ctx.targets.crateName} v${stableVersion} は公開済みのためスキップします。`,
    );
    return { skipped: true, reason: "crates.io に公開済み", published: false };
  }
  if (ctx.dryRun) {
    console.log(
      `[ci-release][dry-run] cargo publish (${ctx.targets.crateName} v${stableVersion})`,
    );
    return { skipped: false, published: false };
  }
  runCheckedCommand(
    ctx.runner,
    ["cargo", "publish"],
    { cwd: ctx.targets.cargoDir, env: ctx.env },
    "cargo publish",
  );
  console.log(
    `[ci-release] crates.io へ ${ctx.targets.crateName} v${stableVersion} を公開しました。`,
  );
  return { skipped: false, published: true };
}
