const textEncoder = new TextEncoder();
const HEX_RE = /^[0-9a-fA-F]*$/;

// FIPS-180-4 SHA-256 initial hash values and round constants.
const SHA256_H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const HMAC_BLOCK_SIZE = 64;

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256BytesFallback(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const len = data.byteLength;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data, 0);
  padded[len] = 0x80;

  const bitLen = len * 8;
  const highBits = Math.floor(bitLen / 0x100000000) >>> 0;
  const lowBits = bitLen >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = SHA256_H0[0] ?? 0;
  let h1 = SHA256_H0[1] ?? 0;
  let h2 = SHA256_H0[2] ?? 0;
  let h3 = SHA256_H0[3] ?? 0;
  let h4 = SHA256_H0[4] ?? 0;
  let h5 = SHA256_H0[5] ?? 0;
  let h6 = SHA256_H0[6] ?? 0;
  let h7 = SHA256_H0[7] ?? 0;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function hmacSha256BytesFallback(key: Uint8Array, message: Uint8Array): Uint8Array<ArrayBuffer> {
  const keyBlock = new Uint8Array(HMAC_BLOCK_SIZE);
  if (key.byteLength > HMAC_BLOCK_SIZE) {
    keyBlock.set(sha256BytesFallback(key), 0);
  } else {
    keyBlock.set(key, 0);
  }

  const inner = new Uint8Array(HMAC_BLOCK_SIZE + message.byteLength);
  const outer = new Uint8Array(HMAC_BLOCK_SIZE + 32);
  for (let i = 0; i < HMAC_BLOCK_SIZE; i += 1) {
    const kb = keyBlock[i] ?? 0;
    inner[i] = kb ^ 0x36;
    outer[i] = kb ^ 0x5c;
  }
  inner.set(message, HMAC_BLOCK_SIZE);
  outer.set(sha256BytesFallback(inner), HMAC_BLOCK_SIZE);
  return sha256BytesFallback(outer);
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export function utf8Encode(value: string): Uint8Array<ArrayBuffer> {
  const encoded = textEncoder.encode(value);
  return toArrayBufferView(encoded);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const byte = bytes[i] ?? 0;
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0 || !HEX_RE.test(hex)) {
    throw new Error("Invalid hex string");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.byteLength; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export function sha256HexFallback(input: string | Uint8Array): string {
  const data = typeof input === "string" ? utf8Encode(input) : toArrayBufferView(input);
  return bytesToHex(sha256BytesFallback(data));
}

export function hmacSha256HexFallback(
  secret: string | Uint8Array,
  message: string | Uint8Array,
): string {
  const rawKey = typeof secret === "string" ? utf8Encode(secret) : toArrayBufferView(secret);
  const data = typeof message === "string" ? utf8Encode(message) : toArrayBufferView(message);
  return bytesToHex(hmacSha256BytesFallback(rawKey, data));
}

function getSubtleCrypto(): SubtleCrypto | null {
  const subtle = globalThis.crypto?.subtle;
  return subtle && typeof subtle.digest === "function" && typeof subtle.importKey === "function"
    ? subtle
    : null;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === "string" ? utf8Encode(input) : toArrayBufferView(input);
  const subtle = getSubtleCrypto();

  if (subtle) {
    const digest = await subtle.digest("SHA-256", data);
    return bytesToHex(new Uint8Array(digest));
  }

  return bytesToHex(sha256BytesFallback(data));
}

export async function hmacSha256Hex(
  secret: string | Uint8Array,
  message: string | Uint8Array,
): Promise<string> {
  const rawKey = typeof secret === "string" ? utf8Encode(secret) : toArrayBufferView(secret);
  const data = typeof message === "string" ? utf8Encode(message) : toArrayBufferView(message);
  const subtle = getSubtleCrypto();

  if (subtle) {
    // Web Crypto rejects zero-length HMAC keys; RFC 2104 pads short keys with zero bytes to block size (64).
    const normalizedKey = rawKey.byteLength === 0 ? new Uint8Array(HMAC_BLOCK_SIZE) : rawKey;
    const cryptoKey = await subtle.importKey(
      "raw",
      normalizedKey,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await subtle.sign("HMAC", cryptoKey, data);
    return bytesToHex(new Uint8Array(sig));
  }

  return bytesToHex(hmacSha256BytesFallback(rawKey, data));
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) {
    return false;
  }
  if (!HEX_RE.test(a) || !HEX_RE.test(b)) {
    return false;
  }

  const bytesA = hexToBytes(a);
  const bytesB = hexToBytes(b);
  return timingSafeEqualBytes(bytesA, bytesB);
}

export async function signWebhookPayload(
  secret: string | Uint8Array,
  timestampSeconds: number,
  reportId: string,
  rawUtf8JsonBody: Uint8Array,
): Promise<string> {
  const prefix = utf8Encode(`${timestampSeconds}.${reportId}.`);
  const canonical = new Uint8Array(prefix.byteLength + rawUtf8JsonBody.byteLength);
  canonical.set(prefix, 0);
  canonical.set(rawUtf8JsonBody, prefix.byteLength);
  const digest = await hmacSha256Hex(secret, canonical);
  return `v1=${digest}`;
}
