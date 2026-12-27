#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import Ajv2020 from "ajv/dist/2020.js";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_LEVELS_PATH = path.join(MODULE_DIR, "levels.json");
export const DEFAULT_SCHEMA_PATH = path.join(MODULE_DIR, "levels.schema.json");
const DIGIT_PATTERN = /\d/u;

async function compileLevelsSchema(schemaPath = DEFAULT_SCHEMA_PATH) {
  const schema = JSON.parse(await readFile(schemaPath, "utf8"));
  const ajv = new Ajv2020({ strict: true, allErrors: true, validateFormats: false });
  return { ajv, validate: ajv.compile(schema) };
}

function formatSchemaErrors(errors) {
  return (errors ?? []).map(({ instancePath, message, params }) =>
    [instancePath || "/", message, params?.additionalProperty].filter(Boolean).join(" "),
  );
}

export async function validateModelLevels(levels, { schemaPath = DEFAULT_SCHEMA_PATH } = {}) {
  const { validate } = await compileLevelsSchema(schemaPath);
  const errors = [];
  if (!validate(levels)) {
    errors.push(...formatSchemaErrors(validate.errors));
  }
  if (levels !== null && typeof levels === "object" && !Array.isArray(levels)) {
    for (const [level, alias] of Object.entries(levels)) {
      if (level === "$schema") continue;
      if (typeof alias === "string" && DIGIT_PATTERN.test(alias)) {
        errors.push(
          `/${level} must name an unversioned model alias without digits (${JSON.stringify(alias)})`,
        );
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export async function loadModelLevels(
  filePath = DEFAULT_LEVELS_PATH,
  { schemaPath = DEFAULT_SCHEMA_PATH } = {},
) {
  const levels = JSON.parse(await readFile(filePath, "utf8"));
  const result = await validateModelLevels(levels, { schemaPath });
  if (!result.ok) {
    throw new Error(`${filePath}: ${result.errors.join("; ")}`);
  }
  return levels;
}

function resolveLevelsPath(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string" },
      file: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.root !== undefined && values.root.trim() === "") {
    throw new Error("--root requires a non-empty directory path");
  }
  if (values.file !== undefined) {
    if (values.file.trim() === "") {
      throw new Error("--file requires a non-empty file path");
    }
    const baseDir = values.root ? path.resolve(values.root) : process.cwd();
    return path.resolve(baseDir, values.file);
  }
  if (values.root !== undefined) {
    return path.resolve(values.root, "components/model-routing/levels.json");
  }
  return DEFAULT_LEVELS_PATH;
}

async function main() {
  const filePath = resolveLevelsPath(process.argv.slice(2));
  const levels = await loadModelLevels(filePath);
  const levelCount = Object.keys(levels).filter((key) => key !== "$schema").length;
  process.stdout.write(`model-routing: ${levelCount} level(s) valid.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
