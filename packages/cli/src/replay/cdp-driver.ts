import {
  DefaultScrubberPlugin,
  computeErrorFingerprint,
  normalizeStackFrame,
  sanitizeRoute,
  type StackFrame,
} from "@report-any/core";
import type { ReplayPlan } from "./synthetic-fixtures.js";

const DEFAULT_LOCATOR_TIMEOUT_MS = 5_000;
const LOCATOR_POLL_INTERVAL_MS = 50;
const READY_STATE_POLL_INTERVAL_MS = 50;
const POST_LOOP_EXCEPTION_WAIT_MS = 250;
const POST_LOOP_EXCEPTION_POLL_MS = 25;

export interface CdpReplayOptions {
  cdp_url: string;
  timeout_ms?: number;
  locator_timeout_ms?: number;
  slow_mo_ms?: number;
  expect_error?: boolean;
}

export interface CdpObservedException {
  name: string;
  message: string;
  fingerprints: string[];
  matched_expected: boolean;
}

export interface CdpReplayResult {
  ws_url: string;
  executed_steps: number;
  skipped_steps: number;
  exceptions: CdpObservedException[];
  expected_fingerprint: string | null;
  fingerprint_matched: boolean;
  ok: boolean;
}

interface CdpExceptionDetails {
  text?: string;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  exception?: {
    className?: string;
    description?: string;
  };
  stackTrace?: {
    callFrames?: Array<{
      functionName?: string;
      url?: string;
      lineNumber?: number;
      columnNumber?: number;
    }>;
  };
}

type CdpCommandSender = (
  method: string,
  params?: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

async function resolveCdpWebSocketUrl(rawCdpUrl: string, timeoutMs: number): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawCdpUrl);
  } catch {
    throw new Error(`--cdp-url invalido: "${rawCdpUrl}"`);
  }

  if (parsed.protocol === "ws:" || parsed.protocol === "wss:") {
    return rawCdpUrl;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`--cdp-url debe usar http://, https://, ws:// o wss://`);
  }

  const base = rawCdpUrl.replace(/\/+$/, "");
  const listRes = await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
  if (listRes.ok) {
    const targets = (await listRes.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
    const pageTarget = targets.find((t) => t.type === "page" && typeof t.webSocketDebuggerUrl === "string");
    const firstTarget = targets.find((t) => typeof t.webSocketDebuggerUrl === "string");
    const wsUrl = pageTarget?.webSocketDebuggerUrl ?? firstTarget?.webSocketDebuggerUrl;
    if (wsUrl) {
      return wsUrl;
    }
  }

  const versionRes = await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
  if (versionRes.ok) {
    const info = (await versionRes.json()) as { webSocketDebuggerUrl?: string };
    if (typeof info.webSocketDebuggerUrl === "string") {
      return info.webSocketDebuggerUrl;
    }
  }

  throw new Error(`No se encontro webSocketDebuggerUrl en ${base}/json/list ni ${base}/json/version`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractEvalValue(evalRes: Record<string, unknown>): unknown {
  const resultObj = evalRes.result;
  if (resultObj !== null && typeof resultObj === "object" && "value" in resultObj) {
    return (resultObj as { value?: unknown }).value;
  }
  return undefined;
}

async function waitForDocumentComplete(
  sendCommand: CdpCommandSender,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const evalRes = await sendCommand("Runtime.evaluate", {
      expression: "document.readyState",
      returnByValue: true,
    });
    const value = extractEvalValue(evalRes);
    // Tolerate minimal mock CDP servers that do not populate result.value.
    if (value === undefined || value === "complete") {
      return;
    }
    if (Date.now() >= deadline) {
      return;
    }
    await delay(READY_STATE_POLL_INTERVAL_MS);
  }
}

async function waitForLocator(
  sendCommand: CdpCommandSender,
  selector: string,
  timeoutMs: number,
  intervalMs = LOCATOR_POLL_INTERVAL_MS,
): Promise<void> {
  const selJson = JSON.stringify(selector);
  const expression = `Boolean(document.querySelector(${selJson}))`;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const evalRes = await sendCommand("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    if (extractEvalValue(evalRes) === true) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Locator not found within ${timeoutMs}ms: ${selector}`);
    }
    await delay(intervalMs);
  }
}

function buildStepExpression(selector: string, kind: "click" | "fill" | "submit", syntheticValue?: string): string {
  const selJson = JSON.stringify(selector);
  if (kind === "click") {
    return `(() => { const el = document.querySelector(${selJson}); if (!el) throw new Error("Locator not found"); el.click(); return true; })()`;
  }
  if (kind === "fill") {
    const valJson = JSON.stringify(syntheticValue ?? "");
    return `(() => { const el = document.querySelector(${selJson}); if (!el) throw new Error("Locator not found"); el.value = ${valJson}; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`;
  }
  return `(() => { const el = document.querySelector(${selJson}); if (!el) throw new Error("Locator not found"); if (typeof el.requestSubmit === "function") el.requestSubmit(); else el.dispatchEvent(new Event("submit", { bubbles: true })); return true; })()`;
}

