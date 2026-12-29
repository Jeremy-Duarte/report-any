const textEncoder = new TextEncoder();
const HEX_RE = /^[0-9a-fA-F]*$/;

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

  const nodeCrypto = await import("node:crypto");
  return nodeCrypto.createHash("sha256").update(data).digest("hex");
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
    const normalizedKey = rawKey.byteLength === 0 ? new Uint8Array(64) : rawKey;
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

  const nodeCrypto = await import("node:crypto");
  return nodeCrypto.createHmac("sha256", rawKey).update(data).digest("hex");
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
  let diff = 0;
  for (let i = 0; i < bytesA.byteLength; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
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
