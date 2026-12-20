#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import Ajv2020 from "ajv/dist/2020.js";
import { parseDocument } from "yaml";

import {
  ConfigurationError,
  isMapping,
  parseUniqueJson,
  readOptionalJson,
  validateAgainstSchema,
} from "../runner-policy/policy-input.mjs";

export { ConfigurationError, parseUniqueJson };

const MODULE_DIRECTORY = import.meta.dirname;
const DEFAULT_POLICY_PATH = path.join(MODULE_DIRECTORY, "policy.json");
const DEFAULT_CONFIG_PATH = ".github/dependabot-policy.json";
const DEFAULT_DEPENDABOT_PATH = ".github/dependabot.yml";
const POLICY_SCHEMA_PATH = path.join(MODULE_DIRECTORY, "policy.schema.json");
const CONFIG_SCHEMA_PATH = path.join(MODULE_DIRECTORY, "dependabot-policy.schema.json");
const POLICY_SCHEMA = parseUniqueJson(
  await readFile(POLICY_SCHEMA_PATH, "utf8"),
  `dependabot policy schema at ${POLICY_SCHEMA_PATH}`,
);
const CONFIG_SCHEMA = parseUniqueJson(
  await readFile(CONFIG_SCHEMA_PATH, "utf8"),
  `repository dependabot policy schema at ${CONFIG_SCHEMA_PATH}`,
);
const SCHEMA_VALIDATOR = new Ajv2020({
  allErrors: false,
  strict: true,
  validateFormats: false,
});
const validatePolicyStructure = SCHEMA_VALIDATOR.compile(POLICY_SCHEMA);
const validateConfigStructure = SCHEMA_VALIDATOR.compile(CONFIG_SCHEMA);

const WAIVE_BY_RULE = {
  "schedule-not-standard": "schedule",
  "cooldown-below-minimum": "cooldown",
  "cooldown-soak-bypassed": "cooldown",
  "cooldown-major-below-major-class": "cooldown",
  "cooldown-exclude-outside-fast-track": "cooldown",
  "groups-missing": "groups",
};

const SEMVER_COOLDOWN_KEYS = ["semver-major-days", "semver-minor-days", "semver-patch-days"];
const UNSUPPORTED_SEMVER_COOLDOWN_ECOSYSTEMS = new Set(["github-actions"]);

function finding(rule, file, entry, message) {
  return entry === undefined ? { rule, file, message } : { rule, file, entry, message };
}

async function readDependabot(filePath) {
  let source;
  try {
    source = await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return undefined;
    }
    throw new ConfigurationError(
      `dependabot config could not be read at ${filePath}: ${error.message}`,
    );
  }
  const document = parseDocument(source, {
    maxAliasCount: 0,
    merge: false,
    prettyErrors: true,
    strict: true,
    uniqueKeys: true,
  });
  if (document.errors.length > 0) {
    throw new ConfigurationError(
      `dependabot config at ${filePath} is not valid YAML: ${document.errors[0].message}`,
    );
  }
  const value = document.toJS({ maxAliasCount: 0 });
  if (!isMapping(value)) {
    throw new ConfigurationError(`dependabot config at ${filePath} must be a mapping`);
  }
  return value;
}

function entryKey(entry) {
  const ecosystem = entry["package-ecosystem"];
  const prefix = typeof ecosystem === "string" && ecosystem.length > 0 ? ecosystem : "?";
  if (typeof entry.directory === "string") {
    return `${prefix}:${entry.directory}`;
  }
  if (Array.isArray(entry.directories)) {
    return `${prefix}:${entry.directories.join(",")}`;
  }
  return `${prefix}:?`;
}

function fastTrackList(policy, name) {
  const value = Object.hasOwn(policy.fastTrack, name) ? policy.fastTrack[name] : undefined;
  return Array.isArray(value) ? value : [];
}

function zeroCooldownTierPatterns(policy, ecosystem) {
  const patterns = [];
  for (const tier of Object.values(policy.trustTiers ?? {})) {
    if (tier.cooldownDays !== 0 || !isMapping(tier.ecosystems)) {
      continue;
    }
    const list = Object.hasOwn(tier.ecosystems, ecosystem) ? tier.ecosystems[ecosystem] : undefined;
    if (Array.isArray(list)) {
      for (const pattern of list) {
        if (pattern !== "*") {
          patterns.push(pattern);
        }
      }
    }
  }
  return patterns;
}

