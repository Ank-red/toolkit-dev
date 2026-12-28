import { describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  assertStructuredCloneable,
  createMemoryStorage,
  createProxyTrapMock,
  createTempDirTracker,
  installMockLocalStorage,
  mockFetchSequence,
  registerSvelteRunesTestLoader,
  withTempDir,
} from "../src/testing.ts";

describe("testing: 共通テスト支援ヘルパー", () => {
  test("createTempDirTracker / withTempDir が作成ディレクトリを確実に清掃する", async () => {
    const tracker = createTempDirTracker();
    const d1 = tracker.create("ank-t1-");
    const d2 = tracker.create("ank-t2-");
    writeFileSync(path.join(d1, "a.txt"), "ok", "utf8");
    expect(existsSync(d1)).toBe(true);
    expect(existsSync(d2)).toBe(true);
    expect(tracker.dirs).toHaveLength(2);
    tracker.cleanup();
    expect(existsSync(d1)).toBe(false);
    expect(existsSync(d2)).toBe(false);
    expect(tracker.dirs).toHaveLength(0);

    let capturedDir = "";
    await expect(
      withTempDir("ank-with-", (dir) => {
        capturedDir = dir;
        expect(existsSync(dir)).toBe(true);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(existsSync(capturedDir)).toBe(false);
  });

  test("createProxyTrapMock と assertStructuredCloneable で Proxy 変換漏れを検出できる", () => {
    const raw = { title: "Demo", nested: { tags: ["a", "b"] } };
    const proxyMock = createProxyTrapMock(raw);

    // トップレベル・ネスト双方で structuredClone が DataCloneError 相当で失敗する
    expect(() => assertStructuredCloneable(proxyMock)).toThrow(
      /structuredClone 不可/,
    );
    expect(() => assertStructuredCloneable(proxyMock.nested)).toThrow(
      /structuredClone 不可/,
    );

    // プレーンオブジェクトは通過し同値コピーを返す
    const cloned = assertStructuredCloneable(raw);
    expect(cloned).toEqual(raw);
    expect(cloned).not.toBe(raw);
  });

  test("createMemoryStorage が Web Storage API に準拠して動作する", () => {
    const storage = createMemoryStorage();
    expect(storage.length).toBe(0);
    expect(storage.getItem("missing")).toBeNull();
    expect(storage.key(0)).toBeNull();

    storage.setItem("alpha", "1");
    storage.setItem("beta", "2");
    expect(storage.length).toBe(2);
    expect(storage.getItem("alpha")).toBe("1");
    expect(storage.key(0)).toBe("alpha");
    expect(storage.key(1)).toBe("beta");
    expect(storage.key(-1)).toBeNull();
    expect(storage.key(99)).toBeNull();

    storage.removeItem("alpha");
    expect(storage.length).toBe(1);
    expect(storage.getItem("alpha")).toBeNull();

    storage.clear();
    expect(storage.length).toBe(0);
  });

  test("mockFetchSequence が順序通りにモック応答を返し、想定外呼び出しと未消費を検出する", async () => {
    const mock = mockFetchSequence([
      () => new Response(JSON.stringify({ step: 1 }), { status: 200 }),
      () => new Response("second", { status: 201 }),
    ]);

    try {
      const r1 = await fetch("https://example.test/one");
      expect(await r1.json()).toEqual({ step: 1 });
      expect(() => mock.assertAllCalled()).toThrow(/未消費/);

      const r2 = await fetch(new URL("https://example.test/two"), {
        method: "POST",
      });
      expect(r2.status).toBe(201);
      expect(await r2.text()).toBe("second");

      expect(mock.calls).toHaveLength(2);
      expect(mock.calls[0]?.url).toBe("https://example.test/one");
      expect(mock.calls[1]?.url).toBe("https://example.test/two");
      expect(() => mock.assertAllCalled()).not.toThrow();

      await expect(fetch("https://example.test/unexpected")).rejects.toThrow(
        /想定外の fetch 呼び出し/,
      );
    } finally {
      mock.restore();
    }
  });

  test("installMockLocalStorage が初期値投入と元の記述子復元を行う", () => {
    const hadOriginal = Object.prototype.hasOwnProperty.call(
      globalThis,
      "localStorage",
    );
    const originalRef = hadOriginal
      ? Object.getOwnPropertyDescriptor(globalThis, "localStorage")
      : undefined;

    const controller = installMockLocalStorage({ theme: "dark" });
    try {
      expect(globalThis.localStorage).toBe(controller.storage);
      expect(globalThis.localStorage.getItem("theme")).toBe("dark");
      globalThis.localStorage.setItem("lang", "ja");
      expect(controller.storage.getItem("lang")).toBe("ja");
    } finally {
      controller.restore();
    }

    if (hadOriginal) {
      expect(
        Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
      ).toEqual(originalRef);
    } else {
      expect(
        Object.prototype.hasOwnProperty.call(globalThis, "localStorage"),
      ).toBe(false);
    }
  });

  test("registerSvelteRunesTestLoader が二重登録されず登録可能である", () => {
    const calls: string[] = [];
    const compiler = (
      source: string,
      options: { filename?: string; generate?: "client" | "server" },
    ) => {
      calls.push(`${options.filename ?? ""}:${options.generate ?? ""}`);
      return { js: { code: source } };
    };
    registerSvelteRunesTestLoader(compiler);
    registerSvelteRunesTestLoader(compiler);
    expect(
      (globalThis as Record<string, unknown>)[
        "__ankredSvelteRunesTestLoaderRegistered"
      ],
    ).toBe(true);
  });
});
