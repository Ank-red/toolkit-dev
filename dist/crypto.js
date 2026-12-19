// src/crypto.ts
var DEFAULT_PBKDF2_ITERATIONS = 210000;
var AES_GCM_IV_LENGTH = 12;
var DEFAULT_PBKDF2_SALT_LENGTH = 16;
var textEncoder = new TextEncoder();
var textDecoder = new TextDecoder();
function getWebCrypto() {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error("この実行環境では Web Crypto API が利用できません");
  }
  return c;
}
function toArrayBuffer(bytes) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 32768;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}
function base64ToBytes(base64) {
  const normalized = base64.trim();
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
function base64UrlToBytes(base64Url) {
  const normalized = base64Url.trim().replace(/-/g, "+").replace(/_/g, "/");
  const paddingLen = (4 - (normalized.length % 4)) % 4;
  return base64ToBytes(`${normalized}${"=".repeat(paddingLen)}`);
}
function constantTimeEqual(a, b) {
  const left = typeof a === "string" ? textEncoder.encode(a) : a;
  const right = typeof b === "string" ? textEncoder.encode(b) : b;
  const maxLen = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}
async function derivePbkdf2Key(password, salt, options = {}) {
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
async function derivePbkdf2Bytes(password, salt, options = {}) {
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
async function encryptAesGcm(plaintext, keyOrPassword, options = {}) {
  const cryptoApi = getWebCrypto();
  const plainBytes =
    typeof plaintext === "string" ? textEncoder.encode(plaintext) : plaintext;
  const iv = cryptoApi.getRandomValues(new Uint8Array(AES_GCM_IV_LENGTH));
  let key;
  let salt;
  let iterations;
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
  const params = {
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
  const payload = {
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
async function decryptAesGcmBytes(payload, keyOrPassword, options = {}) {
  if (payload.alg !== "A256GCM") {
    throw new Error(`未対応の暗号アルゴリズムです: ${String(payload.alg)}`);
  }
  const cryptoApi = getWebCrypto();
  const iv = base64UrlToBytes(payload.iv);
  const ciphertext = base64UrlToBytes(payload.ciphertext);
  let key;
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
  const params = {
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
async function decryptAesGcmText(payload, keyOrPassword, options = {}) {
  const bytes = await decryptAesGcmBytes(payload, keyOrPassword, options);
  return textDecoder.decode(bytes);
}
export {
  AES_GCM_IV_LENGTH,
  DEFAULT_PBKDF2_ITERATIONS,
  DEFAULT_PBKDF2_SALT_LENGTH,
  base64ToBytes,
  base64UrlToBytes,
  bytesToBase64,
  bytesToBase64Url,
  constantTimeEqual,
  decryptAesGcmBytes,
  decryptAesGcmText,
  derivePbkdf2Bytes,
  derivePbkdf2Key,
  encryptAesGcm,
};
