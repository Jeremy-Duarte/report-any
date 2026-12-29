import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  hexToBytes,
  hmacSha256Hex,
  sha256Hex,
  signWebhookPayload,
  timingSafeEqualHex,
  utf8Encode,
} from "../src/crypto/hmac.js";

describe("crypto/hmac (RFC 4231 official vectors)", () => {
  it("matches RFC 4231 Test Case 1", async () => {
    const key = hexToBytes("0b".repeat(20));
    const data = utf8Encode("Hi There");
    const digest = await hmacSha256Hex(key, data);
    assert.equal(digest, "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
  });

  it("matches RFC 4231 Test Case 2", async () => {
    const key = utf8Encode("Jefe");
    const data = utf8Encode("what do ya want for nothing?");
    const digest = await hmacSha256Hex(key, data);
    assert.equal(digest, "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  });

  it("matches RFC 4231 Test Case 3", async () => {
    const key = hexToBytes("aa".repeat(20));
    const data = hexToBytes("dd".repeat(50));
    const digest = await hmacSha256Hex(key, data);
    assert.equal(digest, "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe");
  });

  it("computes SHA-256, signs webhook payloads, and compares hex in constant time", async () => {
    const sha = await sha256Hex("abc");
    assert.equal(sha, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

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
    assert.equal(timingSafeEqualHex(expectedDigest, `${expectedDigest.slice(0, -1)}${flippedLast}`), false);
    assert.equal(timingSafeEqualHex("abcd", "ab"), false);
    assert.equal(timingSafeEqualHex("", ""), false);
  });

  it("handles zero-length HMAC key consistently with RFC 2104 padding", async () => {
    const emptyKeySig = await hmacSha256Hex(new Uint8Array(0), "msg");
    const zeroBlockSig = await hmacSha256Hex(new Uint8Array(64), "msg");
    assert.equal(emptyKeySig, zeroBlockSig);
  });
});
