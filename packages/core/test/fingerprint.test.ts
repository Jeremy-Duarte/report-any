import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeErrorFingerprint,
  normalizeErrorMessage,
  normalizeStackFileForFingerprint,
  normalizeStackFunctionName,
  sanitizeStackFile,
} from "../src/fingerprint.js";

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

  it("matches V8 and CDP frames across anonymous listeners, origins, and chunk hashes (F-05)", async () => {
    for (const anonFn of ["", "<anonymous>", "anonymous", "(anonymous)", "HTMLButtonElement.<anonymous>", "Object.<anonymous>", "async HTMLButtonElement.<anonymous>"]) {
      assert.equal(normalizeStackFunctionName(anonFn), "", `expected empty fn for "${anonFn}"`);
    }
    assert.equal(normalizeStackFunctionName("submitPayment"), "submitPayment");
    assert.equal(normalizeStackFunctionName("HTMLButtonElement.anonymousHandler"), "HTMLButtonElement.anonymousHandler");

    assert.equal(
      sanitizeStackFile("http://127.0.0.1:4173/assets/index-6zzcFvVx.js?v=1#top"),
      "/assets/index-6zzcFvVx.js",
    );
    assert.equal(
      normalizeStackFileForFingerprint("http://127.0.0.1:4173/assets/index-6zzcFvVx.js"),
      "/assets/index-<hash>.js",
    );
    assert.equal(
      normalizeStackFileForFingerprint("http://localhost:5173/assets/index-AbCd1234.js"),
      "/assets/index-<hash>.js",
    );
    assert.equal(
      normalizeStackFileForFingerprint("http://127.0.0.1:4173/_app/immutable/nodes/0.CsQTyJii.js"),
      "/_app/immutable/nodes/0.<hash>.js",
    );
    assert.equal(
      normalizeStackFileForFingerprint("http://127.0.0.1:4173/_app/immutable/nodes/0.XyZ98765.js"),
      "/_app/immutable/nodes/0.<hash>.js",
    );
    assert.equal(normalizeStackFileForFingerprint("src/checkout.ts"), "src/checkout.ts");
    assert.equal(normalizeStackFileForFingerprint("src/order-summary.tsx"), "src/order-summary.tsx");
    assert.equal(normalizeStackFileForFingerprint("src/app.controller.ts"), "src/app.controller.ts");

    const v8Fp = await computeErrorFingerprint({
      route: "/checkout",
      target_key: "runtime.error",
      error: {
        name: "TypeError",
        message: "Checkout failed for order 42",
        stack_frames: [
          {
            fn: "HTMLButtonElement.<anonymous>",
            file: "http://127.0.0.1:4173/assets/index-6zzcFvVx.js",
            line: 10,
            column: 15,
            in_app: true,
          },
        ],
      },
    });

    const cdpFp = await computeErrorFingerprint({
      route: "/checkout",
      target_key: "runtime.error",
      error: {
        name: "TypeError",
        message: "Checkout failed for order 99",
        stack_frames: [
          {
            file: "http://localhost:59999/assets/index-AbCd1234.js",
            line: 22,
            column: 7,
            in_app: true,
          },
        ],
      },
    });

    assert.equal(v8Fp, cdpFp);
  });
});
