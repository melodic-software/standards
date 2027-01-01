#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { resolveManifestPath } from "../runner-roles/runner-roles.mjs";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_SWITCHES_PATH = path.join(MODULE_DIR, "switches.json");
const VALID_NAME = /^[A-Z][A-Z0-9_]*_(?:ENABLED|DISABLED)$/;
const VALID_SCOPES = new Set(["organization", "repository"]);
const VALID_KINDS = new Set([
  "safety-brake",
  "cost-gate",
  "capability-opt-in",
  "stage-opt-out",
  "kill-switch",
]);
const ORG_LOCKED_KINDS = new Set(["safety-brake", "cost-gate"]);

export const REQUIRED_CANONICAL_SWITCHES = [
  "AUTOMATION_LANES_ENABLED",
  "AUTOMATION_LANES_REPO_ENABLED",
  "DEPENDABOT_REVIEW_ENABLED",
  "QUEUE_REUSE_ENABLED",
  "MERGE_QUEUE_SELECTIVE_CI_ENABLED",
  "METERED_API_KEYS_ENABLED",
  "WORKFLOWS_DISABLED",
  "PR_TESTS_DISABLED",
  "PR_REVIEW_DISABLED",
  "PR_REVIEW_STATUS_DISABLED",
  "SECURITY_REVIEW_DISABLED",
  "ANTHROPIC_PROVIDER_DISABLED",
  "OPENAI_PROVIDER_DISABLED",
  "GOOGLE_PROVIDER_DISABLED",
];

function validateSwitchName(entry, seenNames) {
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
}

function isScopeList(scopes) {
  return (
    Array.isArray(scopes) &&
    scopes.length > 0 &&
    new Set(scopes).size === scopes.length &&
    scopes.every((scope) => VALID_SCOPES.has(scope))
  );
}

function validateOverrideScopes({ name, scope, kind, overrideScopes }) {
  if (overrideScopes === undefined) {
    return;
  }
  if (!isScopeList(overrideScopes)) {
    throw new Error(`Switch ${name} has invalid overrideScopes`);
  }
  if (overrideScopes.includes(scope)) {
    throw new Error(`Switch ${name} overrideScopes cannot include its own scope`);
  }
  if (scope === "organization" && ORG_LOCKED_KINDS.has(kind)) {
    throw new Error(
      `Switch ${name} may be defined only by the organization and cannot declare overrideScopes`,
    );
  }
}

function validateUnsetBehavior({ name, failClosed, polarity, unsetState }) {
  if (typeof failClosed !== "boolean") {
    throw new Error(`Switch ${name} failClosed must be a boolean`);
  }
  if (name.endsWith("_ENABLED")) {
    if (polarity !== "enabled" || !failClosed || unsetState !== "disabled") {
      throw new Error(
        `Switch ${name} ends with _ENABLED and must be failClosed: true, polarity: "enabled", unsetState: "disabled"`,
      );
    }
  } else if (polarity !== "disabled" || failClosed || unsetState !== "enabled") {
    throw new Error(
      `Switch ${name} ends with _DISABLED and must be failClosed: false, polarity: "disabled", unsetState: "enabled"`,
    );
  }
}

function validateSwitchEntry(entry, seenNames) {
  validateSwitchName(entry, seenNames);
  if (!VALID_SCOPES.has(entry.scope)) {
    throw new Error(`Switch ${entry.name} has invalid scope: ${entry.scope}`);
  }
  if (!VALID_KINDS.has(entry.kind)) {
    throw new Error(`Switch ${entry.name} has invalid kind: ${entry.kind}`);
  }
  validateOverrideScopes(entry);
  if (entry.activationValue !== "true") {
    throw new Error(`Switch ${entry.name} activationValue must be "true"`);
  }
  if (typeof entry.description !== "string" || entry.description.trim() === "") {
    throw new Error(`Switch ${entry.name} requires a non-empty description`);
  }
  validateUnsetBehavior(entry);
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
  for (const entry of manifest.switches) {
    validateSwitchEntry(entry, seenNames);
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
  const manifestPath = resolveManifestPath(
    process.argv.slice(2),
    "components/configuration-switches/switches.json",
    DEFAULT_SWITCHES_PATH,
  );
  const manifest = await loadSwitchesManifest(manifestPath);
  process.stdout.write(`configuration-switches: ${manifest.switches.length} switch(es) valid.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
