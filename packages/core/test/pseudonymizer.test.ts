import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DefaultScrubberPlugin } from "../src/privacy/default-scrubber.js";
import { PSEUDONYM_TOKEN_RE } from "../src/privacy/invariants.js";
import { Pseudonymizer } from "../src/privacy/pseudonymizer.js";
import {
  LOCAL_STORAGE_SALT_KEY,
  LocalStorageSaltAdapter,
  MemorySaltAdapter,
  type StorageLike,
} from "../src/privacy/salt-storage.js";

function createFakeLocalStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

describe("Pseudonymizer & SaltStorageAdapter", () => {
  it("derives deterministic prefixed tokens without leaking raw IDs or salt", async () => {
    const storage = new MemorySaltAdapter();
    const p1 = new Pseudonymizer({ salt_storage: storage });

    const s1 = await p1.pseudonymizeSubject({
      user_id: "alice-raw-id",
      tenant_id: "acme-corp-99",
      entity_id: "invoice-445",
      device_id: "pos-box-7",
    });
    const s2 = await p1.pseudonymizeSubject({
      user_id: "alice-raw-id",
      tenant_id: "acme-corp-99",
      entity_id: "invoice-445",
      device_id: "pos-box-7",
    });

    assert.deepEqual(s1, s2);
    assert.match(s1.user_token ?? "", /^usr_[0-9a-f]{12}$/);
    assert.match(s1.tenant_token ?? "", /^tnt_[0-9a-f]{12}$/);
    assert.match(s1.entity_token ?? "", /^ent_[0-9a-f]{12}$/);
    assert.match(s1.device_token ?? "", /^dev_[0-9a-f]{12}$/);
    assert.equal(PSEUDONYM_TOKEN_RE.test(s1.user_token ?? ""), true);

    const serialized = JSON.stringify({ subject: s1, meta: p1.toJSON() });
    assert.equal(serialized.includes("alice-raw-id"), false);
    assert.equal(serialized.includes("acme-corp-99"), false);
    for (const secret of p1.getLeakDetectionSecrets()) {
      assert.equal(serialized.includes(secret), false);
    }

    const scrubber = new DefaultScrubberPlugin({
      local_secrets: () => p1.getLeakDetectionSecrets(),
    });
    const leakSecret = p1.getLeakDetectionSecrets()[0] ?? "";
    const scrubbed = scrubber.scrub({ note: `oops ${leakSecret}` });
    assert.equal(scrubbed.value.note, "oops [REDACTED:salt]");
    assert.equal(scrubbed.redacted_rules.includes("local_salt_leak"), true);
  });

  it("rotates salt automatically after 90 days by default and supports manual rotation", async () => {
    let clockMs = Date.parse("2026-01-01T00:00:00Z");
    const storage = new MemorySaltAdapter();
    const pseudo = new Pseudonymizer({
      salt_storage: storage,
      now: () => clockMs,
    });

    const initialToken = await pseudo.deriveToken("user", "user-123");
    const initialEpoch = await pseudo.getCurrentEpoch();

    // Advance 89 days: must stay identical.
    clockMs += 89 * 24 * 60 * 60 * 1000;
    assert.equal(await pseudo.deriveToken("user", "user-123"), initialToken);

    // Advance 1 more day (90 days total): must rotate.
    clockMs += 1 * 24 * 60 * 60 * 1000;
    const rotatedToken = await pseudo.deriveToken("user", "user-123");
    const rotatedEpoch = await pseudo.getCurrentEpoch();
    assert.notEqual(rotatedToken, initialToken);
    assert.notEqual(rotatedEpoch, initialEpoch);

    // Manual rotation changes token and epoch immediately.
    const manual = await pseudo.rotateSalt();
    const afterManualToken = await pseudo.deriveToken("user", "user-123");
    assert.notEqual(afterManualToken, rotatedToken);
    assert.notEqual(manual.epoch, rotatedEpoch);
  });

  it("forces ephemeral in-memory storage under session policy", async () => {
    const fakeLs = createFakeLocalStorage();
    const lsAdapter = new LocalStorageSaltAdapter(fakeLs);
    const sessionPseudo = new Pseudonymizer({
      salt_storage: lsAdapter,
      rotation_interval_days: "session",
    });

    const token = await sessionPseudo.deriveToken("user", "u1");
    assert.match(token, /^usr_[0-9a-f]{12}$/);
    assert.equal(fakeLs.store.size, 0);

    // Persistent default stores strictly under isolated __report_any_salt_v1__ key.
    const persistent = new Pseudonymizer({ salt_storage: lsAdapter });
    await persistent.deriveToken("user", "u1");
    assert.deepEqual(Array.from(fakeLs.store.keys()), [LOCAL_STORAGE_SALT_KEY]);
  });
});
