#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_RUNNER_ROLES_PATH = path.join(MODULE_DIR, "runner-roles.json");

export const REQUIRED_RUNNER_ROLES = [
  "LIGHT",
  "BUILD",
  "AGENT",
  "SELF_HOSTED_AGENT",
  "HOSTED_LIGHT",
  "HOSTED_BUILD",
];

const VALID_ROLE_NAME = /^[A-Z][A-Z0-9_]*$/u;
const VALID_RUNNER_LABEL = /^[a-z0-9][a-z0-9.-]*$/u;
const FLOATING_LATEST_LABEL = /-latest$/u;
const VALID_COMPUTE_TIERS = new Set(["light", "standard"]);
const VALID_TRUST_BOUNDARIES = new Set([
  "untrusted-spillover",
  "soc2-ephemeral-vm-spillover",
  "dedicated-self-hosted",
  "immutable-hosted",
]);
const VALID_SECRET_BOUNDARIES = new Set(["soc2-ephemeral-vm-spillover", "immutable-hosted"]);
const VALID_SECRET_GROUP_KEY = /^[a-z][a-zA-Z0-9]*$/u;
const VALID_SECRET_NAME = /^[A-Z][A-Z0-9_]*$/u;
const REVIEWED_MODEL_CREDENTIALS = new Set([
  "AGENT_CREDENTIAL",
  "ANTHROPIC_API_KEY",
  "CLAUDE_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CUSTOM_AGENT_TOKEN",
  "FALLBACK_AGENT_CREDENTIAL",
  "FALLBACK_CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "CODEX_AUTH_JSON",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY",
]);
const TRUST_BOUNDARY_RANK = Object.freeze({
  "untrusted-spillover": 0,
  "soc2-ephemeral-vm-spillover": 1,
  "dedicated-self-hosted": 2,
  "immutable-hosted": 3,
});

function validateRoleIdentity(entry, seenRoles) {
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
}

function validateAgentPosture(entry) {
  if (entry.credentialsAllowed) {
    throw new Error(
      "AGENT role must declare credentialsAllowed: false (only allowedSecretGroups: ['modelCredentials'] may run on AGENT)",
    );
  }
  const allowed = entry.allowedSecretGroups;
  const isModelOnly =
    Array.isArray(allowed) && allowed.length === 1 && allowed[0] === "modelCredentials";
  if (!isModelOnly) {
    throw new Error(
      "AGENT role must restrict allowedSecretGroups strictly to ['modelCredentials']",
    );
  }
}

function validateSelfHostedAgentPosture(entry) {
  if (entry.spilloverEligible) {
    throw new Error("SELF_HOSTED_AGENT role must declare spilloverEligible: false");
  }
  if (entry.credentialsAllowed) {
    throw new Error(
      "SELF_HOSTED_AGENT role must declare credentialsAllowed: false (only optional allowedSecretGroups: ['modelCredentials'] may run on SELF_HOSTED_AGENT)",
    );
  }
  if (entry.allowedSecretGroups !== undefined) {
    const allowed = entry.allowedSecretGroups;
    const isModelOnly =
      Array.isArray(allowed) && allowed.length === 1 && allowed[0] === "modelCredentials";
    if (!isModelOnly) {
      throw new Error(
        "SELF_HOSTED_AGENT role must restrict allowedSecretGroups strictly to ['modelCredentials']",
      );
    }
  }
}

function validateSpilloverPosture(entry) {
  if (!entry.spilloverEligible) {
    throw new Error(`Spillover role ${entry.role} must declare spilloverEligible: true`);
  }
  if (entry.role === "AGENT") {
    validateAgentPosture(entry);
    return;
  }
  if (entry.credentialsAllowed) {
    throw new Error(
      `Spillover role ${entry.role} must declare spilloverEligible: true and credentialsAllowed: false`,
    );
  }
  if (entry.allowedSecretGroups !== undefined) {
    throw new Error(
      `Non-credential spillover role ${entry.role} must not declare allowedSecretGroups`,
    );
  }
}

function validateRolePosture(entry, isHosted) {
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
  if (isHosted) {
    if (entry.spilloverEligible || !entry.credentialsAllowed) {
      throw new Error(
        `Immutable hosted role ${entry.role} must declare spilloverEligible: false and credentialsAllowed: true`,
      );
    }
    return;
  }
  if (entry.role === "SELF_HOSTED_AGENT") {
    validateSelfHostedAgentPosture(entry);
    return;
  }
  validateSpilloverPosture(entry);
}