export async function runCdpReplay(
  plan: ReplayPlan,
  options: CdpReplayOptions,
): Promise<CdpReplayResult> {
  if (typeof globalThis.WebSocket !== "function") {
    throw new Error("El driver CDP requiere WebSocket global nativo (Node >= 26).");
  }

  const timeoutMs = options.timeout_ms ?? 15_000;
  const locatorTimeoutMs = options.locator_timeout_ms ?? DEFAULT_LOCATOR_TIMEOUT_MS;
  const slowMoMs = options.slow_mo_ms ?? 0;
  const expectError = Boolean(options.expect_error);
  const wsUrl = await resolveCdpWebSocketUrl(options.cdp_url, timeoutMs);

  const scrubber = new DefaultScrubberPlugin();
  const rawExceptions: Array<{ details: CdpExceptionDetails; route?: string; targetKey?: string }> = [];

  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  let currentRoute: string | undefined;
  let lastTargetKey: string | undefined;
  const loadWaiters = new Set<() => void>();

  const registerLoadWaiter = (waitMs: number): { promise: Promise<void>; cancel: () => void } => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waiter: (() => void) | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (waiter !== undefined) {
        loadWaiters.delete(waiter);
        waiter = undefined;
      }
    };

    const promise = new Promise<void>((resolve) => {
      waiter = () => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve();
        }
      };
      loadWaiters.add(waiter);
      timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve();
        }
      }, waitMs);
    });

    return {
      promise,
      cancel: () => {
        settled = true;
        cleanup();
      },
    };
  };

  const ws = new globalThis.WebSocket(wsUrl);

  const waitOpen = new Promise<void>((resolve, reject) => {
    const openTimer = setTimeout(() => {
      reject(new Error(`Timeout conectando WebSocket CDP (${wsUrl})`));
    }, timeoutMs);
    ws.addEventListener("open", () => {
      clearTimeout(openTimer);
      resolve();
    });
    ws.addEventListener("error", () => {
      clearTimeout(openTimer);
      reject(new Error(`Error de conexion WebSocket CDP (${wsUrl})`));
    });
  });

  ws.addEventListener("message", (event) => {
    const rawData = typeof event.data === "string" ? event.data : String(event.data);
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }

    if (typeof msg.id === "number") {
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error && typeof msg.error === "object") {
          const errObj = msg.error as { message?: string };
          entry.reject(new Error(errObj.message ?? "CDP command failed"));
        } else {
          entry.resolve((msg.result ?? {}) as Record<string, unknown>);
        }
      }
      return;
    }

    if (msg.method === "Page.loadEventFired") {
      for (const resolveWaiter of Array.from(loadWaiters)) {
        resolveWaiter();
      }
      return;
    }

    if (msg.method === "Runtime.exceptionThrown" && msg.params && typeof msg.params === "object") {
      const params = msg.params as { exceptionDetails?: CdpExceptionDetails };
      if (params.exceptionDetails) {
        rawExceptions.push({
          details: params.exceptionDetails,
          ...(currentRoute !== undefined ? { route: currentRoute } : {}),
          ...(lastTargetKey !== undefined ? { targetKey: lastTargetKey } : {}),
        });
      }
    }
  });

  const sendCommand: CdpCommandSender = (
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> => {
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout en comando CDP ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  let executedSteps = 0;
  let skippedSteps = 0;
  let fallbackPageRoute: string | undefined;

  try {
    await waitOpen;
    await sendCommand("Page.enable");
    await sendCommand("Runtime.enable");

    for (const step of plan.steps) {
      if (step.kind === "navigate" && step.url) {
        currentRoute = sanitizeRoute(step.parameterized_route ?? step.route ?? step.url);
        // Register Page.loadEventFired waiter before navigating so fast local responses are never missed.
        const loadWait = registerLoadWaiter(Math.min(timeoutMs, 5_000));
        let navRes: Record<string, unknown>;
        try {
          navRes = await sendCommand("Page.navigate", { url: step.url });
        } catch (err) {
          loadWait.cancel();
          throw err;
        }
        if (typeof navRes.errorText === "string" && navRes.errorText.length > 0) {
          loadWait.cancel();
          throw new Error(`Error navegando a ${step.url}: ${navRes.errorText}`);
        }
        if (navRes.loaderId) {
          await loadWait.promise;
        } else {
          const shortWait = registerLoadWaiter(Math.min(timeoutMs, 250));
          loadWait.cancel();
          await shortWait.promise;
        }
        await waitForDocumentComplete(sendCommand, Math.min(timeoutMs, 5_000));
        executedSteps += 1;
      } else if (step.kind === "click" || step.kind === "fill" || step.kind === "submit") {
        if (!step.locator.resolved || !step.locator.selector) {
          skippedSteps += 1;
          continue;
        }
        lastTargetKey = step.target_key;
        await waitForLocator(sendCommand, step.locator.selector, locatorTimeoutMs);
        const expression = buildStepExpression(
          step.locator.selector,
          step.kind,
          step.synthetic_value,
        );
        const evalRes = await sendCommand("Runtime.evaluate", {
          expression,
          returnByValue: true,
          awaitPromise: true,
        });
        if (evalRes.exceptionDetails && typeof evalRes.exceptionDetails === "object") {
          rawExceptions.push({
            details: evalRes.exceptionDetails as CdpExceptionDetails,
            ...(currentRoute !== undefined ? { route: currentRoute } : {}),
            targetKey: step.target_key,
          });
        }
        executedSteps += 1;
      } else {
        skippedSteps += 1;
      }

      if (slowMoMs > 0) {
        await delay(slowMoMs);
      }
    }

    if (expectError && rawExceptions.length === 0) {
      const waitDeadline = Date.now() + POST_LOOP_EXCEPTION_WAIT_MS;
      while (rawExceptions.length === 0 && Date.now() < waitDeadline) {
        await delay(POST_LOOP_EXCEPTION_POLL_MS);
      }
    }

    if (currentRoute === undefined && rawExceptions.length > 0) {
      try {
        const locRes = await sendCommand("Runtime.evaluate", {
          expression: "location.pathname",
          returnByValue: true,
        });
        const pathname = extractEvalValue(locRes);
        if (typeof pathname === "string" && pathname.length > 0) {
          fallbackPageRoute = sanitizeRoute(pathname);
        }
      } catch {
        // Ignore if page context is unavailable.
      }
    }
  } finally {
    for (const resolveWaiter of Array.from(loadWaiters)) {
      resolveWaiter();
    }
    loadWaiters.clear();
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("CDP session closed"));
    }
    pending.clear();
    if (ws.readyState === globalThis.WebSocket.OPEN || ws.readyState === globalThis.WebSocket.CONNECTING) {
      ws.close();
    }
  }

  const exceptions: CdpObservedException[] = [];
  let fingerprintMatched = false;

  for (const item of rawExceptions) {
    const details = item.details;
    const rawName = details.exception?.className || "Error";
    const descFirstLine = details.exception?.description
      ?.split("\n")[0]
      ?.replace(/^[^:]+:\s*/, "")
      .trim();
    const cleanedText = details.text
      ?.replace(/^Uncaught(?:\s+\(in promise\))?(?:\s+[^:]+:)?\s*/, "")
      .trim();
    const rawMessage =
      (descFirstLine && descFirstLine.length > 0 ? descFirstLine : undefined) ||
      (cleanedText && cleanedText.length > 0 && cleanedText !== "Uncaught" ? cleanedText : undefined) ||
      details.text ||
      "Unhandled CDP exception";

    const rawFrames: StackFrame[] = [];
    if (Array.isArray(details.stackTrace?.callFrames)) {
      for (const frame of details.stackTrace.callFrames) {
        if (typeof frame.url === "string" && frame.url.length > 0) {
          rawFrames.push(
            normalizeStackFrame({
              ...(frame.functionName ? { fn: frame.functionName } : {}),
              file: frame.url,
              ...(typeof frame.lineNumber === "number" && frame.lineNumber >= 0
                ? { line: frame.lineNumber }
                : {}),
              ...(typeof frame.columnNumber === "number" && frame.columnNumber >= 0
                ? { column: frame.columnNumber }
                : {}),
            }),
          );
        }
      }
    } else if (typeof details.url === "string" && details.url.length > 0) {
      rawFrames.push(
        normalizeStackFrame({
          file: details.url,
          ...(typeof details.lineNumber === "number" && details.lineNumber >= 0
            ? { line: details.lineNumber }
            : {}),
          ...(typeof details.columnNumber === "number" && details.columnNumber >= 0
            ? { column: details.columnNumber }
            : {}),
        }),
      );
    }

    const scrubbedError = scrubber.scrub({
      name: rawName,
      message: rawMessage,
      ...(rawFrames.length > 0 ? { stack_frames: rawFrames } : {}),
    }).value;

    const resolvedRoute =
      item.route !== undefined ? sanitizeRoute(item.route) : fallbackPageRoute;
    const candidateTargets = Array.from(
      new Set([item.targetKey ?? "runtime.error", "runtime.error"]),
    );
    const fingerprints: string[] = [];
    for (const targetKey of candidateTargets) {
      const fp = await computeErrorFingerprint({
        error: scrubbedError,
        ...(resolvedRoute !== undefined ? { route: resolvedRoute } : {}),
        target_key: targetKey,
      });
      fingerprints.push(fp);
    }

    const matchedExpected =
      plan.error_fingerprint !== null && fingerprints.includes(plan.error_fingerprint);
    if (matchedExpected) {
      fingerprintMatched = true;
    }

    exceptions.push({
      name: scrubbedError.name,
      message: scrubbedError.message,
      fingerprints,
      matched_expected: matchedExpected,
    });
  }

  const ok = expectError ? fingerprintMatched : exceptions.length === 0;

  return {
    ws_url: wsUrl,
    executed_steps: executedSteps,
    skipped_steps: skippedSteps,
    exceptions,
    expected_fingerprint: plan.error_fingerprint,
    fingerprint_matched: fingerprintMatched,
    ok,
  };
}
