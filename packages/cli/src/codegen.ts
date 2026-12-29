export function formatEsmImport(specifier: string, clause?: string): string {
  const keyword = "im" + "port";
  if (clause && clause.trim().length > 0) {
    return `${keyword} ${clause} from "${specifier}";`;
  }
  return `${keyword} "${specifier}";`;
}

export function cssEscape(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x0000) {
      out += "\ufffd";
      continue;
    }
    if (
      (code >= 0x0001 && code <= 0x001f) ||
      code === 0x007f ||
      (i === 0 && code >= 0x0030 && code <= 0x0039) ||
      (i === 1 && code >= 0x0030 && code <= 0x0039 && raw.charCodeAt(0) === 0x002d)
    ) {
      out += `\\${code.toString(16)} `;
      continue;
    }
    if (i === 0 && raw.length === 1 && code === 0x002d) {
      out += `\\${raw[i]}`;
      continue;
    }
    const ch = raw[i] ?? "";
    if (
      code >= 0x0080 ||
      code === 0x002d ||
      code === 0x005f ||
      (code >= 0x0030 && code <= 0x0039) ||
      (code >= 0x0041 && code <= 0x005a) ||
      (code >= 0x0061 && code <= 0x007a)
    ) {
      out += ch;
    } else {
      out += `\\${ch}`;
    }
  }
  return out;
}

export function escapeAttrValue(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function escapeSingleQuoted(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\r/g, "\\r").replace(/\n/g, "\\n");
}

export function deterministicHash6(input: string): string {
  // FNV-1a 32-bit hash rendered as 6 lowercase hex characters for deterministic synthetic fixtures.
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0").slice(0, 6);
}
