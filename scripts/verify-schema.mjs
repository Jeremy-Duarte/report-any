#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA_PATH = join(ROOT, "schema", "report.v1.json");
const EXAMPLES_DIR = join(ROOT, "schema", "examples");
const SNAKE_CASE_RE = /^[a-z][a-z0-9_]*$/;

const errors = [];

function checkSchemaStructure(schema) {
  if (schema.$schema !== "https://json-schema.org/draft/2020-12/schema") {
    errors.push(`$schema invalido: esperado Draft 2020-12, obtenido "${String(schema.$schema)}"`);
  }

  const defs = schema.$defs ?? {};
  let patternCount = 0;
  let refCount = 0;
  let propCount = 0;

  function walk(node, path) {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${path}[${i}]`);
      }
      return;
    }

    if (node === null || typeof node !== "object") {
      return;
    }

    if (typeof node.pattern === "string") {
      patternCount += 1;
      try {
        // ECMA-262 strict unicode flag compilation check
        new RegExp(node.pattern, "u");
      } catch (err) {
        errors.push(`Regex invalida en ${path}.pattern: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (typeof node.$ref === "string") {
      refCount += 1;
      if (!node.$ref.startsWith("#/$defs/")) {
        errors.push(`$ref inesperado en ${path}: "${node.$ref}"`);
      } else {
        const defName = node.$ref.slice("#/$defs/".length);
        if (!(defName in defs)) {
          errors.push(`$ref roto en ${path}: "${node.$ref}" no existe en $defs`);
        }
      }
    }

    if (node.properties && typeof node.properties === "object" && !Array.isArray(node.properties)) {
      for (const key of Object.keys(node.properties)) {
        propCount += 1;
        if (!SNAKE_CASE_RE.test(key)) {
          errors.push(`Propiedad no snake_case en ${path}.properties: "${key}"`);
        }
      }
    }

    for (const [k, v] of Object.entries(node)) {
      walk(v, `${path}.${k}`);
    }
  }

  walk(schema, "$");
  return { patternCount, refCount, propCount };
}

async function checkExamples() {
  const { DefaultScrubberPlugin, validateReport } = await import(
    "../packages/core/dist/src/index.js"
  );
  const scrubber = new DefaultScrubberPlugin();

  const files = readdirSync(EXAMPLES_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();

  if (files.length === 0) {
    errors.push("No se encontraron ejemplos en schema/examples/.");
    return 0;
  }

  for (const name of files) {
    const filePath = join(EXAMPLES_DIR, name);
    const payload = JSON.parse(readFileSync(filePath, "utf8"));
    const result = validateReport(payload);

    if (name.startsWith("valid-")) {
      if (!result.valid) {
        errors.push(
          `Ejemplo valido rechazado (${name}): ${result.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`,
        );
        continue;
      }

      const scrubbed = scrubber.scrub(payload);
      if (scrubbed.redaction_count > 0) {
        errors.push(
          `Ejemplo valido contiene fugas detectadas por DefaultScrubberPlugin (${name}): ${scrubbed.redacted_rules.join(", ")}`,
        );
      }
    } else if (name.startsWith("invalid-")) {
      if (result.valid) {
        errors.push(`Ejemplo invalido fue aceptado incorrectamente (${name}).`);
      }
    } else {
      errors.push(`Prefijo de fixture desconocido en schema/examples/: "${name}"`);
    }
  }

  return files.length;
}

const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));
const stats = checkSchemaStructure(schema);
const exampleCount = await checkExamples();

if (errors.length > 0) {
  process.stderr.write("verify:schema FALLO:\n");
  for (const err of errors) {
    process.stderr.write(`  - ${err}\n`);
  }
  process.exit(1);
}

process.stdout.write(
  `verify:schema OK: ${stats.propCount} propiedades snake_case, ${stats.patternCount} regex ECMA-262 (/u), ${stats.refCount} refs, ${exampleCount} ejemplos verificados.\n`,
);
