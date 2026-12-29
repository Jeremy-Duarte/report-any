import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { describe, it } from "node:test";
import { computeErrorFingerprint, type ReportV1 } from "@report-any/core";
import { runCli } from "../src/bin.js";
import { buildReplayPlan, getSyntheticFixtureValue } from "../src/replay/synthetic-fixtures.js";
import { createMemoryIo, loadExampleJson, withTempDir, writeJson } from "./test-helpers.js";

const WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const CHROMIUM_BIN = "/home/pan/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function decodeWsClientFrames(buffer: Buffer): { messages: string[]; rest: Buffer } {
  const messages: string[] = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const byte1 = buffer[offset] ?? 0;
    const byte2 = buffer[offset + 1] ?? 0;
    const opcode = byte1 & 0x0f;
    const masked = (byte2 & 0x80) !== 0;
    let payloadLen = byte2 & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) {
      break;
    }

    const maskKey = masked ? buffer.subarray(cursor, cursor + 4) : null;
    cursor += maskLen;
    const rawPayload = Buffer.from(buffer.subarray(cursor, cursor + payloadLen));
    if (maskKey) {
      for (let i = 0; i < rawPayload.length; i += 1) {
        rawPayload[i] = (rawPayload[i] ?? 0) ^ (maskKey[i % 4] ?? 0);
      }
    }
    cursor += payloadLen;
    offset = cursor;

    if (opcode === 0x1) {
      messages.push(rawPayload.toString("utf8"));
    } else if (opcode === 0x8) {
      break;
    }
  }

  return { messages, rest: buffer.subarray(offset) };
}