function cooldownClassFindings(file, key, entry, policy) {
  const findings = [];
  const cooldown = entry.cooldown;
  const ecosystem = entry["package-ecosystem"];
  const semverUnsupported = UNSUPPORTED_SEMVER_COOLDOWN_ECOSYSTEMS.has(ecosystem);
  if (semverUnsupported && isMapping(cooldown)) {
    const unsupportedKeys = SEMVER_COOLDOWN_KEYS.filter((dayKey) =>
      Object.hasOwn(cooldown, dayKey),
    );
    if (unsupportedKeys.length > 0) {
      findings.push(
        finding(
          "cooldown-semver-days-unsupported",
          file,
          key,
          `cooldown ${unsupportedKeys.join(", ")} not supported by GitHub Dependabot for package-ecosystem ${JSON.stringify(ecosystem)}; remove them and rely on default-days`,
        ),
      );
    }
  }
  const majorDays = cooldown?.["semver-major-days"];
  if (
    !semverUnsupported &&
    typeof majorDays === "number" &&
    majorDays < policy.cooldownDays.major
  ) {
    findings.push(
      finding(
        "cooldown-major-below-major-class",
        file,
        key,
        `cooldown.semver-major-days must be >= ${policy.cooldownDays.major} (the major class), found ${majorDays}`,
      ),
    );
  }
  const allowed = new Set([
    ...fastTrackList(policy, ecosystem),
    ...zeroCooldownTierPatterns(policy, ecosystem),
  ]);
  if (ecosystem === "github-actions") {
    for (const pattern of fastTrackList(policy, "own")) {
      allowed.add(pattern);
    }
  }
  const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const exclude = Array.isArray(cooldown?.exclude) ? cooldown.exclude : [];
  const outside = [...new Set(exclude)]
    .filter((pattern) => !allowed.has(pattern))
    .sort(compareCodeUnits);
  if (outside.length > 0) {
    findings.push(
      finding(
        "cooldown-exclude-outside-fast-track",
        file,
        key,
        `cooldown.exclude may list only the ${ecosystem} fast track ${JSON.stringify([...allowed].sort(compareCodeUnits))}; outside it: ${JSON.stringify(outside)}`,
      ),
    );
  }
  return findings;
}

function acceptedIntervals(policy, ecosystem) {
  const overrides = policy.scheduleIntervalByEcosystem ?? {};
  return Object.hasOwn(overrides, ecosystem)
    ? overrides[ecosystem].accepted
    : [policy.scheduleInterval];
}

