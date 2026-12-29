import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runCli } from "../src/bin.js";
import { createMemoryIo, loadExampleJson, withTempDir, writeJson } from "./test-helpers.js";

async function buildSampleReport() {
  const report = await loadExampleJson("valid-full.v1.json");
  report.breadcrumbs = [
    {
      seq: 1,
      ts: "2026-12-28T21:30:40.000Z",
      type: "navigation",
      action: "route.change",
      target_key: "route.checkout",
      target_source: "route",
      route: "/orders/:orderId/pay",
    },
    {
      seq: 2,
      ts: "2026-12-28T21:30:41.000Z",
      type: "ui",
      action: "input.interacted",
      target_key: "auth.email",
      target_source: "data-ra-key",
    },
    {
      seq: 3,
      ts: "2026-12-28T21:30:42.000Z",
      type: "ui",
      action: "input.interacted",
      target_key: "billing_phone",
      target_source: "name",
    },
    {
      seq: 4,
      ts: "2026-12-28T21:30:43.000Z",
      type: "ui",
      action: "click",
      target_key: "submit-order",
      target_source: "id",
    },
    {
      seq: 5,
      ts: "2026-12-28T21:30:44.000Z",
      type: "ui",
      action: "click",
      target_key: "unkeyed.button",
      target_source: "anonymous",
    },
  ];
  return report;
}

describe("report-any export-test", () => {
  it("exports Playwright and Cypress specs with locator priority, synthetic fixtures, and headers", async () => {
    await withTempDir(async (dir) => {
      const reportPath = join(dir, "report.json");
      await writeJson(reportPath, await buildSampleReport());

      const pwOutPath = join(dir, "repro.spec.ts");
      const pwMem = createMemoryIo(dir);
      const pwCode = await runCli(
        [
          "export-test",
          reportPath,
          "--framework",
          "playwright",
          "--base-url",
          "http://127.0.0.1:4173",
          "--route-params",
          "orderId=42",
          "--fixtures",
          '{"billing_phone":"0001112222"}',
          "--mode",
          "repro",
          "--out",
          pwOutPath,
        ],
        pwMem.io,
      );
      assert.equal(pwCode, 0, pwMem.getStderr());
      const pwText = await readFile(pwOutPath, "utf8");
      assert.ok(pwText.includes("report_id: 01950f4c-2a6e-7c3d-9b1f-3a4b5c6d7e8f"));
      assert.ok(pwText.includes("error_fingerprint: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"));
      assert.ok(pwText.includes("ticket_ref: Jeremy-Duarte/report-any#1"));
      assert.ok(pwText.includes("http://127.0.0.1:4173/orders/42/pay"));
      assert.ok(pwText.includes('[data-ra-key="auth.email"]'));
      assert.ok(pwText.includes("qa+user@example.invalid"));
      assert.ok(pwText.includes('[name="billing_phone"]'));
      assert.ok(pwText.includes("0001112222"));
      assert.ok(pwText.includes("#submit-order"));
      assert.ok(pwText.includes("// TODO:"));

      const cyMem = createMemoryIo(dir);
      const cyCode = await runCli(
        [
          "export-test",
          reportPath,
          "--framework",
          "cypress",
          "--base-url",
          "http://127.0.0.1:4173",
          "--route-params",
          "orderId=77",
        ],
        cyMem.io,
      );
      assert.equal(cyCode, 0, cyMem.getStderr());
      const cyText = cyMem.getStdout();
      assert.ok(cyText.includes("cy.visit('http://127.0.0.1:4173/orders/77/pay')"));
      assert.ok(cyText.includes("cy.get('[data-ra-key=\"auth.email\"]').clear().type('qa+user@example.invalid')"));
      assert.ok(cyText.includes("cy.get('[name=\"billing_phone\"]')"));
      assert.ok(cyText.includes("cy.get('#submit-order').click()"));
      assert.ok(cyText.includes("// TODO:"));
    });
  });

  it("fails with exit 1 under --strict-locators when an anonymous step exists", async () => {
    await withTempDir(async (dir) => {
      const reportPath = join(dir, "report.json");
      await writeJson(reportPath, await buildSampleReport());

      const mem = createMemoryIo(dir);
      const code = await runCli(
        ["export-test", reportPath, "--framework", "playwright", "--strict-locators"],
        mem.io,
      );
      assert.equal(code, 1);
      assert.ok(mem.getStderr().includes("--strict-locators"));
    });
  });
});
