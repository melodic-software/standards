#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_RUNNER_ROLES_PATH = path.join(MODULE_DIR, "runner-roles.json");

export const REQUIRED_RUNNER_ROLES = ["LIGHT", "BUILD", "AGENT", "HOSTED_LIGHT", "HOSTED_BUILD"];

const VALID_ROLE_NAME = /^[A-Z][A-Z0-9_]*$/u;
const VALID_RUNNER_LABEL = /^[a-z0-9][a-z0-9.-]*$/u;
const FLOATING_LATEST_LABEL = /-latest$/u;

function validateRoleIdentity(entry, seenRoles, seenVariables) {
  if (typeof entry.role !== "string" || !VALID_ROLE_NAME.test(entry.role)) {
    throw new Error(`Invalid runner role name: ${JSON.stringify(entry.role)}`);
  }
  if (seenRoles.has(entry.role)) {
    throw new Error(`Duplicate runner role: ${entry.role}`);
  }
  seenRoles.add(entry.role);

  const expectedVariable = `RUNNER_ROLE_${entry.role}`;
  if (entry.variable !== expectedVariable) {
    throw new Error(
      `Runner role ${entry.role} variable must be ${expectedVariable}, got ${JSON.stringify(entry.variable)}`,
    );
  }
  if (seenVariables.has(entry.variable)) {
    throw new Error(`Duplicate runner role variable: ${entry.variable}`);
  }
  seenVariables.add(entry.variable);
}

function validateRolePosture(entry) {
  if (
    typeof entry.defaultRunner !== "string" ||
    !VALID_RUNNER_LABEL.test(entry.defaultRunner) ||
    FLOATING_LATEST_LABEL.test(entry.defaultRunner)
  ) {
    throw new Error(
      `Runner role ${entry.role} has invalid defaultRunner: ${JSON.stringify(entry.defaultRunner)}`,
    );
  }
  if (typeof entry.spilloverEligible !== "boolean") {
    throw new Error(`Runner role ${entry.role} spilloverEligible must be a boolean`);
  }
  if (typeof entry.credentialsAllowed !== "boolean") {
    throw new Error(`Runner role ${entry.role} credentialsAllowed must be a boolean`);
  }
  if (typeof entry.description !== "string" || entry.description.trim() === "") {
    throw new Error(`Runner role ${entry.role} requires a non-empty description`);
  }

  const isHosted = entry.role.startsWith("HOSTED_");
  if (isHosted) {
    if (entry.spilloverEligible !== false || entry.credentialsAllowed !== true) {
      throw new Error(
        `Immutable hosted role ${entry.role} must declare spilloverEligible: false and credentialsAllowed: true`,
      );
    }
    return;
  }
  if (entry.spilloverEligible !== true || entry.credentialsAllowed !== false) {
    throw new Error(
      `Spillover role ${entry.role} must declare spilloverEligible: true and credentialsAllowed: false`,
    );
  }
}

function validateRoleEntry(entry, seenRoles, seenVariables) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error("Each runner role entry must be an object");
  }
  validateRoleIdentity(entry, seenRoles, seenVariables);
  validateRolePosture(entry);
}

export function validateRunnerRolesManifest(manifest) {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Runner roles manifest must be a JSON object");
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(`Unsupported schemaVersion: ${manifest.schemaVersion}`);
  }
  if (!Array.isArray(manifest.roles) || manifest.roles.length === 0) {
    throw new Error("Runner roles manifest must declare a non-empty roles array");
  }
  const seenRoles = new Set();
  const seenVariables = new Set();
  for (const entry of manifest.roles) {
    validateRoleEntry(entry, seenRoles, seenVariables);
  }
  for (const requiredRole of REQUIRED_RUNNER_ROLES) {
    if (!seenRoles.has(requiredRole)) {
      throw new Error(`Runner roles manifest is missing canonical role ${requiredRole}`);
    }
  }
  return manifest;
}

export async function loadRunnerRolesManifest(file = DEFAULT_RUNNER_ROLES_PATH) {
  const parsed = JSON.parse(await readFile(file, "utf8"));
  return validateRunnerRolesManifest(parsed);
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
    return path.resolve(values.root, "components/runner-roles/runner-roles.json");
  }
  return DEFAULT_RUNNER_ROLES_PATH;
}

async function main() {
  const manifestPath = resolveManifestPath(process.argv.slice(2));
  const manifest = await loadRunnerRolesManifest(manifestPath);
  process.stdout.write(`runner-roles: ${manifest.roles.length} role(s) valid.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