function entryFindings(file, key, entry, policy) {
  const findings = [];
  const interval = entry.schedule?.interval;
  const ecosystem = entry["package-ecosystem"];
  const accepted = acceptedIntervals(policy, ecosystem);
  if (!accepted.includes(interval)) {
    const expected =
      accepted.length === 1
        ? JSON.stringify(accepted[0])
        : `one of ${JSON.stringify(accepted)} for ${ecosystem}`;
    findings.push(
      finding(
        "schedule-not-standard",
        file,
        key,
        `schedule.interval must be ${expected}, found ${JSON.stringify(interval ?? null)}`,
      ),
    );
  }
  const cooldown = entry.cooldown;
  const dayKeys = UNSUPPORTED_SEMVER_COOLDOWN_ECOSYSTEMS.has(ecosystem)
    ? ["default-days"]
    : ["default-days", ...SEMVER_COOLDOWN_KEYS];
  const belowFloor = dayKeys.filter((dayKey) => {
    const value = cooldown?.[dayKey];
    if (dayKey === "default-days") {
      return typeof value !== "number" || value < policy.cooldownMinimumDays;
    }
    return typeof value === "number" && value < policy.cooldownMinimumDays;
  });
  if (belowFloor.length > 0) {
    findings.push(
      finding(
        "cooldown-below-minimum",
        file,
        key,
        `cooldown ${belowFloor.join(", ")} must each be an integer >= ${policy.cooldownMinimumDays}`,
      ),
    );
  } else {
    const exclude = cooldown?.exclude;
    const include = cooldown?.include;
    const matchAllExclude = Array.isArray(exclude) && exclude.includes("*");
    const restrictiveInclude = Array.isArray(include) && include.length > 0;
    if (matchAllExclude || restrictiveInclude) {
      findings.push(
        finding(
          "cooldown-soak-bypassed",
          file,
          key,
          matchAllExclude
            ? 'cooldown.exclude contains the match-all pattern "*", so the soak applies to nothing'
            : "cooldown.include restricts the soak to a subset, so most updates skip it",
        ),
      );
    }
  }
  findings.push(...cooldownClassFindings(file, key, entry, policy));
  if (policy.requireGroups) {
    const groupValues = isMapping(entry.groups) ? Object.values(entry.groups) : [];
    const coversVersionUpdates = groupValues.some((group) => {
      if (!isMapping(group)) {
        return false;
      }
      const appliesTo = group["applies-to"];
      const isVersionGroup = appliesTo === undefined || appliesTo === "version-updates";
      const excludePatterns = group["exclude-patterns"];
      const excludesEverything = Array.isArray(excludePatterns) && excludePatterns.includes("*");
      return isVersionGroup && !excludesEverything;
    });
    if (!coversVersionUpdates) {
      findings.push(
        finding(
          "groups-missing",
          file,
          key,
          "a groups block covering version updates is required so related bumps batch into one pull request",
        ),
      );
    }
  }
  const limit = entry["open-pull-requests-limit"];
  if (typeof limit === "number" && limit < 1) {
    findings.push(
      finding(
        "pr-limit-disables-updates",
        file,
        key,
        `open-pull-requests-limit of ${limit} disables version updates; set it between 1 and ${policy.maxOpenPullRequests}`,
      ),
    );
  } else if (typeof limit === "number" && limit > policy.maxOpenPullRequests) {
    findings.push(
      finding(
        "pr-limit-too-high",
        file,
        key,
        `open-pull-requests-limit must be <= ${policy.maxOpenPullRequests}, found ${limit}`,
      ),
    );
  }
  const ignore = Array.isArray(entry.ignore) ? entry.ignore : [];
  const disablingIgnore = ignore.some(
    (rule) =>
      isMapping(rule) &&
      rule["dependency-name"] === "*" &&
      rule.versions === undefined &&
      rule["update-types"] === undefined,
  );
  if (disablingIgnore) {
    findings.push(
      finding(
        "ignore-disables-updates",
        file,
        key,
        'an ignore rule for dependency-name "*" with no version or update-type narrowing suppresses every update',
      ),
    );
  }
  return findings;
}

