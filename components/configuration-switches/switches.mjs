#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_SWITCHES_PATH = path.join(MODULE_DIR, "switches.json");
const VALID_NAME = /^[A-Z][A-Z0-9_]*_(?:ENABLED|DISABLED)$/;
const VALID_SCOPES = new Set(["organization", "repository"]);
const VALID_KINDS = new Set([
  "safety-brake",
  "cost-gate",
  "capability-opt-in",
  "stage-opt-out",
  "circuit-breaker",
]);
const ORG_LOCKED_KINDS = new Set(["safety-brake", "cost-gate"]);

export const REQUIRED_CANONICAL_SWITCHES = [
  "AUTOMATION_LANES_ENABLED",
  "AUTOMATION_LANES_REPO_ENABLED",
  "METERED_API_KEYS_ENABLED",
  "LOCAL_CODEX_RUNNER_ENABLED",
  "LOCAL_GEMINI_RUNNER_ENABLED",
  "PR_REVIEW_DISABLED",
  "SECURITY_REVIEW_DISABLED",
  "ANTHROPIC_PROVIDER_DISABLED",
  "OPENAI_PROVIDER_DISABLED",
  "GOOGLE_PROVIDER_DISABLED",
];

function validateAliasList({ aliases, expectedSuffix, seenAliases, switchName, fieldName, hint }) {
  if (aliases === undefined) {
    return;
  }
  if (!Array.isArray(aliases) || aliases.length === 0) {
    throw new Error(`Switch ${switchName} ${fieldName} must be a non-empty array`);
  }
  for (const alias of aliases) {
    if (typeof alias !== "string" || !VALID_NAME.test(alias)) {
      throw new Error(
        `Switch ${switchName} has invalid ${fieldName} entry ${JSON.stringify(alias)}`,
      );
    }
    if (!alias.endsWith(expectedSuffix)) {
      throw new Error(
        `Switch ${switchName} ${fieldName} entry ${alias} must end with ${expectedSuffix}${hint}`,
      );
    }
    if (seenAliases.has(alias)) {
      throw new Error(`Duplicate alias ${alias} across switches`);
    }
    seenAliases.add(alias);
  }
}

function validateSwitchEntry(entry, seenNames, seenAliases) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error("Each switch entry must be an object");
  }
  if (typeof entry.name !== "string" || !VALID_NAME.test(entry.name)) {
    throw new Error(`Invalid switch name: ${JSON.stringify(entry.name)}`);
  }
  if (seenNames.has(entry.name)) {
    throw new Error(`Duplicate switch name: ${entry.name}`);
  }
  seenNames.add(entry.name);

  if (!VALID_SCOPES.has(entry.scope)) {
    throw new Error(`Switch ${entry.name} has invalid scope: ${entry.scope}`);
  }
  if (!VALID_KINDS.has(entry.kind)) {
    throw new Error(`Switch ${entry.name} has invalid kind: ${entry.kind}`);
  }
  if (entry.overrideScopes !== undefined) {
    if (
      !Array.isArray(entry.overrideScopes) ||
      entry.overrideScopes.length === 0 ||
      new Set(entry.overrideScopes).size !== entry.overrideScopes.length ||
      entry.overrideScopes.some((scope) => !VALID_SCOPES.has(scope))
    ) {
      throw new Error(`Switch ${entry.name} has invalid overrideScopes`);
    }
    if (entry.overrideScopes.includes(entry.scope)) {
      throw new Error(`Switch ${entry.name} overrideScopes cannot include its own scope`);
    }
    if (entry.scope === "organization" && ORG_LOCKED_KINDS.has(entry.kind)) {
      throw new Error(
        `Switch ${entry.name} may be defined only by the organization and cannot declare overrideScopes`,
      );
    }
  }
  if (entry.activationValue !== "true") {
    throw new Error(`Switch ${entry.name} activationValue must be "true"`);
  }
  if (typeof entry.description !== "string" || entry.description.trim() === "") {
    throw new Error(`Switch ${entry.name} requires a non-empty description`);
  }

  if (typeof entry.failClosed !== "boolean") {
    throw new Error(`Switch ${entry.name} failClosed must be a boolean`);
  }
  const isEnabled = entry.name.endsWith("_ENABLED");
  if (isEnabled) {
    if (entry.polarity !== "enabled" || !entry.failClosed || entry.unsetState !== "disabled") {
      throw new Error(
        `Switch ${entry.name} ends with _ENABLED and must be failClosed: true, polarity: "enabled", unsetState: "disabled"`,
      );
    }
  } else if (entry.polarity !== "disabled" || entry.failClosed || entry.unsetState !== "enabled") {
    throw new Error(
      `Switch ${entry.name} ends with _DISABLED and must be failClosed: false, polarity: "disabled", unsetState: "enabled"`,
    );
  }

  const sameSuffix = isEnabled ? "_ENABLED" : "_DISABLED";
  const oppositeSuffix = isEnabled ? "_DISABLED" : "_ENABLED";
  validateAliasList({
    aliases: entry.legacyAliases,
    expectedSuffix: sameSuffix,
    seenAliases,
    switchName: entry.name,
    fieldName: "legacyAliases",
    hint: " (use invertedLegacyAliases for opposite polarity)",
  });
  validateAliasList({
    aliases: entry.invertedLegacyAliases,
    expectedSuffix: oppositeSuffix,
    seenAliases,
    switchName: entry.name,
    fieldName: "invertedLegacyAliases",
    hint: "",
  });
}

export function validateSwitchesManifest(manifest) {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Switch manifest must be a JSON object");
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(`Unsupported schemaVersion: ${manifest.schemaVersion}`);
  }
  if (!Array.isArray(manifest.switches) || manifest.switches.length === 0) {
    throw new Error("Switch manifest must declare a non-empty switches array");
  }
  const seenNames = new Set();
  const seenAliases = new Set();
  for (const entry of manifest.switches) {
    validateSwitchEntry(entry, seenNames, seenAliases);
  }
  for (const alias of seenAliases) {
    if (seenNames.has(alias)) {
      throw new Error(`Alias ${alias} collides with a canonical switch name`);
    }
  }
  for (const requiredName of REQUIRED_CANONICAL_SWITCHES) {
    if (!seenNames.has(requiredName)) {
      throw new Error(`Switch manifest is missing canonical switch ${requiredName}`);
    }
  }
  return manifest;
}

export async function loadSwitchesManifest(file = DEFAULT_SWITCHES_PATH) {
  const parsed = JSON.parse(await readFile(file, "utf8"));
  return validateSwitchesManifest(parsed);
}

function resolveManifestPath(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string" },
      manifest: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.root !== undefined && values.root.trim() === "") {
    throw new Error("--root requires a non-empty directory path");
  }
  if (values.manifest !== undefined) {
    if (values.manifest.trim() === "") {
      throw new Error("--manifest requires a non-empty file path");
    }
    const baseDir = values.root ? path.resolve(values.root) : process.cwd();
    return path.resolve(baseDir, values.manifest);
  }
  if (values.root !== undefined) {
    return path.resolve(values.root, "components/configuration-switches/switches.json");
  }
  return DEFAULT_SWITCHES_PATH;
}

async function main() {
  const manifestPath = resolveManifestPath(process.argv.slice(2));
  const manifest = await loadSwitchesManifest(manifestPath);
  process.stdout.write(`configuration-switches: ${manifest.switches.length} switch(es) valid.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