function expectedTrustBoundaryForRole(role, isHosted) {
  if (isHosted) {
    return "immutable-hosted";
  }
  if (role === "AGENT") {
    return "soc2-ephemeral-vm-spillover";
  }
  if (role === "SELF_HOSTED_AGENT") {
    return "dedicated-self-hosted";
  }
  return "untrusted-spillover";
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
  const expectedBoundary = expectedTrustBoundaryForRole(entry.role, isHosted);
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

function validateSecretList(groupName, secrets, globalSeenSecrets) {
  if (!Array.isArray(secrets) || secrets.length === 0) {
    throw new Error(`Secret group ${groupName} must declare a non-empty secrets array`);
  }
  for (const secret of secrets) {
    if (typeof secret !== "string" || !VALID_SECRET_NAME.test(secret)) {
      throw new Error(
        `Secret group ${groupName} has invalid secret name: ${JSON.stringify(secret)}`,
      );
    }
    if (globalSeenSecrets.has(secret)) {
      throw new Error(`Secret ${secret} is duplicated across secret groups (${groupName})`);
    }
    if (groupName === "modelCredentials" && !REVIEWED_MODEL_CREDENTIALS.has(secret)) {
      throw new Error(
        `Secret ${secret} is not in the reviewed modelCredentials allowlist; update REVIEWED_MODEL_CREDENTIALS after security review or place it in controlPlaneCredentials`,
      );
    }
    globalSeenSecrets.add(secret);
  }
}

function validateSecretGroup(groupName, group, globalSeenSecrets) {
  if (!VALID_SECRET_GROUP_KEY.test(groupName)) {
    throw new Error(`Invalid secret group key: ${JSON.stringify(groupName)}`);
  }
  if (group === null || typeof group !== "object" || Array.isArray(group)) {
    throw new Error(`Secret group ${groupName} must be an object`);
  }
  if (typeof group.description !== "string" || group.description.trim() === "") {
    throw new Error(`Secret group ${groupName} requires a non-empty description`);
  }
  if (!VALID_SECRET_BOUNDARIES.has(group.requiredTrustBoundary)) {
    throw new Error(
      `Secret group ${groupName} has invalid requiredTrustBoundary: ${JSON.stringify(group.requiredTrustBoundary)}`,
    );
  }
  if (typeof group.requireHostedRole !== "boolean") {
    throw new Error(`Secret group ${groupName} requireHostedRole must be a boolean`);
  }
  const requiresHosted = group.requiredTrustBoundary === "immutable-hosted";
  if (group.requireHostedRole !== requiresHosted) {
    throw new Error(
      `Secret group ${groupName} requireHostedRole must equal ${requiresHosted} for requiredTrustBoundary ${group.requiredTrustBoundary}`,
    );
  }
  if (groupName !== "modelCredentials" && group.requiredTrustBoundary !== "immutable-hosted") {
    throw new Error(
      `Secret group ${groupName} must require trustBoundary immutable-hosted (only modelCredentials permits soc2-ephemeral-vm-spillover)`,
    );
  }
  validateSecretList(groupName, group.secrets, globalSeenSecrets);
}

function validateSecretGroups(secretGroups) {
  if (secretGroups === null || typeof secretGroups !== "object" || Array.isArray(secretGroups)) {
    throw new Error("Runner roles manifest requires a secretGroups object");
  }
  const groupEntries = Object.entries(secretGroups);
  if (groupEntries.length === 0) {
    throw new Error("Runner roles manifest secretGroups must not be empty");
  }
  if (!Object.hasOwn(secretGroups, "controlPlaneCredentials")) {
    throw new Error("Runner roles manifest must declare controlPlaneCredentials secret group");
  }
  const globalSeenSecrets = new Set();
  for (const [groupName, group] of groupEntries) {
    validateSecretGroup(groupName, group, globalSeenSecrets);
  }
}

function validateRoleSecretGroupLinks(roles, secretGroups) {
  for (const entry of roles) {
    if (!Array.isArray(entry.allowedSecretGroups)) {
      continue;
    }
    const roleRank = TRUST_BOUNDARY_RANK[entry.capabilities.trustBoundary];
    for (const groupName of entry.allowedSecretGroups) {
      const group = secretGroups[groupName];
      if (!group) {
        throw new Error(
          `Runner role ${entry.role} references unknown secret group ${JSON.stringify(groupName)}`,
        );
      }
      const requiredRank = TRUST_BOUNDARY_RANK[group.requiredTrustBoundary];
      if (roleRank < requiredRank) {
        throw new Error(
          `Runner role ${entry.role} trustBoundary ${entry.capabilities.trustBoundary} does not satisfy secret group ${groupName} (${group.requiredTrustBoundary})`,
        );
      }
    }
  }
}

function validateRoleEntry(entry, seenRoles) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error("Each runner role entry must be an object");
  }
  validateRoleIdentity(entry, seenRoles);
  const isHosted = entry.role.startsWith("HOSTED_");
  validateRolePosture(entry, isHosted);
  validateRoleCapabilities(entry, isHosted);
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
  for (const entry of manifest.roles) {
    validateRoleEntry(entry, seenRoles);
  }
  for (const requiredRole of REQUIRED_RUNNER_ROLES) {
    if (!seenRoles.has(requiredRole)) {
      throw new Error(`Runner roles manifest is missing canonical role ${requiredRole}`);
    }
  }
  validateSecretGroups(manifest.secretGroups);
  validateRoleSecretGroupLinks(manifest.roles, manifest.secretGroups);
  return manifest;
}

export async function loadRunnerRolesManifest(file = DEFAULT_RUNNER_ROLES_PATH) {
  const parsed = JSON.parse(await readFile(file, "utf8"));
  return validateRunnerRolesManifest(parsed);
}

export function resolveManifestPath(argv, rootRelativePath, defaultPath) {
  const { values } = parseArgs({
    args: argv,
    options: { root: { type: "string" }, manifest: { type: "string" } },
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
