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
const VALID_COMPUTE_TIERS = new Set(["light", "standard"]);
const VALID_TRUST_BOUNDARIES = new Set(["untrusted-spillover", "immutable-hosted"]);
const VALID_SECRET_GROUP_KEY = /^[a-z][a-zA-Z0-9]*$/u;
const VALID_SECRET_NAME = /^[A-Z][A-Z0-9_]*$/u;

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
    if (entry.spilloverEligible || !entry.credentialsAllowed) {
      throw new Error(
        `Immutable hosted role ${entry.role} must declare spilloverEligible: false and credentialsAllowed: true`,
      );
    }
    return;
  }
  if (!entry.spilloverEligible || entry.credentialsAllowed) {
    throw new Error(
      `Spillover role ${entry.role} must declare spilloverEligible: true and credentialsAllowed: false`,
    );
  }
}

function validateRoleCapabilities(entry, isHosted) {
  const caps = entry.capabilities;
  if (caps === null || typeof caps !== "object" || Array.isArray(caps)) {
    throw new Error(`Runner role ${entry.role} requires a capabilities object`);
  }
  if (!VALID_COMPUTE_TIERS.has(caps.compute)) {
    throw new Error(
      `Runner role ${entry.role} capabilities.compute must be light or standard, got ${JSON.stringify(caps.compute)}`,
    );
  }
  if (typeof caps.containers !== "boolean") {
    throw new Error(`Runner role ${entry.role} capabilities.containers must be a boolean`);
  }
  if (!VALID_TRUST_BOUNDARIES.has(caps.trustBoundary)) {
    throw new Error(
      `Runner role ${entry.role} has invalid capabilities.trustBoundary: ${JSON.stringify(caps.trustBoundary)}`,
    );
  }
  const expectedBoundary = isHosted ? "immutable-hosted" : "untrusted-spillover";
  if (caps.trustBoundary !== expectedBoundary) {
    throw new Error(
      `Runner role ${entry.role} capabilities.trustBoundary must be ${expectedBoundary}, got ${JSON.stringify(caps.trustBoundary)}`,
    );
  }
  if (caps.spilloverEligible !== entry.spilloverEligible) {
    throw new Error(
      `Runner role ${entry.role} capabilities.spilloverEligible must match spilloverEligible`,
    );
  }
}

function validateSecretList(groupName, secrets) {
  if (!Array.isArray(secrets) || secrets.length === 0) {
    throw new Error(`Secret group ${groupName} must declare a non-empty secrets array`);
  }
  const seenSecrets = new Set();
  for (const secret of secrets) {
    if (typeof secret !== "string" || !VALID_SECRET_NAME.test(secret)) {
      throw new Error(
        `Secret group ${groupName} has invalid secret name: ${JSON.stringify(secret)}`,
      );
    }
    if (seenSecrets.has(secret)) {
      throw new Error(`Secret group ${groupName} duplicates secret ${secret}`);
    }
    seenSecrets.add(secret);
  }
}

function validateSecretGroup(groupName, group) {
  if (!VALID_SECRET_GROUP_KEY.test(groupName)) {
    throw new Error(`Invalid secret group key: ${JSON.stringify(groupName)}`);
  }
  if (group === null || typeof group !== "object" || Array.isArray(group)) {
    throw new Error(`Secret group ${groupName} must be an object`);
  }
  if (typeof group.description !== "string" || group.description.trim() === "") {
    throw new Error(`Secret group ${groupName} requires a non-empty description`);
  }
  if (typeof group.requireHostedRole !== "boolean" || !group.requireHostedRole) {
    throw new Error(
      `Secret group ${groupName} must set requireHostedRole: true because non-HOSTED roles forbid credentials`,
    );
  }
  validateSecretList(groupName, group.secrets);
}

function validateSecretGroups(secretGroups) {
  if (secretGroups === null || typeof secretGroups !== "object" || Array.isArray(secretGroups)) {
    throw new Error("Runner roles manifest requires a secretGroups object");
  }
  const groupEntries = Object.entries(secretGroups);
  if (groupEntries.length === 0) {
    throw new Error("Runner roles manifest secretGroups must not be empty");
  }
  for (const [groupName, group] of groupEntries) {
    validateSecretGroup(groupName, group);
  }
}

function validateRoleEntry(entry, seenRoles, seenVariables) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error("Each runner role entry must be an object");
  }
  validateRoleIdentity(entry, seenRoles, seenVariables);
  validateRolePosture(entry);
  validateRoleCapabilities(entry, entry.role.startsWith("HOSTED_"));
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
  validateSecretGroups(manifest.secretGroups);
  return manifest;
}

export async function loadRunnerRolesManifest(file = DEFAULT_RUNNER_ROLES_PATH) {
  const parsed = JSON.parse(await readFile(file, "utf8"));
  return validateRunnerRolesManifest(parsed);
}

export function resolveManifestPath(argv, rootRelativePath, defaultPath) {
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
    return path.resolve(values.root, rootRelativePath);
  }
  return defaultPath;
}

async function main() {
  const manifestPath = resolveManifestPath(
    process.argv.slice(2),
    "components/runner-roles/runner-roles.json",
    DEFAULT_RUNNER_ROLES_PATH,
  );
  const manifest = await loadRunnerRolesManifest(manifestPath);
  process.stdout.write(`runner-roles: ${manifest.roles.length} role(s) valid.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
