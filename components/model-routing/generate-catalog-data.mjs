#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { DEFAULT_CATALOG_PATH, DEFAULT_SWITCHES_PATH, loadCatalog } from "./catalog.mjs";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_OUTPUT_PATH = path.join(MODULE_DIR, "catalog-data.ts");
export const MAX_GENERATED_LINE_LENGTH = 80;

export function renderCatalogData(catalog) {
  const activeModels = catalog.models.filter((model) => model.status !== "deprecated");
  const lines = [
    "// Generated from standards/components/model-routing/catalog.json.",
    "// Do not edit directly; run components/model-routing/generate-catalog-data.mjs.",
    "",
    `export const MODEL_CATALOG_UPDATED_AT = ${JSON.stringify(catalog.catalogUpdatedAt)};`,
    "",
    "export const MODEL_CATALOG_ENTRIES = [",
  ];
  for (const model of activeModels) {
    lines.push("  {");
    lines.push(`    id: ${JSON.stringify(model.id)},`);
    lines.push(`    provider: ${JSON.stringify(model.provider)},`);
    lines.push(`    tier: ${JSON.stringify(model.capabilityTier)},`);
    lines.push(`    supportsEffort: ${JSON.stringify(model.supportsEffort)},`);
    lines.push(`    defaultMaxContextTokens: ${JSON.stringify(model.contextWindowTokens)},`);
    lines.push("  },");
  }
  lines.push("] as const;");

  for (const [index, line] of lines.entries()) {
    if (line.length > MAX_GENERATED_LINE_LENGTH) {
      throw new Error(
        `Generated catalog-data.ts line ${index + 1} exceeds ${MAX_GENERATED_LINE_LENGTH} cols (${line.length}): ${line}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function generateCatalogData({
  catalogPath = DEFAULT_CATALOG_PATH,
  switchesPath = DEFAULT_SWITCHES_PATH,
} = {}) {
  const catalog = await loadCatalog(catalogPath, switchesPath);
  return {
    catalog,
    content: renderCatalogData(catalog),
  };
}

async function main() {
  const mode = process.argv[2] ?? "check";
  const { catalog, content } = await generateCatalogData();
  if (mode === "write") {
    await writeFile(DEFAULT_OUTPUT_PATH, content, "utf8");
    const count = catalog.models.filter((model) => model.status !== "deprecated").length;
    process.stdout.write(
      `model-routing: wrote ${count} entries to components/model-routing/catalog-data.ts\n`,
    );
    return;
  }
  if (mode === "check") {
    let committed;
    try {
      committed = await readFile(DEFAULT_OUTPUT_PATH, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
      process.stderr.write(
        "drift: components/model-routing/catalog-data.ts is missing.\n" +
          "Run `node components/model-routing/generate-catalog-data.mjs write` and commit the result.\n",
      );
      process.exit(1);
    }
    if (committed !== content) {
      process.stderr.write(
        "drift: components/model-routing/catalog-data.ts differs from catalog.json.\n" +
          "Run `node components/model-routing/generate-catalog-data.mjs write` and commit the result.\n",
      );
      process.exit(1);
    }
    process.stdout.write("model-routing: catalog-data.ts matches catalog.json\n");
    return;
  }
  process.stderr.write(`usage: generate-catalog-data.mjs [check|write], got ${mode}\n`);
  process.exit(2);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
