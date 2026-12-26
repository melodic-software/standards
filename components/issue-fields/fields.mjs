#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { resolveManifestPath } from "../runner-roles/runner-roles.mjs";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_ISSUE_FIELDS_PATH = path.join(MODULE_DIR, "fields.json");

export const CANONICAL_ISSUE_TYPES = ["Task", "Bug", "Feature"];
export const CANONICAL_FIELDS = Object.freeze({
  "Work status": [
    "needs-triage",
    "confirmed",
    "needs-reporter-info",
    "needs-owner-decision",
    "needs-spec",
    "needs-prototype",
    "ready",
    "agent-ready",
    "needs-human",
    "deferred",
  ],
  Size: ["small", "medium", "large"],
  Priority: ["critical", "high", "medium", "low"],
  Complexity: ["low", "medium", "high"],
  Uncertainty: ["known", "knowable", "unknown"],
});

const KEBAB_CASE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const WORK_STATUS_CATEGORIES = new Set([
  "intake",
  "triage",
  "hold",
  "refinement",
  "queue",
  "admitted",
  "parked",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertNonEmptyString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} must be a non-empty string`);
  }
}

function assertNoNumericOrgId(entry, label) {
  if ("id" in entry) {
    throw new Error(`${label} must not carry a private numeric org id in standards`);
  }
}

function validateIssueTypeEntry(entry, seen) {
  if (!isPlainObject(entry)) {
    throw new Error("Each issueTypes entry must be an object");
  }
  assertNonEmptyString(entry.name, "issueTypes[].name");
  assertNonEmptyString(entry.description, `issueTypes[${entry.name}].description`);
  assertNoNumericOrgId(entry, `Issue type ${entry.name}`);
  if (seen.has(entry.name)) {
    throw new Error(`Duplicate issue type: ${entry.name}`);
  }
  seen.add(entry.name);
}

function validateIssueTypes(issueTypes) {
  if (!Array.isArray(issueTypes) || issueTypes.length === 0) {
    throw new Error("Issue fields manifest must declare a non-empty issueTypes array");
  }
  const seen = new Set();
  for (const entry of issueTypes) {
    validateIssueTypeEntry(entry, seen);
  }
  for (const requiredType of CANONICAL_ISSUE_TYPES) {
    if (!seen.has(requiredType)) {
      throw new Error(`Issue fields manifest is missing canonical issue type ${requiredType}`);
    }
  }
  if (seen.size !== CANONICAL_ISSUE_TYPES.length) {
    throw new Error(`Unexpected issue type(s): ${[...seen].join(", ")}`);
  }
}

function validateOptionRank(fieldName, option, seenRanks) {
  if (!Number.isInteger(option.rank) || option.rank < 1) {
    throw new Error(`Field ${fieldName} option ${option.name} requires a positive integer rank`);
  }
  if (seenRanks.has(option.rank)) {
    throw new Error(`Field ${fieldName} duplicates rank ${option.rank}`);
  }
  seenRanks.add(option.rank);
}

function validateOptionSemantics(fieldName, option, seenRanks) {
  if (fieldName === "Work status") {
    if (!WORK_STATUS_CATEGORIES.has(option.category)) {
      throw new Error(
        `Work status option ${option.name} has invalid category: ${JSON.stringify(option.category)}`,
      );
    }
    return;
  }
  validateOptionRank(fieldName, option, seenRanks);
  const requiresSplit = typeof option.requiresSplit === "boolean" && option.requiresSplit;
  if (fieldName === "Size" && option.name === "large" && !requiresSplit) {
    throw new Error('Size option "large" must declare requiresSplit: true');
  }
}

function validateOption(fieldName, option, seenOptions, seenRanks) {
  if (!isPlainObject(option)) {
    throw new Error(`Field ${fieldName} option must be an object`);
  }
  if (typeof option.name !== "string" || !KEBAB_CASE.test(option.name)) {
    throw new Error(`Field ${fieldName} has non-kebab-case option: ${JSON.stringify(option.name)}`);
  }
  if (seenOptions.has(option.name)) {
    throw new Error(`Field ${fieldName} declares duplicate option ${option.name}`);
  }
  assertNoNumericOrgId(option, `Field ${fieldName} option ${option.name}`);
  seenOptions.add(option.name);
  assertNonEmptyString(option.description, `Field ${fieldName} option ${option.name} description`);
  validateOptionSemantics(fieldName, option, seenRanks);
}

function validateTransitionTargets(from, targets, optionNames) {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error(`Work status transitions["${from}"] must be a non-empty array`);
  }
  const seenTargets = new Set();
  for (const target of targets) {
    if (!optionNames.has(target)) {
      throw new Error(`Work status transitions["${from}"] references unknown target "${target}"`);
    }
    if (target === from) {
      throw new Error(`Work status transitions["${from}"] must not self-loop`);
    }
    if (seenTargets.has(target)) {
      throw new Error(`Work status transitions["${from}"] duplicates target "${target}"`);
    }
    seenTargets.add(target);
  }
}

function assertRequiredFunnelTransitions(transitions) {
  if (!transitions["needs-triage"].includes("ready")) {
    throw new Error(
      'Work status transitions must allow Stage 1 triage ("needs-triage" -> "ready")',
    );
  }
  if (!transitions.ready.includes("agent-ready")) {
    throw new Error(
      'Work status transitions must allow Stage 2 admission ("ready" -> "agent-ready")',
    );
  }
  const allowsFastPath =
    transitions.unset.includes("agent-ready") &&
    transitions["needs-triage"].includes("agent-ready");
  if (!allowsFastPath) {
    throw new Error(
      'Work status transitions must allow direct owner fast-path promotion to "agent-ready"',
    );
  }
}

function validateWorkStatusTransitions(transitions, optionNames) {
  if (!isPlainObject(transitions)) {
    throw new Error('Field "Work status" must declare a transitions object');
  }
  const expectedKeys = new Set(["unset", ...optionNames]);
  for (const key of expectedKeys) {
    if (!Object.hasOwn(transitions, key)) {
      throw new Error(`Work status transitions is missing entry for "${key}"`);
    }
  }
  for (const [from, targets] of Object.entries(transitions)) {
    if (!expectedKeys.has(from)) {
      throw new Error(`Work status transitions references unknown source state "${from}"`);
    }
    validateTransitionTargets(from, targets, optionNames);
  }
  assertRequiredFunnelTransitions(transitions);
}

function validateFieldOptions(entry) {
  if (!Array.isArray(entry.options) || entry.options.length === 0) {
    throw new Error(`Field ${entry.name} must declare a non-empty options array`);
  }
  const seenOptions = new Set();
  const seenRanks = new Set();
  for (const option of entry.options) {
    validateOption(entry.name, option, seenOptions, seenRanks);
  }
  const expectedOptions = CANONICAL_FIELDS[entry.name];
  for (const requiredOption of expectedOptions) {
    if (!seenOptions.has(requiredOption)) {
      throw new Error(`Field ${entry.name} is missing canonical option "${requiredOption}"`);
    }
  }
  if (seenOptions.size !== expectedOptions.length) {
    throw new Error(`Field ${entry.name} declares unexpected option(s)`);
  }
  return seenOptions;
}

function validateFieldEntry(entry, seenFields) {
  if (!isPlainObject(entry)) {
    throw new Error("Each fields entry must be an object");
  }
  assertNonEmptyString(entry.name, "fields[].name");
  if (seenFields.has(entry.name)) {
    throw new Error(`Duplicate field name: ${entry.name}`);
  }
  assertNoNumericOrgId(entry, `Field ${entry.name}`);
  if (!Object.hasOwn(CANONICAL_FIELDS, entry.name)) {
    throw new Error(`Unknown organization issue field: ${entry.name}`);
  }
  seenFields.add(entry.name);

  if (entry.dataType !== "single_select") {
    throw new Error(
      `Field ${entry.name} dataType must be "single_select", got ${JSON.stringify(entry.dataType)}`,
    );
  }
  assertNonEmptyString(entry.description, `Field ${entry.name} description`);
  const seenOptions = validateFieldOptions(entry);

  if (entry.name === "Work status") {
    if (entry.unsetMeaning !== "triage-floor") {
      throw new Error('Field "Work status" must declare unsetMeaning: "triage-floor"');
    }
    validateWorkStatusTransitions(entry.transitions, seenOptions);
  } else if (entry.transitions !== undefined || entry.unsetMeaning !== undefined) {
    throw new Error(`Field ${entry.name} must not declare transitions or unsetMeaning`);
  }
}

export function validateIssueFieldsManifest(manifest) {
  if (!isPlainObject(manifest)) {
    throw new Error("Issue fields manifest must be a JSON object");
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(`Unsupported schemaVersion: ${manifest.schemaVersion}`);
  }
  validateIssueTypes(manifest.issueTypes);
  if (!Array.isArray(manifest.fields) || manifest.fields.length === 0) {
    throw new Error("Issue fields manifest must declare a non-empty fields array");
  }
  const seenFields = new Set();
  for (const entry of manifest.fields) {
    validateFieldEntry(entry, seenFields);
  }
  for (const requiredField of Object.keys(CANONICAL_FIELDS)) {
    if (!seenFields.has(requiredField)) {
      throw new Error(`Issue fields manifest is missing canonical field "${requiredField}"`);
    }
  }
  return manifest;
}

export async function loadIssueFieldsManifest(file = DEFAULT_ISSUE_FIELDS_PATH) {
  const parsed = JSON.parse(await readFile(file, "utf8"));
  return validateIssueFieldsManifest(parsed);
}

async function main() {
  const manifestPath = resolveManifestPath(
    process.argv.slice(2),
    "components/issue-fields/fields.json",
    DEFAULT_ISSUE_FIELDS_PATH,
  );
  const manifest = await loadIssueFieldsManifest(manifestPath);
  const optionCount = manifest.fields.reduce((sum, field) => sum + field.options.length, 0);
  process.stdout.write(
    `issue-fields: ${manifest.issueTypes.length} issue type(s), ${manifest.fields.length} field(s) (${optionCount} options) valid.\n`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