export async function auditRepository({
  root = process.cwd(),
  configPath = DEFAULT_CONFIG_PATH,
  policyPath = DEFAULT_POLICY_PATH,
  dependabotPath = DEFAULT_DEPENDABOT_PATH,
} = {}) {
  const resolvedRoot = path.resolve(root);
  const resolve = (candidate) =>
    path.isAbsolute(candidate) ? candidate : path.join(resolvedRoot, candidate);
  const policy = validateAgainstSchema(
    await readOptionalJson(resolve(policyPath), "dependabot policy"),
    validatePolicyStructure,
    "policy",
  );
  if (policy.cooldownMinimumDays !== policy.cooldownDays.patch) {
    throw new ConfigurationError(
      `policy.cooldownMinimumDays (${policy.cooldownMinimumDays}) must equal policy.cooldownDays.patch (${policy.cooldownDays.patch})`,
    );
  }
  const rawConfig = await readOptionalJson(resolve(configPath), "repository dependabot policy");
  const config =
    rawConfig === undefined
      ? { schemaVersion: 1, exceptions: {} }
      : validateAgainstSchema(rawConfig, validateConfigStructure, "dependabot policy");
  const exceptions = config.exceptions ?? {};

  const dependabot = await readDependabot(resolve(dependabotPath));
  const findings = [];
  const file = DEFAULT_DEPENDABOT_PATH;
  if (dependabot === undefined) {
    findings.push(
      finding(
        "dependabot-config-missing",
        file,
        undefined,
        "the repository declares no .github/dependabot.yml, so no dependency-update policy is enforced",
      ),
    );
    return sortFindings(findings);
  }

  if (dependabot.version !== 2) {
    findings.push(
      finding(
        "unsupported-version",
        file,
        undefined,
        `dependabot config version must be 2, found ${JSON.stringify(dependabot.version ?? null)}`,
      ),
    );
  }
  const updates = Array.isArray(dependabot.updates) ? dependabot.updates : [];
  if (updates.length === 0) {
    findings.push(
      finding(
        "updates-missing",
        file,
        undefined,
        "dependabot config declares no updates entries, so no dependency-update policy is enforced",
      ),
    );
  }

  const consumedWaives = new Set();
  const seenKeys = new Set();
  for (const [index, entry] of updates.entries()) {
    if (!isMapping(entry)) {
      findings.push(
        finding(
          "malformed-update-entry",
          file,
          `updates[${index}]`,
          "each updates entry must be a mapping with a package-ecosystem and a directory",
        ),
      );
      continue;
    }
    const ecosystem = entry["package-ecosystem"];
    const hasDirectory = typeof entry.directory === "string" || Array.isArray(entry.directories);
    if (typeof ecosystem !== "string" || ecosystem.length === 0 || !hasDirectory) {
      findings.push(
        finding(
          "incomplete-update-entry",
          file,
          `updates[${index}]`,
          "each updates entry requires package-ecosystem and directory or directories",
        ),
      );
      continue;
    }
    const key = entryKey(entry);
    seenKeys.add(key);
    const exception = Object.hasOwn(exceptions, key) ? exceptions[key] : undefined;
    const waived = new Set(exception?.waives ?? []);
    for (const item of entryFindings(file, key, entry, policy)) {
      const waiveCategory = WAIVE_BY_RULE[item.rule];
      if (waiveCategory && waived.has(waiveCategory)) {
        consumedWaives.add(`${key}\0${waiveCategory}`);
        continue;
      }
      findings.push(item);
    }
  }

  for (const [key, exception] of Object.entries(exceptions)) {
    if (!seenKeys.has(key)) {
      findings.push(
        finding(
          "exception-inventory-drift",
          file,
          key,
          "dependabot-policy exception names an updates entry that does not exist",
        ),
      );
      continue;
    }
    for (const waiveCategory of exception.waives) {
      if (!consumedWaives.has(`${key}\0${waiveCategory}`)) {
        findings.push(
          finding(
            "exception-inventory-drift",
            file,
            key,
            `waives ${JSON.stringify(waiveCategory)} but that rule is already satisfied; remove the unused waiver`,
          ),
        );
      }
    }
  }

  return sortFindings(findings);
}

function sortFindings(findings) {
  const unique = new Map();
  for (const item of findings) {
    const key = [item.file, item.entry ?? "", item.rule, item.message].join("\0");
    if (!unique.has(key)) {
      unique.set(key, item);
    }
  }
  return [...unique].sort(([left], [right]) => left.localeCompare(right)).map(([, item]) => item);
}

export function parseArguments(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        config: { default: DEFAULT_CONFIG_PATH, type: "string" },
        dependabot: { default: DEFAULT_DEPENDABOT_PATH, type: "string" },
        json: { default: false, type: "boolean" },
        policy: { default: DEFAULT_POLICY_PATH, type: "string" },
        root: { default: process.cwd(), type: "string" },
      },
      strict: true,
    });
    return {
      root: values.root,
      configPath: values.config,
      dependabotPath: values.dependabot,
      policyPath: values.policy,
      json: values.json,
    };
  } catch (error) {
    throw new ConfigurationError(error instanceof Error ? error.message : String(error));
  }
}

async function main() {
  try {
    const { json, ...options } = parseArguments(process.argv.slice(2));
    const findings = await auditRepository(options);
    if (json) {
      process.stdout.write(`${JSON.stringify({ findings, ok: findings.length === 0 }, null, 2)}\n`);
    } else if (findings.length === 0) {
      process.stdout.write("Dependabot policy passed.\n");
    } else {
      for (const item of findings) {
        const location = item.entry ? `${item.file}#${item.entry}` : item.file;
        process.stderr.write(`${location}: ${item.rule}: ${item.message}\n`);
      }
    }
    process.exitCode = findings.length === 0 ? 0 : 1;
  } catch (error) {
    const output = error instanceof Error ? error.message : String(error);
    process.stderr.write(`dependabot-policy: ${output}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
