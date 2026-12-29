import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const HOOK_PATH = join(REPO_ROOT, ".githooks", "commit-msg");
const tempDir = mkdtempSync(join(tmpdir(), "report-any-commit-hook-"));

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function runHook(message: string): { ok: boolean; stderr: string } {
  const msgFile = join(tempDir, `msg-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
  writeFileSync(msgFile, message, "utf8");
  try {
    execFileSync(HOOK_PATH, [msgFile], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, stderr: "" };
  } catch (err) {
    const e = err as { stderr?: string };
    return { ok: false, stderr: e.stderr ?? "" };
  }
}

describe("commit-msg hook (COMMIT.md)", () => {
  it("accepts valid commit messages with bullets, acronyms, milestones, and optional Refs", () => {
    const msg = [
      "feat(privacy): agregar derivacion HMAC-SHA256 para hito M1",
      "",
      "- implementa seudonimizacion con prefijos usr_, tnt_, ent_ y dev_",
      "- agrega regla local_salt_leak en scrubber",
      "",
      "Refs: #1 | Spec: v1.1-M1",
      "",
    ].join("\n");
    assert.equal(runHook(msg).ok, true);

    const docsMsg = [
      "docs(docs): agregar AGENTS.md y llms.txt iniciales",
      "",
      "- documenta reglas de privacidad y CI",
    ].join("\n");
    assert.equal(runHook(docsMsg).ok, true);

    assert.equal(runHook("Merge pull request #1 from Jeremy-Duarte/feat/1-m1\n").ok, true);
  });

  it("rejects header > 72 characters", () => {
    const msg = [
      "feat(core): implementar una descripcion demasiado larga que excede el limite permitido de caracteres",
      "",
      "- detalle",
    ].join("\n");
    const res = runHook(msg);
    assert.equal(res.ok, false);
    assert.match(res.stderr, /72/);
  });

  it("rejects trailing period in header", () => {
    const msg = [
      "feat(core): implementar scrubber fail-closed.",
      "",
      "- detalle",
    ].join("\n");
    const res = runHook(msg);
    assert.equal(res.ok, false);
    assert.match(res.stderr, /punto final/);
  });

  it("rejects invalid type, invalid module, and capitalized regular Spanish words", () => {
    assert.equal(runHook("invalid(core): agregar algo\n\n- ok\n").ok, false);
    assert.equal(runHook("feat(unknown): agregar algo\n\n- ok\n").ok, false);
    assert.equal(runHook("feat(core): Agregar algo\n\n- ok\n").ok, false);
  });

  it("rejects single-line commits, missing blank line, missing bullets, and Co-authored-by", () => {
    assert.equal(runHook("feat(core): agregar algo\n").ok, false);
    assert.equal(runHook("feat(core): agregar algo\n- sin linea en blanco\n").ok, false);
    assert.equal(runHook("feat(core): agregar algo\n\nparrafo sin vineta\n").ok, false);
    assert.equal(
      runHook("feat(core): agregar algo\n\n- detalle\n\nCo-authored-by: Bot <bot@example.com>\n")
        .ok,
      false,
    );
    assert.equal(runHook("   \n# comentario git\n").ok, false);
  });
});
