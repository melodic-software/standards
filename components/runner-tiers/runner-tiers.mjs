#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_RUNNER_TIERS_PATH = path.join(MODULE_DIR, "runner-tiers.json");

export const PROTECTED_HOSTED_ROLES = ["RUNNER_ROLE_HOSTED_LIGHT", "RUNNER_ROLE_HOSTED_BUILD"];

export const SPILLOVER_ROLES = ["RUNNER_ROLE_LIGHT", "RUNNER_ROLE_BUILD", "RUNNER_ROLE_AGENT"];

const TIER_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const PROTECTED_PREFIX = "RUNNER_ROLE_HOSTED_";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertPositiveNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a finite number greater than 0`);
  }
}

function assertNonNegativeNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite number >= 0`);
  }
}

function validateRoleTargets(roleTargets, context) {
  if (!isPlainObject(roleTargets)) {
    throw new Error(`${context}.roleTargets must be an object`);
  }
  for (const key of Object.keys(roleTargets)) {
    if (key.startsWith(PROTECTED_PREFIX) || PROTECTED_HOSTED_ROLES.includes(key)) {
      throw new Error(`${context}.roleTargets may not include protected role ${key}`);
    }
    if (!SPILLOVER_ROLES.includes(key)) {
      throw new Error(`${context}.roleTargets contains unsupported role ${key}`);
    }
    if (typeof roleTargets[key] !== "string" || roleTargets[key].trim() === "") {
      throw new Error(`${context}.roleTargets.${key} must be a non-empty string`);
    }
  }
  for (const requiredRole of SPILLOVER_ROLES) {
    if (!Object.hasOwn(roleTargets, requiredRole)) {
      throw new Error(`${context}.roleTargets is missing spillover role ${requiredRole}`);
    }
  }
}

function validatePrimaryBudgetTier(tier, context) {
  assertPositiveNumber(tier.monthlyBudgetUsd, `${context}.monthlyBudgetUsd`);
  assertPositiveNumber(tier.tripPercent, `${context}.tripPercent`);
  assertPositiveNumber(tier.hardAlertPercent, `${context}.hardAlertPercent`);
  assertNonNegativeNumber(tier.protectedReservePercent, `${context}.protectedReservePercent`);
  if (tier.tripPercent + tier.protectedReservePercent > 100) {
    throw new Error(`${context}: tripPercent + protectedReservePercent must not exceed 100`);
  }
  if (tier.hardAlertPercent <= tier.tripPercent || tier.hardAlertPercent > 100) {
    throw new Error(`${context}: hardAlertPercent must be in (tripPercent, 100]`);
  }
}

function validateFreeMinutesTier(tier, context) {
  assertPositiveNumber(tier.freeMinutesCap, `${context}.freeMinutesCap`);
  assertPositiveNumber(tier.tripMinutes, `${context}.tripMinutes`);
  if (tier.tripMinutes > tier.freeMinutesCap) {
    throw new Error(`${context}: tripMinutes must not exceed freeMinutesCap`);
  }
}

function validatePaidMeteredTier(tier, context) {
  assertPositiveNumber(tier.ratePerMinuteUsd, `${context}.ratePerMinuteUsd`);
  assertPositiveNumber(tier.softAlertUsd, `${context}.softAlertUsd`);
  assertPositiveNumber(tier.hardStopUsd, `${context}.hardStopUsd`);
  if (tier.softAlertUsd >= tier.hardStopUsd) {
    throw new Error(`${context}: softAlertUsd must be less than hardStopUsd`);
  }
}

const TIER_KIND_VALIDATORS = new Map([
  ["primary-budget", validatePrimaryBudgetTier],
  ["free-minutes", validateFreeMinutesTier],
  ["paid-metered", validatePaidMeteredTier],
  ["pause", () => {}],
]);

function validateTier(tier, index, seenIds) {
  const context = `tiers[${index}]`;
  if (!isPlainObject(tier)) {
    throw new Error(`${context} must be an object`);
  }
  if (typeof tier.id !== "string" || !TIER_ID_PATTERN.test(tier.id)) {
    throw new Error(`${context}.id must be kebab-case, got ${JSON.stringify(tier.id)}`);
  }
  if (seenIds.has(tier.id)) {
    throw new Error(`Duplicate tier id: ${tier.id}`);
  }
  seenIds.add(tier.id);

  if (typeof tier.displayName !== "string" || tier.displayName.trim() === "") {
    throw new Error(`${context}.displayName must be a non-empty string`);
  }
  validateRoleTargets(tier.roleTargets, context);

  const kindValidator = TIER_KIND_VALIDATORS.get(tier.kind);
  if (!kindValidator) {
    throw new Error(`${context}.kind has unsupported value: ${JSON.stringify(tier.kind)}`);
  }
  kindValidator(tier, context);
}

