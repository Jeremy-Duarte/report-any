import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { describe, it } from "node:test";
import { computeErrorFingerprint } from "@report-any/core";
import { runCli } from "../src/bin.js";
import { createMemoryIo, loadExampleJson, withTempDir, writeJson } from "./test-helpers.js";

const WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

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
  emitException?: { name: string; message: string; file: string };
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

          if (
            msg.method === "Runtime.evaluate" &&
            options.emitException &&
            typeof msg.params?.expression === "string" &&
            msg.params.expression.includes("click()")
          ) {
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
                            functionName: "submitOrder",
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

          socket.write(
            encodeWsTextFrame(
              JSON.stringify({
                id: msg.id,
                result: msg.method === "Page.navigate" ? { frameId: "1" } : {},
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
});
