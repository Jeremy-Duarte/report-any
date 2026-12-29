import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeErrorFingerprint, normalizeErrorMessage } from "../src/fingerprint.js";

describe("computeErrorFingerprint", () => {
  it("normalizes volatile UUIDs, numbers, ISO timestamps, hashes, and tokens", () => {
    const a = normalizeErrorMessage(
      "Order 550e8400-e29b-41d4-a716-446655440000 failed at 2026-12-28T10:20:30Z with code 502 hash abcdef0123456789abcdef",
    );
    const b = normalizeErrorMessage(
      "Order 01950f4c-2a6e-7c3d-9b1f-3a4b5c6d7e8f failed at 2026-12-29T23:59:59.123Z with code 504 hash 0123456789abcdef012345",
    );
    assert.equal(a, b);
  });

  it("produces identical SHA-256 fingerprints across different IDs and line/column numbers", async () => {
    const fp1 = await computeErrorFingerprint({
      route: "/orders/:orderId/pay",
      target_key: "checkout.pay_btn",
      error: {
        name: "NetworkError",
        message: "Request 12345 failed for 550e8400-e29b-41d4-a716-446655440000 at 2026-12-28T01:02:03Z",
        stack_frames: [
          { fn: "vendorWrap", file: "node_modules/lib/index.js", line: 10, column: 2, in_app: false },
          { fn: "submitPayment", file: "src/checkout.ts", line: 42, column: 8, in_app: true },
        ],
      },
    });

    const fp2 = await computeErrorFingerprint({
      route: "/orders/:orderId/pay",
      target_key: "checkout.pay_btn",
      error: {
        name: "NetworkError",
        message: "Request 99999 failed for 01950f4c-2a6e-7c3d-9b1f-3a4b5c6d7e8f at 2026-12-30T11:22:33.5Z",
        stack_frames: [
          { fn: "vendorWrap", file: "node_modules/lib/index.js", line: 99, column: 1, in_app: false },
          { fn: "submitPayment", file: "src/checkout.ts", line: 88, column: 17, in_app: true },
        ],
      },
    });

    assert.match(fp1, /^[a-f0-9]{64}$/);
    assert.equal(fp1, fp2);
  });

  it("changes fingerprint when route, target_key, error name, or top in-app frame differs", async () => {
    const base = {
      route: "/orders/:orderId/pay",
      target_key: "checkout.pay_btn",
      error: {
        name: "TypeError",
        message: "Cannot read property",
        stack_frames: [{ fn: "pay", file: "src/checkout.ts", in_app: true }],
      },
    };

    const baseFp = await computeErrorFingerprint(base);
    const diffRoute = await computeErrorFingerprint({ ...base, route: "/cart" });
    const diffTarget = await computeErrorFingerprint({ ...base, target_key: "cart.submit_btn" });
    const diffName = await computeErrorFingerprint({
      ...base,
      error: { ...base.error, name: "RangeError" },
    });
    const diffFrame = await computeErrorFingerprint({
      ...base,
      error: {
        ...base.error,
        stack_frames: [{ fn: "other", file: "src/checkout.ts", in_app: true }],
      },
    });

    assert.notEqual(baseFp, diffRoute);
    assert.notEqual(baseFp, diffTarget);
    assert.notEqual(baseFp, diffName);
    assert.notEqual(baseFp, diffFrame);
  });
});
