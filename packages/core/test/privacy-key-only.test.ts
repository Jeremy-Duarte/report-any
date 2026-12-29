import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PARAMETERIZED_ROUTE_RE } from "../src/privacy/invariants.js";
import { resolveTargetKey } from "../src/privacy/key-resolver.js";
import { sanitizeRoute } from "../src/privacy/route-sanitizer.js";
import type { KeyResolverElement } from "../src/types.js";

const DANGEROUS_PROPS = [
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

function createTrappedElement(
  tagName: string,
  attrs: Record<string, string>,
  ancestors: { selector: string; element?: KeyResolverElement }[] = [],
): KeyResolverElement {
  const base: Record<string, unknown> = {
    tagName,
    getAttribute(name: string): string | null {
      return name in attrs ? (attrs[name] ?? null) : null;
    },
    closest(selector: string): KeyResolverElement | null {
      if (selector === "[data-ra-ignore]" && "data-ra-ignore" in attrs) {
        return proxied;
      }
      if (selector === "[data-ra-key]" && "data-ra-key" in attrs) {
        return proxied;
      }
      for (const anc of ancestors) {
        if (anc.selector === selector) {
          return anc.element ?? proxied;
        }
      }
      return null;
    },
  };

  for (const prop of DANGEROUS_PROPS) {
    Object.defineProperty(base, prop, {
      enumerable: true,
      get() {
        throw new Error(`PRIVACY_VIOLATION: accessed dangerous DOM property "${prop}"`);
      },
    });
  }

  const proxied = new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && DANGEROUS_PROPS.includes(prop)) {
        throw new Error(`PRIVACY_VIOLATION: accessed dangerous DOM property "${prop}"`);
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as KeyResolverElement;

  return proxied;
}

describe("resolveTargetKey (Key-Only default-deny)", () => {
  it("never reads dangerous DOM getters under any policy", () => {
    const input = createTrappedElement("INPUT", {
      type: "text",
      name: "search_query",
      id: "search-input",
    });

    assert.equal(resolveTargetKey(input), null);
    assert.deepEqual(
      resolveTargetKey(input, {
        key_policy: "strict-allowlist",
        allowed_keys: ["search_query"],
      }),
      { target_key: "search_query", target_source: "name" },
    );

    const keyed = createTrappedElement("INPUT", {
      type: "password",
      "data-ra-key": "auth.password_input",
    });
    assert.deepEqual(resolveTargetKey(keyed), {
      target_key: "auth.password_input",
      target_source: "data-ra-key",
    });

    const btn = createTrappedElement("BUTTON", {});
    assert.deepEqual(resolveTargetKey(btn, { unkeyed_behavior: "anonymous-tag" }), {
      target_key: "unkeyed.button",
      target_source: "anonymous",
    });
  });

  it("drops immediately when inside [data-ra-ignore]", () => {
    const el = createTrappedElement(
      "BUTTON",
      { "data-ra-key": "checkout.pay_btn" },
      [{ selector: "[data-ra-ignore]" }],
    );
    assert.equal(resolveTargetKey(el, { unkeyed_behavior: "anonymous-tag" }), null);
  });

  it("drops sensitive inputs without explicit data-ra-key even under strict-allowlist", () => {
    const pwd = createTrappedElement("INPUT", {
      type: "password",
      name: "pwd_field",
    });
    assert.equal(
      resolveTargetKey(pwd, {
        key_policy: "strict-allowlist",
        allowed_keys: ["pwd_field"],
        unkeyed_behavior: "anonymous-tag",
      }),
      null,
    );

    const cc = createTrappedElement("INPUT", {
      type: "text",
      autocomplete: "cc-number",
      name: "card_field",
    });
    assert.equal(
      resolveTargetKey(cc, {
        key_policy: "strict-allowlist",
        allowed_keys: ["card_field"],
      }),
      null,
    );

    const sensitive = createTrappedElement("INPUT", {
      type: "text",
      "data-ra-sensitive": "",
      id: "pin_field",
    });
    assert.equal(
      resolveTargetKey(sensitive, {
        key_policy: "strict-allowlist",
        allowed_keys: ["pin_field"],
      }),
      null,
    );
  });

  it("resolves strict-allowlist name before id and rejects invalid SemanticKeys", () => {
    const el = createTrappedElement("INPUT", {
      name: "checkout_email_slot",
      id: "checkout_fallback_id",
    });
    assert.deepEqual(
      resolveTargetKey(el, {
        key_policy: "strict-allowlist",
        allowed_key_prefixes: ["checkout_"],
      }),
      { target_key: "checkout_email_slot", target_source: "name" },
    );

    const byId = createTrappedElement("INPUT", {
      name: "Invalid Uppercase",
      id: "form.city_input",
    });
    assert.deepEqual(
      resolveTargetKey(byId, {
        key_policy: "strict-allowlist",
        allowed_keys: ["form.city_input"],
      }),
      { target_key: "form.city_input", target_source: "id" },
    );
  });

  it("forbids anonymous-tag on editable elements", () => {
    for (const el of [
      createTrappedElement("INPUT", { type: "text" }),
      createTrappedElement("TEXTAREA", {}),
      createTrappedElement("SELECT", {}),
      createTrappedElement("DIV", { contenteditable: "true" }),
      createTrappedElement("DIV", { contenteditable: "" }),
    ]) {
      assert.equal(resolveTargetKey(el, { unkeyed_behavior: "anonymous-tag" }), null);
    }

    const nonEditable = createTrappedElement("A", {});
    assert.deepEqual(resolveTargetKey(nonEditable, { unkeyed_behavior: "anonymous-tag" }), {
      target_key: "unkeyed.a",
      target_source: "anonymous",
    });
  });
});

describe("sanitizeRoute", () => {
  it("strips origin, credentials, query string, and hash", () => {
    assert.equal(
      sanitizeRoute("https://user:secret@app.example.com/orders/42/pay?token=abc#section"),
      "/orders/:id/pay",
    );
  });

  it("matches explicit route_patterns before automatic parameterization", () => {
    assert.equal(
      sanitizeRoute("/orders/ORD-991/items/77?debug=1", ["/orders/:orderId/items/:itemId"]),
      "/orders/:orderId/items/:itemId",
    );
  });

  it("parameterizes uuid, id, hash, token, and email segments automatically", () => {
    assert.equal(
      sanitizeRoute(
        "/users/550e8400-e29b-41d4-a716-446655440000/items/12345/digest/0123456789abcdef0123/tok/abcdefghijklmnopqrstuvwxyz12345/mail/alice@example.com",
      ),
      "/users/:uuid/items/:id/digest/:hash/tok/:token/mail/:email",
    );
  });

  it("returns /:redacted_route when sanitized output fails ParameterizedRoute constraints", () => {
    const overlyLong = `/${Array.from({ length: 60 }, (_, i) => `segment${i}`).join("/")}`;
    assert.equal(sanitizeRoute(overlyLong), "/:redacted_route");
  });

  it("preserves SPA hash routes as valid ParameterizedRoute values while stripping plain fragments (F-16)", () => {
    const cases: Array<[string, string]> = [
      ["#/active", "/active"],
      ["https://app.example.com/#/completed", "/completed"],
      ["https://app.example.com/#/users/42?token=secret#top", "/users/:id"],
      ["https://app.example.com/#/", "/"],
      ["file:///home/alice/app/index.html#/orders/99?pin=1234", "/orders/:id"],
      ["#!/settings/42", "/settings/:id"],
      ["https://app.example.com/#access_token=secret123", "/"],
    ];

    for (const [raw, expected] of cases) {
      const sanitized = sanitizeRoute(raw);
      assert.equal(sanitized, expected, `unexpected sanitizeRoute(${raw})`);
      assert.equal(
        PARAMETERIZED_ROUTE_RE.test(sanitized),
        true,
        `expected "${sanitized}" to match ParameterizedRoute`,
      );
    }

    assert.equal(
      sanitizeRoute("#/orders/99/pay?debug=1", ["/orders/:orderId/pay"]),
      "/orders/:orderId/pay",
    );
  });
});
