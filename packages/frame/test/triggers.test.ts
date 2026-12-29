import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bindGlobalShortcut,
  detectShortcutPlatform,
  matchesShortcut,
  parseShortcut,
  type KeyboardEventLike,
  type KeyboardEventTargetLike,
} from "../src/triggers.js";

function createTarget(): {
  target: KeyboardEventTargetLike;
  emit(event: KeyboardEventLike): void;
  count(): number;
} {
  const listeners = new Set<(event: KeyboardEventLike) => void>();
  return {
    target: {
      addEventListener(type, listener) {
        if (type === "keydown") {
          listeners.add(listener);
        }
      },
      removeEventListener(type, listener) {
        if (type === "keydown") {
          listeners.delete(listener);
        }
      },
    },
    emit(event) {
      for (const listener of Array.from(listeners)) {
        listener(event);
      }
    },
    count() {
      return listeners.size;
    },
  };
}

function createNode(opts: { ignored?: boolean; parent?: unknown } = {}): Record<string, unknown> {
  const node: Record<string, unknown> = {
    parentElement: opts.parent ?? null,
    hasAttribute: (name: string) => name === "data-ra-ignore" && Boolean(opts.ignored),
    getAttribute: (name: string) =>
      name === "data-ra-ignore" && opts.ignored ? "" : null,
    closest: (selector: string) => {
      if (selector === "[data-ra-ignore]") {
        let current: Record<string, unknown> | null = node;
        while (current) {
          if ((current.hasAttribute as (n: string) => boolean)("data-ra-ignore")) {
            return current;
          }
          current = current.parentElement as Record<string, unknown> | null;
        }
      }
      return null;
    },
  };
  return node;
}

describe("triggers (global shortcut)", () => {
  it("parses Mod+Shift+B, custom combos, none, and rejects malformed values", () => {
    assert.deepEqual(parseShortcut("Mod+Shift+B"), {
      mod: true,
      ctrl: false,
      meta: false,
      shift: true,
      alt: false,
      key: "b",
    });
    assert.equal(parseShortcut("none"), null);
    assert.equal(parseShortcut("NONE"), null);
    assert.equal(parseShortcut("   "), null);
    assert.equal(parseShortcut("Ctrl+Shift"), null);
    assert.equal(parseShortcut("Ctrl+A+B"), null);
    assert.equal(parseShortcut("Ctrl++B"), null);
  });

  it("matches Ctrl+Shift+B on Linux/Windows and Cmd+Shift+B on macOS", () => {
    const parsed = parseShortcut("Mod+Shift+B");
    assert.ok(parsed);

    assert.equal(detectShortcutPlatform({ platform: "MacIntel" }), "mac");
    assert.equal(detectShortcutPlatform({ platform: "Linux x86_64" }), "other");

    assert.equal(
      matchesShortcut({ key: "B", ctrlKey: true, shiftKey: true }, parsed, "other"),
      true,
    );
    assert.equal(
      matchesShortcut({ key: "B", metaKey: true, shiftKey: true }, parsed, "other"),
      false,
    );
    assert.equal(
      matchesShortcut({ key: "B", metaKey: true, shiftKey: true }, parsed, "mac"),
      true,
    );
    assert.equal(
      matchesShortcut({ key: "B", ctrlKey: true, shiftKey: true }, parsed, "mac"),
      false,
    );
    assert.equal(
      matchesShortcut(
        { key: "B", ctrlKey: true, shiftKey: true, defaultPrevented: true },
        parsed,
        "other",
      ),
      false,
    );
  });

  it("disables listener when shortcut is none and cleans up idempotently", () => {
    const bus = createTarget();
    let triggered = 0;
    const offNone = bindGlobalShortcut({
      shortcut: "none",
      target: bus.target,
      onTrigger: () => {
        triggered += 1;
      },
    });
    assert.equal(bus.count(), 0);
    offNone();

    const off = bindGlobalShortcut({
      shortcut: "Mod+Shift+B",
      target: bus.target,
      platform: "other",
      onTrigger: () => {
        triggered += 1;
      },
    });
    assert.equal(bus.count(), 1);

    let prevented = false;
    bus.emit({
      key: "b",
      ctrlKey: true,
      shiftKey: true,
      target: createNode(),
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(triggered, 1);
    assert.equal(prevented, true);

    off();
    off();
    assert.equal(bus.count(), 0);

    bus.emit({ key: "b", ctrlKey: true, shiftKey: true, target: createNode() });
    assert.equal(triggered, 1);
  });

  it("ignores shortcut when event.target or document.activeElement is inside [data-ra-ignore]", () => {
    const bus = createTarget();
    const ignoredContainer = createNode({ ignored: true });
    const ignoredChild = createNode({ parent: ignoredContainer });
    const normalNode = createNode();

    let activeEl: unknown = normalNode;
    let triggered = 0;

    const off = bindGlobalShortcut({
      shortcut: "Mod+Shift+B",
      target: bus.target,
      document: {
        get activeElement() {
          return activeEl;
        },
      },
      platform: "other",
      onTrigger: () => {
        triggered += 1;
      },
    });

    // Blocked by event.target inside [data-ra-ignore]
    bus.emit({ key: "b", ctrlKey: true, shiftKey: true, target: ignoredChild });
    assert.equal(triggered, 0);

    // Blocked by document.activeElement inside [data-ra-ignore]
    activeEl = ignoredChild;
    bus.emit({ key: "b", ctrlKey: true, shiftKey: true, target: normalNode });
    assert.equal(triggered, 0);

    // Allowed outside [data-ra-ignore]
    activeEl = normalNode;
    bus.emit({ key: "b", ctrlKey: true, shiftKey: true, target: normalNode });
    assert.equal(triggered, 1);

    off();
  });
});
