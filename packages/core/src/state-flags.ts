import {
  SAFE_STATE_FLAG_KEY_RE,
  SAFE_STATE_FLAG_STRING_RE,
  SEMVER_RE,
  isForbiddenKey,
} from "./privacy/invariants.js";
import type { StateFlagRule, StateFlags, StateFlagsRegistryConfig } from "./types.js";

const MAX_STATE_FLAGS = 24;

export const BUILTIN_STATE_FLAG_RULES: Readonly<Record<string, StateFlagRule>> = {
  offline: { type: "boolean" },
  profile: {
    type: "enum",
    values: [
      "desktop",
      "tablet",
      "mobile",
      "kiosk",
      "pos-terminal",
      "headless",
      "low-end",
      "standard",
      "high-end",
    ],
  },
  low_ram: { type: "boolean" },
  app_version: { type: "semver" },
};

function matchesRule(value: unknown, rule: StateFlagRule): value is boolean | string {
  if (rule.type === "boolean") {
    return typeof value === "boolean";
  }
  if (rule.type === "semver") {
    return typeof value === "string" && SEMVER_RE.test(value);
  }
  return (
    typeof value === "string" &&
    SAFE_STATE_FLAG_STRING_RE.test(value) &&
    rule.values.includes(value)
  );
}

export class StateFlagsRegistry {
  private readonly rules = new Map<string, StateFlagRule>();
  private readonly values = new Map<string, boolean | string>();

  constructor(config: StateFlagsRegistryConfig = {}) {
    for (const [key, rule] of Object.entries(BUILTIN_STATE_FLAG_RULES)) {
      this.rules.set(key, rule);
    }

    if (config.allowed_flags) {
      for (const [key, rule] of Object.entries(config.allowed_flags)) {
        this.register(key, rule);
      }
    }

    if (config.initial) {
      for (const [key, value] of Object.entries(config.initial)) {
        if (value !== undefined) {
          this.set(key, value);
        }
      }
    }
  }

  register(key: string, rule: StateFlagRule): boolean {
    if (!SAFE_STATE_FLAG_KEY_RE.test(key) || isForbiddenKey(key)) {
      return false;
    }
    if (key in BUILTIN_STATE_FLAG_RULES) {
      return false;
    }
    this.rules.set(key, rule);
    return true;
  }

  set(key: string, value: boolean | string): boolean {
    const rule = this.rules.get(key);
    if (!rule || isForbiddenKey(key)) {
      return false;
    }
    if (!matchesRule(value, rule)) {
      return false;
    }
    if (!this.values.has(key) && this.values.size >= MAX_STATE_FLAGS) {
      return false;
    }
    this.values.set(key, value);
    return true;
  }

  delete(key: string): void {
    this.values.delete(key);
  }

  get(key: string): boolean | string | undefined {
    return this.values.get(key);
  }

  has(key: string): boolean {
    return this.values.has(key);
  }

  toObject(): StateFlags {
    const out: StateFlags = {};
    for (const [k, v] of this.values.entries()) {
      out[k] = v;
    }
    return out;
  }
}