function startMockCdpServer(options: {
  emitException?: { name: string; message: string; file: string; fn?: string };
}): Promise<{
  httpUrl: string;
  commands: Array<{ method: string; params?: Record<string, unknown> }>;
  close: () => Promise<void>;
}> {
  const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const sockets = new Set<Duplex>();

  return new Promise((resolve, reject) => {
    let port = 0;
    const server = createServer((req, res) => {
      if (req.url === "/json/list") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            {
              type: "page",
              webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/1`,
            },
          ]),
        );
        return;
      }
      res.writeHead(404).end();
    });

    server.on("upgrade", (req, socket) => {
      const key = req.headers["sec-websocket-key"];
      if (typeof key !== "string") {
        socket.destroy();
        return;
      }
      const accept = createHash("sha1").update(key + WS_MAGIC).digest("base64");
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "\r\n",
        ].join("\r\n"),
      );
      sockets.add(socket);

      let pendingBuf: Buffer = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        pendingBuf = Buffer.concat([pendingBuf, chunk]);
        const decoded = decodeWsClientFrames(pendingBuf);
        pendingBuf = Buffer.from(decoded.rest);

        for (const text of decoded.messages) {
          const msg = JSON.parse(text) as {
            id: number;
            method: string;
            params?: Record<string, unknown>;
          };
          commands.push({
            method: msg.method,
            ...(msg.params !== undefined ? { params: msg.params } : {}),
          });

          if (msg.method === "Page.navigate") {
            socket.write(
              encodeWsTextFrame(
                JSON.stringify({
                  id: msg.id,
                  result: { frameId: "1", loaderId: "loader-1" },
                }),
              ),
            );
            setImmediate(() => {
              socket.write(
                encodeWsTextFrame(
                  JSON.stringify({
                    method: "Page.loadEventFired",
                    params: { timestamp: Date.now() / 1000 },
                  }),
                ),
              );
            });
            continue;
          }

          if (msg.method === "Runtime.evaluate") {
            const expr = typeof msg.params?.expression === "string" ? msg.params.expression : "";
            if (expr === "document.readyState") {
              socket.write(
                encodeWsTextFrame(
                  JSON.stringify({
                    id: msg.id,
                    result: { result: { type: "string", value: "complete" } },
                  }),
                ),
              );
              continue;
            }
            if (expr.startsWith("Boolean(document.querySelector(")) {
              socket.write(
                encodeWsTextFrame(
                  JSON.stringify({
                    id: msg.id,
                    result: { result: { type: "boolean", value: true } },
                  }),
                ),
              );
              continue;
            }
            if (expr === "location.pathname") {
              socket.write(
                encodeWsTextFrame(
                  JSON.stringify({
                    id: msg.id,
                    result: { result: { type: "string", value: "/checkout" } },
                  }),
                ),
              );
              continue;
            }
            if (options.emitException && expr.includes("click()")) {
              socket.write(
                encodeWsTextFrame(
                  JSON.stringify({
                    method: "Runtime.exceptionThrown",
                    params: {
                      exceptionDetails: {
                        text: "Uncaught",
                        exception: {
                          className: options.emitException.name,
                          description: `${options.emitException.name}: ${options.emitException.message}`,
                        },
                        stackTrace: {
                          callFrames: [
                            {
                              functionName: options.emitException.fn ?? "submitOrder",
                              url: options.emitException.file,
                              lineNumber: 12,
                              columnNumber: 4,
                            },
                          ],
                        },
                      },
                    },
                  }),
                ),
              );
            }
          }

          socket.write(
            encodeWsTextFrame(
              JSON.stringify({
                id: msg.id,
                result: {},
              }),
            ),
          );
        }
      });

      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => sockets.delete(socket));
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected CDP mock address"));
        return;
      }
      port = addr.port;
      resolve({
        httpUrl: `http://127.0.0.1:${port}`,
        commands,
        close: async () => {
          for (const sock of sockets) {
            sock.destroy();
          }
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}

describe("report-any replay", () => {
  it("runs dry-run plan compilation with zero external dependencies", async () => {
    await withTempDir(async (dir) => {
      const reportPath = join(dir, "valid-full.json");
      await writeJson(reportPath, await loadExampleJson("valid-full.v1.json"));

      const mem = createMemoryIo(dir);
      const code = await runCli(
        [
          "replay",
          reportPath,
          "--base-url",
          "http://127.0.0.1:4173",
          "--route-params",
          "orderId=9",
          "--format",
          "json",
        ],
        mem.io,
      );
      assert.equal(code, 0, mem.getStderr());
      const out = JSON.parse(mem.getStdout()) as {
        driver: string;
        ok: boolean;
        plan: { initial_url: string; steps: Array<{ kind: string }> };
      };
      assert.equal(out.driver, "dry-run");
      assert.equal(out.ok, true);
      assert.equal(out.plan.initial_url, "http://127.0.0.1:4173/orders/9/pay");
      assert.ok(out.plan.steps.length >= 3);
    });
  });

  it("replays via Node 26 native WebSocket CDP driver and matches error_fingerprint", async () => {
    const expectedFp = await computeErrorFingerprint({
      error: {
        name: "TypeError",
        message: "Cannot read properties of undefined",
        stack_frames: [{ fn: "submitOrder", file: "src/checkout.ts", in_app: true }],
      },
      route: "/orders/:orderId/pay",
      target_key: "checkout.pay_btn",
    });

    const cdp = await startMockCdpServer({
      emitException: {
        name: "TypeError",
        message: "Cannot read properties of undefined",
        file: "src/checkout.ts",
      },
    });

    try {
      await withTempDir(async (dir) => {
        const report = await loadExampleJson("valid-full.v1.json");
        report.error_fingerprint = expectedFp;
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
            target_key: "checkout.email",
            target_source: "data-ra-key",
          },
          {
            seq: 3,
            ts: "2026-12-28T21:30:42.000Z",
            type: "ui",
            action: "click",
            target_key: "checkout.pay_btn",
            target_source: "data-ra-key",
          },
        ];
        const reportPath = join(dir, "cdp-report.json");
        await writeJson(reportPath, report);

        const memMatch = createMemoryIo(dir);
        const matchCode = await runCli(
          [
            "replay",
            reportPath,
            "--base-url",
            "http://127.0.0.1:4173",
            "--driver",
            "cdp",
            "--cdp-url",
            cdp.httpUrl,
            "--expect-error",
            "--format",
            "json",
          ],
          memMatch.io,
        );
        assert.equal(matchCode, 0, memMatch.getStdout() + memMatch.getStderr());
        const matchOut = JSON.parse(memMatch.getStdout()) as {
          fingerprint_matched: boolean;
          executed_steps: number;
        };
        assert.equal(matchOut.fingerprint_matched, true);
        assert.equal(matchOut.executed_steps, 3);
        assert.ok(cdp.commands.some((c) => c.method === "Page.navigate"));
        assert.ok(cdp.commands.some((c) => c.method === "Runtime.evaluate"));

        // Mismatch check with wrong fingerprint under --expect-error must fail with exit 1.
        report.error_fingerprint = "0".repeat(64);
        const mismatchPath = join(dir, "cdp-mismatch.json");
        await writeJson(mismatchPath, report);
        const memMismatch = createMemoryIo(dir);
        const mismatchCode = await runCli(
          [
            "replay",
            mismatchPath,
            "--base-url",
            "http://127.0.0.1:4173",
            "--driver",
            "cdp",
            "--cdp-url",
            cdp.httpUrl,
            "--expect-error",
          ],
          memMismatch.io,
        );
        assert.equal(mismatchCode, 1);
      });
    } finally {
      await cdp.close();
    }
  });

  it("matches V8-vs-CDP fingerprint for anonymous listeners across origins and chunk hashes", async () => {
    const v8Fp = await computeErrorFingerprint({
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
      route: "/checkout",
      target_key: "checkout.pay_btn",
    });

    const cdp = await startMockCdpServer({
      emitException: {
        name: "TypeError",
        message: "Checkout failed for order 99",
        file: "http://127.0.0.1:59001/assets/index-AbCd1234.js",
        fn: "",
      },
    });

    try {
      await withTempDir(async (dir) => {
        const report = await loadExampleJson("valid-full.v1.json");
        report.error_fingerprint = v8Fp;
        report.environment = { runtime: "browser", route: "/checkout" };
        report.breadcrumbs = [
          {
            seq: 1,
            ts: "2026-12-28T21:30:40.000Z",
            type: "navigation",
            action: "route.change",
            target_key: "route.checkout",
            target_source: "route",
            route: "/checkout",
          },
          {
            seq: 2,
            ts: "2026-12-28T21:30:41.000Z",
            type: "ui",
            action: "click",
            target_key: "checkout.pay_btn",
            target_source: "data-ra-key",
          },
        ];
        const reportPath = join(dir, "parity.json");
        await writeJson(reportPath, report);

        const mem = createMemoryIo(dir);
        const code = await runCli(
          [
            "replay",
            reportPath,
            "--base-url",
            "http://127.0.0.1:59001",
            "--driver",
            "cdp",
            "--cdp-url",
            cdp.httpUrl,
            "--expect-error",
            "--format",
            "json",
          ],
          mem.io,
        );
        assert.equal(code, 0, mem.getStdout() + mem.getStderr());
        const out = JSON.parse(mem.getStdout()) as { ok: boolean; fingerprint_matched: boolean };
        assert.equal(out.ok, true);
        assert.equal(out.fingerprint_matched, true);
        assert.ok(cdp.commands.some((c) => c.method === "Page.enable"));
      });
    } finally {
      await cdp.close();
    }
  });

  it("replays a delayed SPA in headless Chromium without --slow-mo and matches fingerprint", async (t) => {
    if (!existsSync(CHROMIUM_BIN)) {
      t.skip(`Chromium binary not found at ${CHROMIUM_BIN}`);
      return;
    }

    const appServer = createServer((req, res) => {
      if (req.url === "/assets/index-AbCd1234.js") {
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end(
          [
            "setTimeout(() => {",
            '  const btn = document.createElement("button");',
            '  btn.setAttribute("data-ra-key", "checkout.pay_btn");',
            '  btn.textContent = "Pay";',
            "  btn.addEventListener(\"click\", () => {",
            '    throw new TypeError("Checkout failed for order 99");',
            "  });",
            "  document.body.appendChild(btn);",
            "}, 150);",
          ].join("\n"),
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        '<!doctype html><html><body><script src="/assets/index-AbCd1234.js"></script></body></html>',
      );
    });

    await new Promise<void>((resolve, reject) => {
      appServer.on("error", reject);
      appServer.listen(0, "127.0.0.1", () => resolve());
    });
    const appAddr = appServer.address();
    assert.ok(appAddr && typeof appAddr !== "string");
    const appUrl = `http://127.0.0.1:${appAddr.port}`;

    const profileDir = await mkdtemp(join(tmpdir(), "report-any-chrome-"));
    try {
      await withTempDir(async (dir) => {
        const chrome = spawn(
          CHROMIUM_BIN,
          [
            "--headless=new",
            "--disable-gpu",
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--remote-debugging-port=0",
            `--user-data-dir=${profileDir}`,
            "about:blank",
          ],
          { stdio: ["ignore", "ignore", "pipe"] },
        );

        let cdpHttpUrl: string | null = null;
        try {
          cdpHttpUrl = await new Promise<string>((resolve, reject) => {
            let stderrBuf = "";
            const timer = setTimeout(() => {
              reject(new Error(`Timeout waiting for Chromium DevTools URL. stderr=${stderrBuf}`));
            }, 10_000);
            chrome.stderr.on("data", (chunk: Buffer) => {
              stderrBuf += chunk.toString("utf8");
              const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf);
              if (match?.[1]) {
                clearTimeout(timer);
                const parsed = new URL(match[1]);
                resolve(`http://${parsed.host}`);
              }
            });
            chrome.once("exit", (code) => {
              clearTimeout(timer);
              reject(new Error(`Chromium exited early (${code}). stderr=${stderrBuf}`));
            });
          });

          const expectedFp = await computeErrorFingerprint({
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
            route: "/checkout",
            target_key: "checkout.pay_btn",
          });

          const report = await loadExampleJson("valid-full.v1.json");
          report.error_fingerprint = expectedFp;
          report.environment = { runtime: "browser", route: "/checkout" };
          report.breadcrumbs = [
            {
              seq: 1,
              ts: "2026-12-28T21:30:40.000Z",
              type: "navigation",
              action: "route.change",
              target_key: "route.checkout",
              target_source: "route",
              route: "/checkout",
            },
            {
              seq: 2,
              ts: "2026-12-28T21:30:41.000Z",
              type: "ui",
              action: "click",
              target_key: "checkout.pay_btn",
              target_source: "data-ra-key",
            },
          ];
          const reportPath = join(dir, "spa-report.json");
          await writeJson(reportPath, report);

          const mem = createMemoryIo(dir);
          const code = await runCli(
            [
              "replay",
              reportPath,
              "--base-url",
              appUrl,
              "--driver",
              "cdp",
              "--cdp-url",
              cdpHttpUrl,
              "--expect-error",
              "--format",
              "json",
            ],
            mem.io,
          );
          assert.equal(code, 0, mem.getStdout() + mem.getStderr());
          const out = JSON.parse(mem.getStdout()) as {
            ok: boolean;
            fingerprint_matched: boolean;
            executed_steps: number;
            exceptions: Array<{ name: string; message: string; matched_expected: boolean }>;
          };
          assert.equal(out.ok, true);
          assert.equal(out.fingerprint_matched, true);
          assert.equal(out.executed_steps, 2);
          assert.ok(out.exceptions.some((e) => e.matched_expected));
        } finally {
          chrome.kill("SIGKILL");
          await new Promise<void>((resolve) => {
            if (chrome.exitCode !== null || chrome.signalCode !== null) {
              resolve();
              return;
            }
            const killTimer = setTimeout(resolve, 3_000);
            chrome.once("close", () => {
              clearTimeout(killTimer);
              resolve();
            });
          });
        }
      });
    } finally {
      await rm(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      await new Promise<void>((resolve) => appServer.close(() => resolve()));
    }
  });

  it("emits an initial navigate step when navigation breadcrumb and environment.route are absent (F-10)", () => {
    const baseReport: ReportV1 = {
      schema_version: "1.0",
      report_id: "550e8400-e29b-41d4-a716-446655440000",
      created_at: "2026-12-28T21:15:00Z",
      category: "ui.unexpected_error",
      app: { name: "demo-app", version: "1.0.0" },
      breadcrumbs: [
        {
          seq: 1,
          ts: "2026-12-28T21:14:55Z",
          type: "ui",
          action: "click",
          target_key: "checkout.submit_btn",
          target_source: "data-ra-key",
        },
      ],
      environment: { runtime: "browser" },
      privacy: { mode: "key-only", scrubber_version: "1.0.0", redaction_count: 0 },
    };

    const withBase = buildReplayPlan(baseReport, { base_url: "http://127.0.0.1:4173" });
    assert.equal(withBase.initial_url, "http://127.0.0.1:4173/");
    assert.equal(withBase.steps.length, 2);
    assert.equal(withBase.steps[0]?.kind, "navigate");
    assert.equal(withBase.steps[0]?.url, "http://127.0.0.1:4173/");
    assert.equal(withBase.steps[1]?.kind, "click");

    const withoutBase = buildReplayPlan(baseReport);
    assert.equal(withoutBase.initial_url, "/");
    assert.equal(withoutBase.steps.length, 2);
    assert.equal(withoutBase.steps[0]?.kind, "navigate");
    assert.equal(withoutBase.steps[0]?.url, "/");
    assert.equal(withoutBase.steps[1]?.kind, "click");

    const emptyWithBase = buildReplayPlan(
      { ...baseReport, breadcrumbs: [] },
      { base_url: "http://127.0.0.1:4173" },
    );
    assert.equal(emptyWithBase.initial_url, "http://127.0.0.1:4173/");
    assert.equal(emptyWithBase.steps.length, 1);
    assert.equal(emptyWithBase.steps[0]?.kind, "navigate");
    assert.equal(emptyWithBase.steps[0]?.url, "http://127.0.0.1:4173/");

    const emptyWithoutBase = buildReplayPlan({ ...baseReport, breadcrumbs: [] });
    assert.equal(emptyWithoutBase.initial_url, null);
    assert.equal(emptyWithoutBase.steps.length, 0);
  });

  it("deduplicates consecutive identical navigate steps while keeping distinct routes (F-10)", () => {
    const reportSameStart: ReportV1 = {
      schema_version: "1.0",
      report_id: "550e8400-e29b-41d4-a716-446655440001",
      created_at: "2026-12-28T21:15:00Z",
      category: "ui.unexpected_error",
      app: { name: "demo-app", version: "1.0.0" },
      breadcrumbs: [
        {
          seq: 1,
          ts: "2026-12-28T21:14:55Z",
          type: "navigation",
          action: "route.change",
          target_key: "route.checkout",
          target_source: "route",
          route: "/checkout",
        },
        {
          seq: 2,
          ts: "2026-12-28T21:14:56Z",
          type: "navigation",
          action: "route.change",
          target_key: "route.checkout",
          target_source: "route",
          route: "/checkout",
        },
        {
          seq: 3,
          ts: "2026-12-28T21:14:57Z",
          type: "navigation",
          action: "route.change",
          target_key: "route.summary",
          target_source: "route",
          route: "/summary",
        },
      ],
      environment: { runtime: "browser", route: "/checkout" },
      privacy: { mode: "key-only", scrubber_version: "1.0.0", redaction_count: 0 },
    };

    const plan = buildReplayPlan(reportSameStart, { base_url: "http://127.0.0.1:4173" });
    const navUrls = plan.steps.filter((s) => s.kind === "navigate").map((s) => s.url);
    assert.deepEqual(navUrls, [
      "http://127.0.0.1:4173/checkout",
      "http://127.0.0.1:4173/summary",
    ]);
  });

  it("navigates to base URL before clicking in CDP replay for minimal report without route (F-10)", async () => {
    const cdp = await startMockCdpServer({});
    try {
      await withTempDir(async (dir) => {
        const reportPath = join(dir, "minimal.json");
        await writeJson(reportPath, await loadExampleJson("valid-minimal.v1.json"));

        const mem = createMemoryIo(dir);
        const code = await runCli(
          [
            "replay",
            reportPath,
            "--base-url",
            "http://127.0.0.1:4173",
            "--driver",
            "cdp",
            "--cdp-url",
            cdp.httpUrl,
            "--format",
            "json",
          ],
          mem.io,
        );
        assert.equal(code, 0, mem.getStdout() + mem.getStderr());
        const out = JSON.parse(mem.getStdout()) as {
          ok: boolean;
          executed_steps: number;
        };
        assert.equal(out.ok, true);
        assert.equal(out.executed_steps, 2);

        const navIdx = cdp.commands.findIndex(
          (c) => c.method === "Page.navigate" && c.params?.url === "http://127.0.0.1:4173/",
        );
        const clickIdx = cdp.commands.findIndex(
          (c) =>
            c.method === "Runtime.evaluate" &&
            typeof c.params?.expression === "string" &&
            c.params.expression.includes("checkout.submit_btn") &&
            c.params.expression.includes("click()"),
        );
        assert.ok(navIdx >= 0, "Expected Page.navigate to base URL /");
        assert.ok(clickIdx > navIdx, "Expected click evaluation after Page.navigate");
      });
    } finally {
      await cdp.close();
    }
  });

  it("evaluates all key segments including camelCase boundaries in getSyntheticFixtureValue (F-17)", () => {
    assert.equal(getSyntheticFixtureValue("bench.email_input"), "qa+user@example.invalid");
    assert.equal(getSyntheticFixtureValue("userEmailInput"), "qa+user@example.invalid");
    assert.equal(getSyntheticFixtureValue("bench.phone_field"), "0000000000");
    assert.equal(getSyntheticFixtureValue("contact.tel_input"), "0000000000");
    assert.equal(getSyntheticFixtureValue("billing:search_box"), "sample-query");
    assert.equal(getSyntheticFixtureValue("auth.password_input"), "SyntheticTest!00");
    assert.equal(getSyntheticFixtureValue("userPasswordField"), "SyntheticTest!00");
    assert.equal(getSyntheticFixtureValue("auth.otp_input"), "000000");
    assert.equal(getSyntheticFixtureValue("profile.website_url_input"), "https://example.invalid");
    assert.equal(getSyntheticFixtureValue("checkout.birth_date_input"), "2026-01-15");
    assert.equal(getSyntheticFixtureValue("checkout.card_holder_field"), "QA Synthetic User");
    assert.equal(getSyntheticFixtureValue("cart.qty_input"), "1");
    assert.equal(getSyntheticFixtureValue("orderQuantityField"), "1");
    assert.equal(getSyntheticFixtureValue("checkout.price_input"), "1");

    // Most specific (rightmost) segment wins over section prefixes.
    assert.equal(getSyntheticFixtureValue("search.date_input"), "2026-01-15");
    assert.equal(getSyntheticFixtureValue("email.confirm_code"), "000000");

    // Explicit overrides still take precedence.
    assert.equal(
      getSyntheticFixtureValue("bench.email_input", { "bench.email_input": "custom@example.invalid" }),
      "custom@example.invalid",
    );

    // Non-matching keys still return deterministic fixture-<hash6>.
    for (const key of ["hotel.room_input", "shipping.notes_input", "account.description"]) {
      assert.match(getSyntheticFixtureValue(key), /^fixture-[0-9a-f]{6}$/);
      assert.equal(getSyntheticFixtureValue(key), getSyntheticFixtureValue(key));
    }
  });
});