function validateManifestMetadata(manifest) {
  if (manifest.schemaVersion !== 1) {
    throw new Error(`Unsupported schemaVersion: ${manifest.schemaVersion}`);
  }
  if (!isPlainObject(manifest.billingLagNoticeHours)) {
    throw new Error("billingLagNoticeHours must be an object");
  }
  assertNonNegativeNumber(manifest.billingLagNoticeHours.min, "billingLagNoticeHours.min");
  assertNonNegativeNumber(manifest.billingLagNoticeHours.max, "billingLagNoticeHours.max");
  if (manifest.billingLagNoticeHours.min > manifest.billingLagNoticeHours.max) {
    throw new Error("billingLagNoticeHours.min must not exceed billingLagNoticeHours.max");
  }
  if (
    !Number.isInteger(manifest.extrapolationDays) ||
    manifest.extrapolationDays < 1 ||
    manifest.extrapolationDays > 31
  ) {
    throw new Error("extrapolationDays must be an integer in [1, 31]");
  }
  if (
    !Number.isInteger(manifest.maxRequeuesPerRunKey) ||
    manifest.maxRequeuesPerRunKey < 0 ||
    manifest.maxRequeuesPerRunKey > 5
  ) {
    throw new Error("maxRequeuesPerRunKey must be an integer in [0, 5]");
  }
}

function validateProtectedRoles(protectedRoles) {
  if (!Array.isArray(protectedRoles) || protectedRoles.length < 2) {
    throw new Error("protectedRoles must declare all immutable hosted roles");
  }
  for (const role of protectedRoles) {
    if (typeof role !== "string" || !role.startsWith(PROTECTED_PREFIX)) {
      throw new Error(`protectedRoles entry must start with ${PROTECTED_PREFIX}: ${role}`);
    }
  }
  for (const required of PROTECTED_HOSTED_ROLES) {
    if (!protectedRoles.includes(required)) {
      throw new Error(`protectedRoles is missing ${required}`);
    }
  }
}

function validateSpilloverRoles(spilloverRoles) {
  if (!Array.isArray(spilloverRoles) || spilloverRoles.length !== 3) {
    throw new Error("spilloverRoles must declare exactly the 3 spillover roles");
  }
  for (const role of spilloverRoles) {
    if (typeof role !== "string" || role.startsWith(PROTECTED_PREFIX)) {
      throw new Error(`spilloverRoles may not contain protected hosted role ${role}`);
    }
  }
  for (const required of SPILLOVER_ROLES) {
    if (!spilloverRoles.includes(required)) {
      throw new Error(`spilloverRoles is missing ${required}`);
    }
  }
}

function validateTierLadder(tiers) {
  if (!Array.isArray(tiers) || tiers.length < 2) {
    throw new Error("tiers must declare at least a primary-budget tier and a terminal pause tier");
  }
  if (tiers[0]?.kind !== "primary-budget") {
    throw new Error("tiers[0] must be kind primary-budget");
  }
  if (tiers.at(-1)?.kind !== "pause") {
    throw new Error("Final tier must be kind pause");
  }
  const seenIds = new Set();
  for (let index = 0; index < tiers.length; index += 1) {
    validateTier(tiers[index], index, seenIds);
  }
}

export function validateRunnerTiersManifest(manifest) {
  if (!isPlainObject(manifest)) {
    throw new Error("Runner tiers manifest must be a JSON object");
  }
  validateManifestMetadata(manifest);
  validateProtectedRoles(manifest.protectedRoles);
  validateSpilloverRoles(manifest.spilloverRoles);
  validateTierLadder(manifest.tiers);
  return manifest;
}

export async function loadRunnerTiersManifest(file = DEFAULT_RUNNER_TIERS_PATH) {
  const parsed = JSON.parse(await readFile(file, "utf8"));
  return validateRunnerTiersManifest(parsed);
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
    return path.resolve(values.root, "components/runner-tiers/runner-tiers.json");
  }
  return DEFAULT_RUNNER_TIERS_PATH;
}

async function main() {
  const manifestPath = resolveManifestPath(process.argv.slice(2));
  const manifest = await loadRunnerTiersManifest(manifestPath);
  process.stdout.write(`runner-tiers: ${manifest.tiers.length} tier(s) valid.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
