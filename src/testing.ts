/**
 * 共通ユニットテスト支援ヘルパー (`@ankred/toolkit-dev/testing`)
 *
 * 一時ディレクトリの自動清掃、Svelte 5 `$state` Proxy 相当の `structuredClone` 検出モック、
 * Web `Storage` 準拠のメモリストレージ、外部通信を遮断する順序付き `fetch` モックを提供する。
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** 一時ディレクトリ追跡・自動清掃ヘルパー */
export interface TempDirTracker {
  /** 作成済みの一時ディレクトリ絶対パス一覧 */
  readonly dirs: string[];
  /** 指定接頭辞で一時ディレクトリを作成し、追跡対象に追加する */
  create(prefix?: string): string;
  /** 追跡中の全一時ディレクトリを再帰削除して空にする */
  cleanup(): void;
}

/**
 * 作成した一時ディレクトリを一括で削除できるトラッカーを生成する
 */
export function createTempDirTracker(): TempDirTracker {
  const dirs: string[] = [];
  return {
    get dirs(): string[] {
      return [...dirs];
    },
    create(prefix = "toolkit-dev-test-"): string {
      const dir = mkdtempSync(path.join(tmpdir(), prefix));
      dirs.push(dir);
      return dir;
    },
    cleanup(): void {
      while (dirs.length > 0) {
        const dir = dirs.pop();
        if (dir) {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    },
  };
}

/**
 * 一時ディレクトリを作成してコールバックを実行し、完了／例外時に必ず削除する
 */
export async function withTempDir<T>(
  prefix: string,
  fn: (dir: string) => T | Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Svelte 5 の `$state` Proxy と同様に、`structuredClone()` 実行時に `DataCloneError` を送出する
 * 再帰的 Proxy モックでオブジェクトをラップする
 *
 * ネストしたオブジェクトや配列へのアクセス時も Proxy を返すため、
 * `$state.snapshot()` 変換漏れを単体テストで確実に検出できる。
 */
export function createProxyTrapMock<T extends object>(target: T): T {
  const cache = new WeakMap<object, object>();

  const wrap = <V>(value: V): V => {
    if (typeof value !== "object" || value === null) {
      return value;
    }
    const existing = cache.get(value);
    if (existing) {
      return existing as V;
    }
    const proxy = new Proxy(value, {
      get(obj, prop, receiver) {
        const result = Reflect.get(obj, prop, receiver) as unknown;
        if (typeof result === "object" && result !== null) {
          return wrap(result);
        }
        return result;
      },
    });
    cache.set(value, proxy);
    return proxy;
  };

  return wrap(target);
}

/**
 * 値が `structuredClone()` で安全にクローン可能であることを検証する
 *
 * Proxy や関数等が含まれクローンに失敗した場合は、
 * `$state.snapshot()` の変換漏れを示唆する詳細エラーを送出する。
 */
export function assertStructuredCloneable<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `値が structuredClone 不可です（Svelte 5 $state Proxy 等の変換漏れを確認してください）: ${detail}`,
    );
  }
}

/**
 * Web `Storage` インターフェース準拠のインメモリストレージを生成する
 */
export function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length(): number {
      return map.size;
    },
    clear(): void {
      map.clear();
    },
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      if (index < 0 || index >= map.size) return null;
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      map.delete(key);
    },
    setItem(key: string, value: string): void {
      map.set(String(key), String(value));
    },
  };
}

/** `mockFetchSequence` の各ステップハンドラ型 */
export type FetchMockHandler = (
  input: string | URL | Request,
  init?: RequestInit,
) => Response | Promise<Response>;

/** 記録された `fetch` 呼び出し情報 */
export interface RecordedFetchCall {
  /** 呼び出し先 URL 文字列 */
  url: string;
  /** 呼び出し時の `RequestInit` */
  init?: RequestInit;
}

/** `mockFetchSequence` の戻り値ハンドル */
export interface MockFetchController {
  /** 差し替え用の `fetch` 互換関数 */
  fetch: typeof globalThis.fetch;
  /** これまでに記録された呼び出し一覧 */
  readonly calls: RecordedFetchCall[];
  /** すべてのハンドラが消費されたことを検証する */
  assertAllCalled(): void;
  /** `globalThis.fetch` を元の実装へ戻す */
  restore(): void;
}

function extractFetchInputUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.toString() : input.url;
}

/**
 * 外部通信を遮断し、指定した順序でレスポンスを返す `fetch` モックをセットする
 */
export function mockFetchSequence(
  handlers: readonly FetchMockHandler[],
): MockFetchController {
  const originalFetch = globalThis.fetch;
  const calls: RecordedFetchCall[] = [];
  let index = 0;

  const mockedFetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = extractFetchInputUrl(input);
    calls.push({ url, init });

    const handler = handlers[index];
    if (!handler) {
      throw new Error(
        `想定外の fetch 呼び出しを遮断しました (call #${index + 1}, url=${url})`,
      );
    }
    index++;
    return await handler(input, init);
  }) as typeof globalThis.fetch;

  globalThis.fetch = mockedFetch;

  return {
    fetch: mockedFetch,
    get calls(): RecordedFetchCall[] {
      return [...calls];
    },
    assertAllCalled(): void {
      if (index !== handlers.length) {
        throw new Error(
          `未消費の fetch モックハンドラが残っています (実行済み ${index} / 期待 ${handlers.length})`,
        );
      }
    },
    restore(): void {
      globalThis.fetch = originalFetch;
    },
  };
}

/** `installMockLocalStorage` の戻り値ハンドル */
export interface MockStorageController {
  /** 差し替えられたインメモリ `Storage` インスタンス */
  readonly storage: Storage;
  /** `globalThis.localStorage` を元の記述子へ正確に復元する */
  restore(): void;
}

/**
 * `globalThis.localStorage` をインメモリストレージへ差し替え、復元ハンドルを返す
 *
 * `beforeEach` / `afterEach` や `try` / `finally` で `restore()` を呼ぶことで、
 * 元のプロパティ記述子（未定義だった場合は削除）まで正確に元へ戻せる。
 */
export function installMockLocalStorage(
  initialEntries?: Readonly<Record<string, string>>,
): MockStorageController {
  const storage = createMemoryStorage();
  if (initialEntries) {
    for (const [key, value] of Object.entries(initialEntries)) {
      storage.setItem(key, value);
    }
  }

  const originalDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );

  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });

  return {
    storage,
    restore(): void {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, "localStorage", originalDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    },
  };
}

/** `svelte/compiler` の `compileModule` と構造的互換なコンパイラ関数型 */
export type SvelteModuleCompilerFn = (
  source: string,
  options: { filename?: string; generate?: "client" | "server" },
) => { js: { code: string } };

const SVELTE_RUNES_LOADER_GUARD_KEY = "__ankredSvelteRunesTestLoaderRegistered";

/**
 * Bun テスト実行時に `.svelte.ts` Runes モジュールを変換して読み込むローダーを登録する
 *
 * `toolkit-dev` 自身は `svelte` に依存しないため、利用側の `compileModule` を引数で受け取る。
 * グローバルフラグで二重登録を防ぐため、`bunfig.toml` の `preload` や各テストの `beforeAll` から安全に呼べる。
 */
export function registerSvelteRunesTestLoader(
  compileModule: SvelteModuleCompilerFn,
): void {
  const globalRecord = globalThis as Record<string, unknown>;
  if (globalRecord[SVELTE_RUNES_LOADER_GUARD_KEY]) {
    return;
  }
  globalRecord[SVELTE_RUNES_LOADER_GUARD_KEY] = true;

  const transpiler = new Bun.Transpiler({ loader: "ts" });
  Bun.plugin({
    name: "ankred-svelte-runes-test-loader",
    setup(build) {
      build.onLoad({ filter: /\.svelte\.ts$/ }, (args) => {
        const tsSource = readFileSync(args.path, "utf8");
        const jsSource = transpiler.transformSync(tsSource);
        const compiled = compileModule(jsSource, {
          filename: args.path,
          generate: "client",
        });
        return {
          contents: compiled.js.code,
          loader: "js",
        };
      });
    },
  });
}
