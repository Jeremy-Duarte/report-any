import { hexToBytes, hmacSha256Hex } from "../crypto/hmac.js";
import {
  DEFAULT_SALT_ROTATION_DAYS,
  MemorySaltAdapter,
  generateSaltRecord,
  isSaltExpired,
} from "./salt-storage.js";
import type {
  PseudonymNamespace,
  PseudonymizedSubject,
  PseudonymizerConfig,
  PseudonymousIdsInput,
  SaltRecord,
  SaltStorageAdapter,
} from "../types.js";

const NAMESPACE_PREFIX: Readonly<Record<PseudonymNamespace, string>> = {
  user: "usr",
  tenant: "tnt",
  entity: "ent",
  device: "dev",
};

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof globalThis.btoa === "function") {
    let bin = "";
    for (let i = 0; i < bytes.byteLength; i += 1) {
      bin += String.fromCharCode(bytes[i] ?? 0);
    }
    return globalThis.btoa(bin);
  }
  return Buffer.from(bytes).toString("base64");
}

export class Pseudonymizer {
  private readonly storage: SaltStorageAdapter;
  private readonly rotationIntervalDays: number | "session";
  private readonly now: () => number;
  private current: SaltRecord | null = null;
  private rotationCount = 0;

  constructor(config: PseudonymizerConfig = {}) {
    this.rotationIntervalDays = config.rotation_interval_days ?? DEFAULT_SALT_ROTATION_DAYS;
    if (
      this.rotationIntervalDays !== "session" &&
      (!Number.isFinite(this.rotationIntervalDays) || this.rotationIntervalDays <= 0)
    ) {
      throw new RangeError("rotation_interval_days must be a positive number or \"session\"");
    }
    // Session policy always uses ephemeral in-memory storage so the salt never persists across sessions.
    this.storage =
      this.rotationIntervalDays === "session"
        ? new MemorySaltAdapter()
        : (config.salt_storage ?? new MemorySaltAdapter());
    this.now = config.now ?? (() => Date.now());
  }

  private async ensureActiveSalt(): Promise<SaltRecord> {
    const nowMs = this.now();
    if (this.current && !isSaltExpired(this.current, this.rotationIntervalDays, nowMs)) {
      return this.current;
    }

    if (this.current === null) {
      const loaded = await this.storage.load();
      if (loaded && !isSaltExpired(loaded, this.rotationIntervalDays, nowMs)) {
        this.current = loaded;
        return loaded;
      }
    }

    this.rotationCount += 1;
    const fresh = generateSaltRecord(nowMs, this.rotationCount);
    await this.storage.save(fresh);
    this.current = fresh;
    return fresh;
  }

  async rotateSalt(): Promise<{ epoch: string }> {
    this.rotationCount += 1;
    const fresh = generateSaltRecord(this.now(), this.rotationCount);
    await this.storage.save(fresh);
    this.current = fresh;
    return { epoch: fresh.epoch };
  }

  async getCurrentEpoch(): Promise<string> {
    const active = await this.ensureActiveSalt();
    return active.epoch;
  }

  async deriveToken(namespace: PseudonymNamespace, rawId: string): Promise<string> {
    const normalized = rawId.trim();
    if (normalized.length === 0) {
      throw new Error(`rawId for namespace "${namespace}" must not be empty`);
    }
    const active = await this.ensureActiveSalt();
    const saltBytes = hexToBytes(active.salt_hex);
    const input = `ra-pseudo:v1:${namespace}:${normalized}`;
    const digest = await hmacSha256Hex(saltBytes, input);
    return `${NAMESPACE_PREFIX[namespace]}_${digest.slice(0, 12)}`;
  }

  async pseudonymizeSubject(ids: PseudonymousIdsInput): Promise<PseudonymizedSubject> {
    const active = await this.ensureActiveSalt();
    const subject: PseudonymizedSubject = {};

    if (ids.user_id !== undefined && ids.user_id.trim().length > 0) {
      subject.user_token = await this.deriveToken("user", ids.user_id);
    }
    if (ids.tenant_id !== undefined && ids.tenant_id.trim().length > 0) {
      subject.tenant_token = await this.deriveToken("tenant", ids.tenant_id);
    }
    if (ids.entity_id !== undefined && ids.entity_id.trim().length > 0) {
      subject.entity_token = await this.deriveToken("entity", ids.entity_id);
    }
    if (ids.device_id !== undefined && ids.device_id.trim().length > 0) {
      subject.device_token = await this.deriveToken("device", ids.device_id);
    }

    subject.salt_epoch = active.epoch;
    return subject;
  }

  /**
   * Provides active salt representations strictly to DefaultScrubberPlugin's local_salt_leak rule.
   */
  getLeakDetectionSecrets(): readonly string[] {
    if (!this.current) {
      return [];
    }
    const rawHex = this.current.salt_hex;
    const rawBytes = hexToBytes(rawHex);
    const base64 = bytesToBase64(rawBytes);
    const base64Url = base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    return [rawHex, rawHex.toUpperCase(), base64, base64Url];
  }

  toJSON(): { epoch: string | null; rotation_interval_days: number | "session" } {
    return {
      epoch: this.current ? this.current.epoch : null,
      rotation_interval_days: this.rotationIntervalDays,
    };
  }
}
