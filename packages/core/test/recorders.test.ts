import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PARAMETERIZED_ROUTE_RE } from "../src/privacy/invariants.js";
import { resolveTargetKey } from "../src/privacy/key-resolver.js";
import { sanitizeRoute } from "../src/privacy/route-sanitizer.js";
import { DomKeyOnlyRecorder } from "../src/recorders/dom-key-only.js";
import { ErrorRecorder } from "../src/recorders/error.js";
import { NavigationRecorder } from "../src/recorders/navigation.js";
import { NetworkMetaRecorder } from "../src/recorders/network-meta.js";
import type {
  BreadcrumbInput,
  DomEventLike,
  DomEventTargetLike,
  ErrorEventLike,
  ErrorTargetLike,
  FetchHostLike,
  HistoryLike,
  KeyResolverElement,
  NavigationTargetLike,
  RecorderContext,
} from "../src/types.js";

const DANGEROUS_DOM_PROPS = [
  "value",
  "defaultValue",
  "valueAsNumber",
  "valueAsDate",
  "checked",
  "selectedOptions",
  "innerText",
  "textContent",
  "innerHTML",
  "outerHTML",
  "placeholder",
  "title",
  "ariaLabel",
  "dataset",
];

const DANGEROUS_EVENT_PROPS = [
  "data",
  "key",
  "code",
  "clipboardData",
  "FormData",
  "selection",
];

function createTrappedElement(
  tagName: string,
  attrs: Record<string, string>,
  ignored = false,
): KeyResolverElement {
  const base: Record<string, unknown> = {
    tagName,
    getAttribute(name: string): string | null {
      return name in attrs ? (attrs[name] ?? null) : null;
    },
    closest(selector: string): KeyResolverElement | null {
      if (selector === "[data-ra-ignore]" && ignored) {
        return proxied;
      }
      if (selector === "[data-ra-key]" && "data-ra-key" in attrs) {
        return proxied;
      }
      return null;
    },
  };

  for (const prop of DANGEROUS_DOM_PROPS) {
    Object.defineProperty(base, prop, {
      enumerable: true,
      get() {
        throw new Error(`PRIVACY_VIOLATION: read DOM prop "${prop}"`);
      },
    });
  }

  const proxied = new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && DANGEROUS_DOM_PROPS.includes(prop)) {
        throw new Error(`PRIVACY_VIOLATION: read DOM prop "${prop}"`);
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as KeyResolverElement;

  return proxied;
}

function createTrappedEvent(target: unknown): DomEventLike {
  return new Proxy(
    { target },
    {
      get(obj, prop, receiver) {
        if (typeof prop === "string" && DANGEROUS_EVENT_PROPS.includes(prop)) {
          throw new Error(`PRIVACY_VIOLATION: read event prop "${prop}"`);
        }
        return Reflect.get(obj, prop, receiver);
      },
    },
  );
}

