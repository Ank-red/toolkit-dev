import { describe, expect, test } from "bun:test";
import {
  base64ToBytes,
  base64UrlToBytes,
  bytesToBase64,
  bytesToBase64Url,
  constantTimeEqual,
  DEFAULT_PBKDF2_ITERATIONS,
  derivePbkdf2Bytes,
  derivePbkdf2Key,
  encryptAesGcm,
  decryptAesGcmBytes,
  decryptAesGcmText,
} from "../src/crypto.ts";

describe("crypto: Web Crypto ベースエンコード・比較・PBKDF2・AES-256-GCM", () => {
  test("Base64 / Base64URL が可逆変換できる", () => {
    const sample = new Uint8Array([0, 1, 2, 251, 252, 253, 254, 255]);
    const b64 = bytesToBase64(sample);
    expect(base64ToBytes(b64)).toEqual(sample);

    const b64u = bytesToBase64Url(sample);
    expect(b64u).not.toContain("+");
    expect(b64u).not.toContain("/");
    expect(b64u).not.toContain("=");
    expect(base64UrlToBytes(b64u)).toEqual(sample);
  });

  test("constantTimeEqual が一致・不一致・長さ違いを正しく判定する", () => {
    expect(constantTimeEqual("secret-token", "secret-token")).toBe(true);
    expect(constantTimeEqual("secret-token", "secret-tokeN")).toBe(false);
    expect(constantTimeEqual("short", "much-longer")).toBe(false);
    expect(
      constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])),
    ).toBe(true);
    expect(
      constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])),
    ).toBe(false);
  });

  test("PBKDF2 の既定反復回数が 210,000 であり、入力検証と導出再現性を満たす", async () => {
    expect(DEFAULT_PBKDF2_ITERATIONS).toBe(210_000);
    const salt = new Uint8Array(16).fill(7);

    const derivedA = await derivePbkdf2Bytes("passphrase", salt, {
      iterations: 1_000,
    });
    const derivedB = await derivePbkdf2Bytes("passphrase", salt, {
      iterations: 1_000,
    });
    expect(derivedA).toHaveLength(32);
    expect(derivedA).toEqual(derivedB);

    await expect(
      derivePbkdf2Key("pw", new Uint8Array([1, 2, 3]), { iterations: 1_000 }),
    ).rejects.toThrow(/8 バイト以上/);
    await expect(
      derivePbkdf2Key("pw", salt, { iterations: 0 }),
    ).rejects.toThrow(/正の整数/);
  });

  test("AES-256-GCM でパスワードおよび CryptoKey による暗号化・復号・改ざん検出ができる", async () => {
    const aad = new TextEncoder().encode("ankred-context");
    const encrypted = await encryptAesGcm("秘密のメッセージ", "strong-pw", {
      iterations: 1_000,
      additionalData: aad,
    });
    expect(encrypted.alg).toBe("A256GCM");
    expect(encrypted.salt).toBeDefined();
    expect(encrypted.iterations).toBe(1_000);

    const decrypted = await decryptAesGcmText(encrypted, "strong-pw", {
      additionalData: aad,
    });
    expect(decrypted).toBe("秘密のメッセージ");

    // 誤パスワード・AAD 不一致で復号失敗
    await expect(
      decryptAesGcmText(encrypted, "wrong-pw", { additionalData: aad }),
    ).rejects.toThrow();
    await expect(decryptAesGcmText(encrypted, "strong-pw")).rejects.toThrow();

    // CryptoKey 直接指定
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await derivePbkdf2Key("key-pw", salt, { iterations: 1_000 });
    const rawPayload = new Uint8Array([10, 20, 30, 40]);
    const encRaw = await encryptAesGcm(rawPayload, key);
    expect(encRaw.salt).toBeUndefined();
    expect(await decryptAesGcmBytes(encRaw, key)).toEqual(rawPayload);
  });
});
