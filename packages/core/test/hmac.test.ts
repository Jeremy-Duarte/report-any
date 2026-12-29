import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  hexToBytes,
  hmacSha256Hex,
  hmacSha256HexFallback,
  sha256Hex,
  sha256HexFallback,
  signWebhookPayload,
  timingSafeEqualBytes,
  timingSafeEqualHex,
  utf8Encode,
} from "../src/crypto/hmac.js";

const RFC4231_CASES = [
  {
    name: "RFC 4231 Test Case 1",
    key: () => hexToBytes("0b".repeat(20)),
    data: () => utf8Encode("Hi There"),
    expected: "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
  },
  {
    name: "RFC 4231 Test Case 2",
    key: () => utf8Encode("Jefe"),
    data: () => utf8Encode("what do ya want for nothing?"),
    expected: "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
  },
  {
    name: "RFC 4231 Test Case 3",
    key: () => hexToBytes("aa".repeat(20)),
    data: () => hexToBytes("dd".repeat(50)),
    expected: "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe",
  },
  {
    name: "RFC 4231 Test Case 6 (key > 64 bytes)",
    key: () => hexToBytes("aa".repeat(131)),
    data: () => utf8Encode("Test Using Larger Than Block-Size Key - Hash Key First"),
    expected: "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54",
  },
] as const;

const SHA256_VECTORS = [
  {
    label: "empty string",
    input: "",
    expected: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    label: "abc",
    input: "abc",
    expected: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  },
  {
    label: "55 bytes boundary",
    input: "a".repeat(55),
    expected: "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318",
  },
  {
    label: "56 bytes boundary (2 blocks)",
    input: "a".repeat(56),
    expected: "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a",
  },
  {
    label: "64 bytes exact block",
    input: "a".repeat(64),
    expected: "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb",
  },
] as const;

async function withSubtleDisabled(run: () => Promise<void>): Promise<void> {
  const originalDesc = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    writable: true,
    value: {
      getRandomValues: originalDesc?.value?.getRandomValues?.bind(originalDesc.value),
    },
  });
  try {
    await run();
  } finally {
    if (originalDesc) {
      Object.defineProperty(globalThis, "crypto", originalDesc);
    } else {
      delete (globalThis as { crypto?: unknown }).crypto;
    }
  }
}

describe("crypto/hmac (Web Crypto + pure TypeScript fallback)", () => {
  for (const tc of RFC4231_CASES) {
    it(`matches ${tc.name} on Web Crypto and pure TS fallback`, async () => {
      assert.equal(await hmacSha256Hex(tc.key(), tc.data()), tc.expected);
      assert.equal(hmacSha256HexFallback(tc.key(), tc.data()), tc.expected);
      await withSubtleDisabled(async () => {
        assert.equal(await hmacSha256Hex(tc.key(), tc.data()), tc.expected);
      });
    });
  }

  it("matches FIPS-180-4 SHA-256 vectors on Web Crypto and pure TS fallback", async () => {
    for (const vec of SHA256_VECTORS) {
      assert.equal(await sha256Hex(vec.input), vec.expected, `Web Crypto failed for ${vec.label}`);
      assert.equal(sha256HexFallback(vec.input), vec.expected, `Fallback failed for ${vec.label}`);
    }
    await withSubtleDisabled(async () => {
      for (const vec of SHA256_VECTORS) {
        assert.equal(
          await sha256Hex(vec.input),
          vec.expected,
          `Disabled-subtle path failed for ${vec.label}`,
        );
      }
    });
  });

  it("signs webhook payloads and compares hex/bytes in constant time", async () => {
    const sig = await signWebhookPayload(
      "whsec_test",
      1700000000,
      "550e8400-e29b-41d4-a716-446655440000",
      utf8Encode('{"ok":true}'),
    );
    const expectedDigest = await hmacSha256Hex(
      "whsec_test",
      '1700000000.550e8400-e29b-41d4-a716-446655440000.{"ok":true}',
    );
    assert.equal(sig, `v1=${expectedDigest}`);

    assert.equal(timingSafeEqualHex(expectedDigest, expectedDigest), true);
    assert.equal(timingSafeEqualHex(expectedDigest, expectedDigest.toUpperCase()), true);
    const flippedLast = expectedDigest.endsWith("0") ? "1" : "0";
    assert.equal(
      timingSafeEqualHex(expectedDigest, `${expectedDigest.slice(0, -1)}${flippedLast}`),
      false,
    );
    assert.equal(timingSafeEqualHex("abcd", "ab"), false);
    assert.equal(timingSafeEqualHex("", ""), false);

    assert.equal(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])), true);
    assert.equal(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])), false);
    assert.equal(timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])), false);
  });

  it("handles zero-length HMAC key consistently with RFC 2104 padding in both paths", async () => {
    const emptyKeySig = await hmacSha256Hex(new Uint8Array(0), "msg");
    const zeroBlockSig = await hmacSha256Hex(new Uint8Array(64), "msg");
    assert.equal(emptyKeySig, zeroBlockSig);

    const emptyFallback = hmacSha256HexFallback(new Uint8Array(0), "msg");
    assert.equal(emptyFallback, zeroBlockSig);
  });
});