function createFakeEventTarget<E>(): {
  target: {
    addEventListener(type: string, listener: (event: E) => void): void;
    removeEventListener(type: string, listener: (event: E) => void): void;
  };
  dispatch(type: string, event: E): void;
  listenerCount(type: string): number;
} {
  const map = new Map<string, Set<(event: E) => void>>();
  return {
    target: {
      addEventListener(type: string, listener: (event: E) => void) {
        let set = map.get(type);
        if (!set) {
          set = new Set();
          map.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: (event: E) => void) {
        map.get(type)?.delete(listener);
      },
    },
    dispatch(type: string, event: E) {
      for (const listener of map.get(type) ?? []) {
        listener(event);
      }
    },
    listenerCount(type: string) {
      return map.get(type)?.size ?? 0;
    },
  };
}

function createContextHarness(routePatterns?: readonly string[]) {
  const records: BreadcrumbInput[] = [];
  const errors: Array<{ error: unknown; context?: { target_key?: string; route?: string } }> = [];
  const ctx: RecorderContext = {
    record(input) {
      records.push(input);
    },
    captureError(error, context) {
      errors.push(context !== undefined ? { error, context } : { error });
    },
    sanitizeRoute(rawUrl) {
      return sanitizeRoute(rawUrl, routePatterns);
    },
    resolveTargetKey(el) {
      return resolveTargetKey(el, {
        key_policy: "strict-allowlist",
        allowed_keys: ["search_field"],
        unkeyed_behavior: "anonymous-tag",
      });
    },
  };
  return { ctx, records, errors };
}

describe("Key-Only Recorders", () => {
  it("DomKeyOnlyRecorder never accesses forbidden DOM or event properties and emits target_source", () => {
    const bus = createFakeEventTarget<DomEventLike>();
    const harness = createContextHarness();
    const recorder = new DomKeyOnlyRecorder({ target: bus.target as DomEventTargetLike });

    recorder.start(harness.ctx);
    recorder.start(harness.ctx); // idempotent
    assert.equal(bus.listenerCount("click"), 1);

    bus.dispatch(
      "input",
      createTrappedEvent(
        createTrappedElement("INPUT", { type: "password", "data-ra-key": "auth.password_input" }),
      ),
    );
    bus.dispatch(
      "change",
      createTrappedEvent(createTrappedElement("INPUT", { type: "text", name: "search_field" })),
    );
    // Ignored element drops silently
    bus.dispatch(
      "click",
      createTrappedEvent(createTrappedElement("BUTTON", { "data-ra-key": "ignored.btn" }, true)),
    );
    // Editable without key drops even under anonymous-tag
    bus.dispatch("input", createTrappedEvent(createTrappedElement("TEXTAREA", {})));
    // Non-editable button gets anonymous tag
    bus.dispatch("click", createTrappedEvent(createTrappedElement("BUTTON", {})));

    assert.deepEqual(harness.records, [
      {
        type: "ui",
        action: "input.interacted",
        target_key: "auth.password_input",
        target_source: "data-ra-key",
      },
      {
        type: "ui",
        action: "input.interacted",
        target_key: "search_field",
        target_source: "name",
      },
      {
        type: "ui",
        action: "click",
        target_key: "unkeyed.button",
        target_source: "anonymous",
      },
    ]);

    recorder.stop();
    recorder.stop(); // idempotent
    assert.equal(bus.listenerCount("click"), 0);
  });

  it("NavigationRecorder sanitizes routes on popstate, hashchange, pushState, replaceState and restores history", () => {
    const bus = createFakeEventTarget<unknown>();
    let currentHref = "https://user:pass@app.example.com/orders/12345/pay?token=secret#frag";
    const originalPush: HistoryLike["pushState"] = () => {};
    const originalReplace: HistoryLike["replaceState"] = () => {};
    const history: HistoryLike = {
      pushState: originalPush,
      replaceState: originalReplace,
    };

    const target: NavigationTargetLike = {
      ...bus.target,
      get location() {
        return { pathname: new URL(currentHref).pathname, href: currentHref };
      },
      history,
    };

    const harness = createContextHarness(["/orders/:orderId/pay"]);
    const recorder = new NavigationRecorder({ target, record_initial: true });

    recorder.start(harness.ctx);
    assert.notEqual(history.pushState, originalPush);

    history.pushState({}, "", "https://app.example.com/users/550e8400-e29b-41d4-a716-446655440000?email=a@b.com");
    history.replaceState({}, "", "/checkout/99?card=4532015112830366");
    currentHref = "https://app.example.com/orders/777/pay?secret=xyz#hash";
    bus.dispatch("popstate", {});

    const serialized = JSON.stringify(harness.records);
    assert.equal(serialized.includes("token=secret"), false);
    assert.equal(serialized.includes("a@b.com"), false);
    assert.equal(serialized.includes("4532015112830366"), false);
    assert.equal(serialized.includes("user:pass"), false);

    assert.deepEqual(
      harness.records.map((r) => r.route),
      ["/orders/:orderId/pay", "/users/:uuid", "/checkout/:id", "/orders/:orderId/pay"],
    );

    recorder.stop();
    assert.equal(history.pushState, originalPush);
    assert.equal(history.replaceState, originalReplace);
    assert.equal(bus.listenerCount("popstate"), 0);
  });

  it("ErrorRecorder delegates error and unhandledrejection events to ctx.captureError", () => {
    const bus = createFakeEventTarget<ErrorEventLike>();
    const harness = createContextHarness();
    const recorder = new ErrorRecorder({ target: bus.target as ErrorTargetLike });

    recorder.start(harness.ctx);
    bus.dispatch("error", { error: new TypeError("boom") });
    bus.dispatch("error", {
      message: "Script failed",
      filename: "file:///home/alice/app/main.ts?token=abc",
      lineno: 12,
      colno: 4,
    });
    bus.dispatch("unhandledrejection", { reason: new Error("rejected") });

    assert.equal(harness.errors.length, 3);
    assert.equal(harness.errors[0]?.context?.target_key, "runtime.error");
    assert.equal(harness.errors[1]?.context?.target_key, "runtime.error");
    assert.equal(harness.errors[2]?.context?.target_key, "runtime.unhandled_rejection");

    recorder.stop();
    assert.equal(bus.listenerCount("error"), 0);
    assert.equal(bus.listenerCount("unhandledrejection"), 0);
  });

  it("NetworkMetaRecorder reads only method, sanitized route, status, duration and restores fetch", async () => {
    let tick = 100;
    const harness = createContextHarness();
    const trappedResponse = new Proxy(
      { status: 502 },
      {
        get(obj, prop, receiver) {
          if (prop === "body" || prop === "headers" || prop === "text" || prop === "json") {
            throw new Error(`PRIVACY_VIOLATION: accessed response.${String(prop)}`);
          }
          return Reflect.get(obj, prop, receiver);
        },
      },
    ) as unknown as Response;

    const originalFetch: typeof globalThis.fetch = async (input) => {
      tick += 45;
      if (String(input).includes("fail")) {
        throw new Error("network down");
      }
      return trappedResponse;
    };

    const host: FetchHostLike = { fetch: originalFetch };
    const recorder = new NetworkMetaRecorder({
      host,
      now: () => tick,
      ignore_urls: ["/health"],
    });

    recorder.start(harness.ctx);
    assert.notEqual(host.fetch, originalFetch);

    const trappedRequest = new Proxy(
      {
        url: "https://user:pw@api.example.com/v1/orders/42?token=secret123",
        method: "POST",
      },
      {
        get(obj, prop, receiver) {
          if (prop === "body" || prop === "headers" || prop === "text" || prop === "json") {
            throw new Error(`PRIVACY_VIOLATION: accessed request.${String(prop)}`);
          }
          return Reflect.get(obj, prop, receiver);
        },
      },
    ) as unknown as Request;

    await host.fetch(trappedRequest);
    await host.fetch("https://api.example.com/health"); // ignored
    await assert.rejects(() => host.fetch("https://api.example.com/v1/fail/99?pin=1234"));

    const serialized = JSON.stringify(harness.records);
    assert.equal(serialized.includes("secret123"), false);
    assert.equal(serialized.includes("user:pw"), false);
    assert.equal(serialized.includes("pin=1234"), false);

    assert.deepEqual(harness.records, [
      {
        type: "network",
        action: "http.request",
        target_key: "api.v1.orders.id",
        target_source: "api",
        route: "/v1/orders/:id",
        http_method: "POST",
        http_status: 502,
        duration_ms: 45,
      },
      {
        type: "network",
        action: "http.request",
        target_key: "api.v1.fail.id",
        target_source: "api",
        route: "/v1/fail/:id",
        http_method: "GET",
        http_status: 0,
        duration_ms: 45,
      },
    ]);

    recorder.stop();
    assert.equal(host.fetch, originalFetch);
  });

  it("NetworkMetaRecorder avoids duplicating leading api prefix in target_key (F-15)", async () => {
    const harness = createContextHarness();
    const host: FetchHostLike = {
      fetch: async () => ({ status: 200 }) as Response,
    };
    const recorder = new NetworkMetaRecorder({ host });
    recorder.start(harness.ctx);

    const urls = [
      "https://app.example.com/",
      "https://app.example.com/api",
      "https://app.example.com/api/",
      "https://app.example.com/API",
      "https://app.example.com/api/bench-ping",
      "https://app.example.com/api/pos-check",
      "https://app.example.com/api/tags",
      "https://app.example.com/api/articles",
      "https://app.example.com/api/orders/42",
      "https://app.example.com/api/api/ping",
      "https://app.example.com/api-v2/orders",
      "https://app.example.com/v1/orders",
    ];
    for (const url of urls) {
      await host.fetch(url);
    }

    assert.deepEqual(
      harness.records.map((r) => ({ route: r.route, target_key: r.target_key })),
      [
        { route: "/", target_key: "api.root" },
        { route: "/api", target_key: "api.root" },
        { route: "/api", target_key: "api.root" },
        { route: "/API", target_key: "api.root" },
        { route: "/api/bench-ping", target_key: "api.bench-ping" },
        { route: "/api/pos-check", target_key: "api.pos-check" },
        { route: "/api/tags", target_key: "api.tags" },
        { route: "/api/articles", target_key: "api.articles" },
        { route: "/api/orders/:id", target_key: "api.orders.id" },
        { route: "/api/api/ping", target_key: "api.api.ping" },
        { route: "/api-v2/orders", target_key: "api.api-v2.orders" },
        { route: "/v1/orders", target_key: "api.v1.orders" },
      ],
    );

    recorder.stop();
  });

  it("DomKeyOnlyRecorder coalesces input + change on text controls while preserving select/checkbox/radio (F-16)", () => {
    const bus = createFakeEventTarget<DomEventLike>();
    const harness = createContextHarness();
    const recorder = new DomKeyOnlyRecorder({ target: bus.target as DomEventTargetLike });
    recorder.start(harness.ctx);

    const emailInput = createTrappedElement("INPUT", {
      type: "email",
      "data-ra-key": "bench.email_input",
    });
    const emailInputRerendered = createTrappedElement("INPUT", {
      type: "email",
      "data-ra-key": "bench.email_input",
    });
    const notesTextarea = createTrappedElement("TEXTAREA", {
      "data-ra-key": "bench.notes",
    });
    const selectEl = createTrappedElement("SELECT", {
      "data-ra-key": "bench.role_select",
    });
    const checkboxEl = createTrappedElement("INPUT", {
      type: "checkbox",
      "data-ra-key": "bench.agree_check",
    });
    const radioEl = createTrappedElement("INPUT", {
      type: "radio",
      "data-ra-key": "bench.plan_radio",
    });
    const submitBtn = createTrappedElement("BUTTON", {
      "data-ra-key": "bench.submit_btn",
    });
    const unkeyedDiv = createTrappedElement("DIV", {});

    // input + input + unkeyed click + change on same target_key coalesces to 1 breadcrumb
    bus.dispatch("input", createTrappedEvent(emailInput));
    bus.dispatch("input", createTrappedEvent(emailInput));
    bus.dispatch("click", createTrappedEvent(unkeyedDiv));
    bus.dispatch("change", createTrappedEvent(emailInputRerendered));

    // Fresh input + change after previous edit completed emits a new interaction
    bus.dispatch("input", createTrappedEvent(emailInput));
    bus.dispatch("change", createTrappedEvent(emailInput));

    // Switching to another control resets coalescing
    bus.dispatch("input", createTrappedEvent(notesTextarea));
    bus.dispatch("change", createTrappedEvent(notesTextarea));
    bus.dispatch("click", createTrappedEvent(submitBtn));
    bus.dispatch("input", createTrappedEvent(notesTextarea));
    bus.dispatch("change", createTrappedEvent(notesTextarea));

    // select, checkbox, radio change events are always preserved
    bus.dispatch("change", createTrappedEvent(selectEl));
    bus.dispatch("change", createTrappedEvent(selectEl));
    bus.dispatch("change", createTrappedEvent(checkboxEl));
    bus.dispatch("change", createTrappedEvent(radioEl));

    assert.deepEqual(
      harness.records.map((r) => ({ action: r.action, target_key: r.target_key })),
      [
        { action: "input.interacted", target_key: "bench.email_input" },
        { action: "input.interacted", target_key: "bench.email_input" },
        { action: "input.interacted", target_key: "bench.notes" },
        { action: "click", target_key: "bench.submit_btn" },
        { action: "input.interacted", target_key: "bench.notes" },
        { action: "input.interacted", target_key: "bench.role_select" },
        { action: "input.interacted", target_key: "bench.role_select" },
        { action: "input.interacted", target_key: "bench.agree_check" },
        { action: "input.interacted", target_key: "bench.plan_radio" },
      ],
    );

    recorder.stop();
  });

  it("NavigationRecorder preserves hash routes and deduplicates consecutive identical routes (F-16)", () => {
    const bus = createFakeEventTarget<unknown>();
    let locationState: { pathname: string; href?: string; hash?: string } = {
      pathname: "/",
      hash: "#/active",
    };

    const target: NavigationTargetLike = {
      ...bus.target,
      get location() {
        return locationState;
      },
    };

    const harness = createContextHarness();
    const recorder = new NavigationRecorder({ target, record_initial: true });
    recorder.start(harness.ctx);

    // Consecutive hashchange + popstate on #/active emit nothing extra
    bus.dispatch("hashchange", {});
    bus.dispatch("popstate", {});

    // Navigate to #/completed via href with query secret
    locationState = {
      pathname: "/",
      href: "https://app.example.com/#/completed?token=secret123",
    };
    bus.dispatch("hashchange", {});
    bus.dispatch("popstate", {});

    // Navigate to #/users/42
    locationState = {
      pathname: "/",
      href: "https://app.example.com/#/users/42?email=alice@example.com#section",
    };
    bus.dispatch("hashchange", {});

    // Back to #/active emits again because route changed
    locationState = { pathname: "/", hash: "#/active" };
    bus.dispatch("hashchange", {});

    // Root hash #/
    locationState = { pathname: "/", href: "https://app.example.com/#/" };
    bus.dispatch("hashchange", {});
    bus.dispatch("popstate", {});

    const serialized = JSON.stringify(harness.records);
    assert.equal(serialized.includes("secret123"), false);
    assert.equal(serialized.includes("alice@example.com"), false);

    for (const rec of harness.records) {
      assert.ok(rec.route !== undefined && PARAMETERIZED_ROUTE_RE.test(rec.route));
    }

    assert.deepEqual(
      harness.records.map((r) => ({ route: r.route, target_key: r.target_key })),
      [
        { route: "/active", target_key: "route.active" },
        { route: "/completed", target_key: "route.completed" },
        { route: "/users/:id", target_key: "route.users.id" },
        { route: "/active", target_key: "route.active" },
        { route: "/", target_key: "route.root" },
      ],
    );

    recorder.stop();
  });
});
