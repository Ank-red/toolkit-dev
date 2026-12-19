/**
 * Web Crypto / 標準 API ベース暗号・エンコードヘルパー (`@ankred/toolkit-dev/crypto`)
 *
 * Base64 / Base64URL 変換、定数時間比較、PBKDF2-HMAC-SHA-256 鍵導出、
 * AES-256-GCM 暗号化・復号を提供する。`Bun.` 非依存で Node.js / Workers / ブラウザ互換。
 */

/** PBKDF2-HMAC-SHA-256 の既定反復回数 */
export const DEFAULT_PBKDF2_ITERATIONS = 210_000;

/** AES-256-GCM の既定 IV バイト長（96 bit） */
export const AES_GCM_IV_LENGTH = 12;

/** PBKDF2 既定ソルトバイト長（128 bit） */
export const DEFAULT_PBKDF2_SALT_LENGTH = 16;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** PBKDF2 鍵導出オプション */
export interface Pbkdf2DeriveOptions {
  /** 反復回数（既定: `DEFAULT_PBKDF2_ITERATIONS` = 210,000） */
  iterations?: number;
  /** 出力鍵長（ビット、既定: 256） */
  lengthBits?: 128 | 192 | 256;
}

/** AES-256-GCM 暗号化結果ペイロード（Base64URL エンコード文字列） */
export interface AesGcmEncryptedPayload {
  /** 使用したアルゴリズム識別子 */
  alg: "A256GCM";
  /** 初期化ベクトル（Base64URL） */
  iv: string;
  /** 認証タグを含む暗号文（Base64URL） */
  ciphertext: string;
  /** 任意のソルト（パスワード由来鍵使用時のみ Base64URL） */
  salt?: string;
  /** PBKDF2 反復回数（パスワード由来鍵使用時のみ） */
  iterations?: number;
}

/** AES-256-GCM 暗号化・復号オプション */
export interface AesGcmOptions {
  /** 追加認証データ（AAD） */
  additionalData?: Uint8Array;
  /** パスワード由来鍵を使用する場合の PBKDF2 反復回数 */
  iterations?: number;
}

function getWebCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error("この実行環境では Web Crypto API が利用できません");
  }
  return c;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** バイト列を標準 Base64 文字列へエンコードする */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/** 標準 Base64 文字列をバイト列へデコードする */
export function base64ToBytes(base64: string): Uint8Array {
  const normalized = base64.trim();
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** バイト列を Base64URL（パディングなし）文字列へエンコードする */
export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/** Base64URL 文字列をバイト列へデコードする */
export function base64UrlToBytes(base64Url: string): Uint8Array {
  const normalized = base64Url.trim().replace(/-/g, "+").replace(/_/g, "/");
  const paddingLen = (4 - (normalized.length % 4)) % 4;
  return base64ToBytes(`${normalized}${"=".repeat(paddingLen)}`);
}

/**
 * 2 つの文字列またはバイト列を定数時間（タイミング攻撃耐性）で比較する
 */
export function constantTimeEqual(
  a: string | Uint8Array,
  b: string | Uint8Array,
): boolean {
  const left = typeof a === "string" ? textEncoder.encode(a) : a;
  const right = typeof b === "string" ? textEncoder.encode(b) : b;
  const maxLen = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

/**
 * PBKDF2-HMAC-SHA-256 を用いてパスワードとソルトから AES-GCM 用の `CryptoKey` を導出する
 */
export async function derivePbkdf2Key(
  password: string,
  salt: Uint8Array,
  options: Pbkdf2DeriveOptions = {},
): Promise<CryptoKey> {
  const cryptoApi = getWebCrypto();
  const iterations = options.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  const lengthBits = options.lengthBits ?? 256;

  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new Error(
      `PBKDF2 反復回数は正の整数で指定してください: ${iterations}`,
    );
  }
  if (salt.byteLength < 8) {
    throw new Error("PBKDF2 ソルトは 8 バイト以上で指定してください");
  }

  const baseKey = await cryptoApi.subtle.importKey(
    "raw",
    toArrayBuffer(textEncoder.encode(password)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );

  return cryptoApi.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      iterations,
    },
    baseKey,
    { name: "AES-GCM", length: lengthBits },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * PBKDF2-HMAC-SHA-256 を用いてパスワードから生のバイト列を導出する
 */
export async function derivePbkdf2Bytes(
  password: string,
  salt: Uint8Array,
  options: Pbkdf2DeriveOptions = {},
): Promise<Uint8Array> {
  const cryptoApi = getWebCrypto();
  const iterations = options.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  const lengthBits = options.lengthBits ?? 256;

  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new Error(
      `PBKDF2 反復回数は正の整数で指定してください: ${iterations}`,
    );
  }
  if (salt.byteLength < 8) {
    throw new Error("PBKDF2 ソルトは 8 バイト以上で指定してください");
  }

  const baseKey = await cryptoApi.subtle.importKey(
    "raw",
    toArrayBuffer(textEncoder.encode(password)),
    "PBKDF2",
    false,
    ["deriveBits"],
  );

  const bits = await cryptoApi.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      iterations,
    },
    baseKey,
    lengthBits,
  );
  return new Uint8Array(bits);
}

