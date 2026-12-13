#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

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

export const REQUIRED_CANONICAL_SWITCHES = [
  "AUTOMATION_LANES_ENABLED",
  "AUTOMATION_LANES_REPO_ENABLED",
  "CLAUDE_API_KEYS_ENABLED",
  "LOCAL_CODEX_RUNNER_ENABLED",
  "LOCAL_GEMINI_RUNNER_ENABLED",
  "PR_REVIEW_DISABLED",
  "SECURITY_REVIEW_DISABLED",
  "CLAUDE_PROVIDER_DISABLED",
  "CODEX_PROVIDER_DISABLED",
  "GEMINI_PROVIDER_DISABLED",
];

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
  if (entry.overrideScopes !== undefined) {
    if (
      !Array.isArray(entry.overrideScopes) ||
      entry.overrideScopes.length === 0 ||
      entry.overrideScopes.some((scope) => !VALID_SCOPES.has(scope))
    ) {
      throw new Error(`Switch ${entry.name} has invalid overrideScopes`);
    }
  }
  if (!VALID_KINDS.has(entry.kind)) {
    throw new Error(`Switch ${entry.name} has invalid kind: ${entry.kind}`);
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
  const isEnabledSuffix = entry.name.endsWith("_ENABLED");
  if (isEnabledSuffix) {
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

  if (entry.legacyAliases !== undefined) {
    if (!Array.isArray(entry.legacyAliases) || entry.legacyAliases.length === 0) {
      throw new Error(`Switch ${entry.name} legacyAliases must be a non-empty array`);
    }
    for (const alias of entry.legacyAliases) {
      if (typeof alias !== "string" || !VALID_NAME.test(alias)) {
        throw new Error(`Switch ${entry.name} has invalid legacy alias ${JSON.stringify(alias)}`);
      }
      if (seenAliases.has(alias)) {
        throw new Error(`Duplicate legacy alias ${alias}`);
      }
      seenAliases.add(alias);
    }
  }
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

async function main() {
  const manifestPath = process.argv.includes("--manifest")
    ? process.argv[process.argv.indexOf("--manifest") + 1]
    : DEFAULT_SWITCHES_PATH;
  const manifest = await loadSwitchesManifest(manifestPath);
  process.stdout.write(`configuration-switches: ${manifest.switches.length} switch(es) valid.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