/**
 * AES-256-GCM で文字列またはバイト列を暗号化する
 *
 * `keyOrPassword` に文字列を渡すとランダムソルト＋PBKDF2-HMAC-SHA-256 で鍵を導出する。
 */
export async function encryptAesGcm(
  plaintext: string | Uint8Array,
  keyOrPassword: CryptoKey | string,
  options: AesGcmOptions = {},
): Promise<AesGcmEncryptedPayload> {
  const cryptoApi = getWebCrypto();
  const plainBytes =
    typeof plaintext === "string" ? textEncoder.encode(plaintext) : plaintext;
  const iv = cryptoApi.getRandomValues(new Uint8Array(AES_GCM_IV_LENGTH));

  let key: CryptoKey;
  let salt: Uint8Array | undefined;
  let iterations: number | undefined;

  if (typeof keyOrPassword === "string") {
    salt = cryptoApi.getRandomValues(
      new Uint8Array(DEFAULT_PBKDF2_SALT_LENGTH),
    );
    iterations = options.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
    key = await derivePbkdf2Key(keyOrPassword, salt, {
      iterations,
      lengthBits: 256,
    });
  } else {
    key = keyOrPassword;
  }

  const params: {
    name: "AES-GCM";
    iv: ArrayBuffer;
    additionalData?: ArrayBuffer;
  } = {
    name: "AES-GCM",
    iv: toArrayBuffer(iv),
  };
  if (options.additionalData) {
    params.additionalData = toArrayBuffer(options.additionalData);
  }

  const encrypted = await cryptoApi.subtle.encrypt(
    params,
    key,
    toArrayBuffer(plainBytes),
  );

  const payload: AesGcmEncryptedPayload = {
    alg: "A256GCM",
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(encrypted)),
  };
  if (salt && iterations !== undefined) {
    payload.salt = bytesToBase64Url(salt);
    payload.iterations = iterations;
  }
  return payload;
}

/**
 * AES-256-GCM ペイロードを復号してバイト列を返す
 */
export async function decryptAesGcmBytes(
  payload: AesGcmEncryptedPayload,
  keyOrPassword: CryptoKey | string,
  options: AesGcmOptions = {},
): Promise<Uint8Array> {
  if (payload.alg !== "A256GCM") {
    throw new Error(`未対応の暗号アルゴリズムです: ${String(payload.alg)}`);
  }

  const cryptoApi = getWebCrypto();
  const iv = base64UrlToBytes(payload.iv);
  const ciphertext = base64UrlToBytes(payload.ciphertext);

  let key: CryptoKey;
  if (typeof keyOrPassword === "string") {
    if (!payload.salt) {
      throw new Error("パスワード復号には payload.salt が必要です");
    }
    const salt = base64UrlToBytes(payload.salt);
    const iterations =
      payload.iterations ?? options.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
    key = await derivePbkdf2Key(keyOrPassword, salt, {
      iterations,
      lengthBits: 256,
    });
  } else {
    key = keyOrPassword;
  }

  const params: {
    name: "AES-GCM";
    iv: ArrayBuffer;
    additionalData?: ArrayBuffer;
  } = {
    name: "AES-GCM",
    iv: toArrayBuffer(iv),
  };
  if (options.additionalData) {
    params.additionalData = toArrayBuffer(options.additionalData);
  }

  const decrypted = await cryptoApi.subtle.decrypt(
    params,
    key,
    toArrayBuffer(ciphertext),
  );
  return new Uint8Array(decrypted);
}

/**
 * AES-256-GCM ペイロードを復号して UTF-8 文字列を返す
 */
export async function decryptAesGcmText(
  payload: AesGcmEncryptedPayload,
  keyOrPassword: CryptoKey | string,
  options: AesGcmOptions = {},
): Promise<string> {
  const bytes = await decryptAesGcmBytes(payload, keyOrPassword, options);
  return textDecoder.decode(bytes);
}
