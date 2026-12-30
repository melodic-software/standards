#!/usr/bin/env node

import { existsSync } from "node:fs";
import { glob, readFile } from "node:fs/promises";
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
const ACTIONS_AND_WORKFLOWS = ".github/**/*.{yml,yaml}";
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

const REVIEW_ONLY_REPOSITORY = new RegExp(
  POLICY_SCHEMA.properties.autoMerge.properties.reviewOnly.items.properties.repository.pattern,
  "u",
);

const WAIVE_BY_RULE = {
  "schedule-not-standard": "schedule",
  "cooldown-below-minimum": "cooldown",
  "cooldown-soak-bypassed": "cooldown",
  "cooldown-major-below-major-class": "cooldown",
  "cooldown-major-days-missing": "cooldown",
  "cooldown-exclude-outside-fast-track": "cooldown",
  "github-actions-cooldown-exclude-incomplete": "cooldown",
  "github-actions-groups-incomplete": "groups",
  "groups-missing": "groups",
};

const SEMVER_COOLDOWN_KEYS = ["semver-major-days", "semver-minor-days", "semver-patch-days"];
const UNSUPPORTED_SEMVER_COOLDOWN_ECOSYSTEMS = new Set([
  "bazel",
  "devcontainers",
  "docker",
  "docker-compose",
  "github-actions",
  "gitsubmodule",
  "helm",
  "nix",
  "opentofu",
  "pre-commit",
  "terraform",
  "vcpkg",
]);

function finding(rule, entry, message) {
  return entry === undefined ? { rule, message } : { rule, entry, message };
}

async function readYamlMapping(filePath, label) {
  let source;
  try {
    source = await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return undefined;
    }
    throw new ConfigurationError(`${label} could not be read at ${filePath}: ${error.message}`);
  }
  const document = parseDocument(source, {
    merge: false,
    prettyErrors: true,
    strict: true,
    uniqueKeys: true,
  });
  if (document.errors.length > 0) {
    throw new ConfigurationError(
      `${label} at ${filePath} is not valid YAML: ${document.errors[0].message}`,
    );
  }
  const value = document.toJS({ maxAliasCount: 0 });
  if (!isMapping(value)) {
    throw new ConfigurationError(`${label} at ${filePath} must be a mapping`);
  }
  return value;
}

function movedBySync(ref, policy) {
  const patterns = [
    ...policy.trustTiers.own.ecosystems["github-actions"],
    ...Object.entries(policy.autoMerge.publishers ?? {})
      .filter(([, { tier }]) => tier === "auto")
      .map(([pattern]) => pattern),
  ];
  return (
    !/@[0-9a-f]{40}$/u.test(ref) && patterns.some((pattern) => ref.startsWith(pattern.slice(0, -1)))
  );
}

function usesIn(node) {
  if (Array.isArray(node)) return node.flatMap(usesIn);
  if (!isMapping(node)) return [];
  return Object.entries(node).flatMap(([key, value]) =>
    key === "uses" && typeof value === "string" ? [value] : usesIn(value),
  );
}

async function externalActions(root) {
  const refs = new Set();
  for await (const file of glob(ACTIONS_AND_WORKFLOWS, { cwd: root })) {
    for (const ref of usesIn(await readYamlMapping(path.join(root, file), "workflow file"))) {
      if (!/^(?:[.]|[$])[/]/u.test(ref)) refs.add(ref);
    }
  }
  return [...refs];
}

async function missingConfigFindings(root, dependabotPath, { policy, repository }) {
  const report = (reason) => [
    finding(
      "dependabot-config-missing",
      undefined,
      `the repository declares no ${dependabotPath}, ${reason}`,
    ),
  ];
  if (!policy.actionsOnlyRepositories?.includes(repository)) {
    return report("so no dependency-update policy is enforced");
  }
  const refs = await externalActions(root);
  const others = refs.filter((ref) => !movedBySync(ref, policy)).map((ref) => JSON.stringify(ref));
  if (refs.length > 0 && others.length === 0) return [];
  const reason =
    refs.length === 0
      ? "and its workflows use no action"
      : `and the standards sync does not move ${others.join(", ")}`;
  return report(
    `${reason}. Fix: add the file and take the repository out of actionsOnlyRepositories in policy.json, or use only actions that the sync moves.`,
  );
}

function entryKey(entry) {
  const location =
    typeof entry.directory === "string" ? entry.directory : entry.directories.join(",");
  return `${entry["package-ecosystem"]}:${location}`;
}

function fastTrackList(policy, name) {
  const value = policy.fastTrack[name];
  return Array.isArray(value) ? value : [];
}

function zeroCooldownTierPatterns(policy, ecosystem) {
  return Object.values(policy.trustTiers ?? {})
    .filter((tier) => tier.cooldownDays === 0)
    .map((tier) => tier.ecosystems?.[ecosystem])
    .filter(Array.isArray)
    .flat()
    .filter((pattern) => pattern !== "*");
}

function cooldownClassFindings(key, entry, policy) {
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
          key,
          `cooldown ${unsupportedKeys.join(", ")} not supported by GitHub Dependabot for package-ecosystem ${JSON.stringify(ecosystem)}; remove them and rely on default-days`,
        ),
      );
    }
  }
  const majorDays = cooldown?.["semver-major-days"];
  if (!semverUnsupported && isMapping(cooldown) && typeof majorDays !== "number") {
    findings.push(
      finding(
        "cooldown-major-days-missing",
        key,
        `cooldown.semver-major-days must be set to >= ${policy.cooldownDays.major} (the major class) for package-ecosystem ${JSON.stringify(ecosystem)}`,
      ),
    );
  }
  if (
    !semverUnsupported &&
    typeof majorDays === "number" &&
    majorDays < policy.cooldownDays.major
  ) {
    findings.push(
      finding(
        "cooldown-major-below-major-class",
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

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function tierEcosystemPatterns(policy, tierNames, ecosystem) {
  return [
    ...new Set(
      tierNames
        .flatMap((tierName) => policy.trustTiers?.[tierName]?.ecosystems?.[ecosystem] ?? [])
        .filter((pattern) => pattern !== "*"),
    ),
  ].sort(compareCodeUnits);
}

function isVersionUpdateGroup(group) {
  if (!isMapping(group)) {
    return false;
  }
  const appliesTo = group["applies-to"];
  const isVersion = appliesTo === undefined || appliesTo === "version-updates";
  const excludePatterns = group["exclude-patterns"];
  return isVersion && !(Array.isArray(excludePatterns) && excludePatterns.includes("*"));
}

function isCatchAllGroup(group, catchAllPattern) {
  const excludePatterns = Array.isArray(group?.["exclude-patterns"])
    ? group["exclude-patterns"]
    : [];
  return (
    isVersionUpdateGroup(group) &&
    excludePatterns.length === 0 &&
    Array.isArray(group.patterns) &&
    group.patterns.includes(catchAllPattern) &&
    group["update-types"] === undefined
  );
}

function isPatternExcluded(pattern, excludePatterns) {
  return excludePatterns.some(
    (excluded) =>
      typeof excluded === "string" &&
      (excluded === "*" || excluded === pattern || path.posix.matchesGlob(pattern, excluded)),
  );
}

function matchesRequiredUpdateTypes(group, requiredUpdateTypes) {
  const updateTypes = Array.isArray(group["update-types"]) ? group["update-types"] : [];
  return (
    updateTypes.length === requiredUpdateTypes.length &&
    requiredUpdateTypes.every((kind) => updateTypes.includes(kind))
  );
}

function effectiveGroupPatterns(group) {
  const excludePatterns = Array.isArray(group["exclude-patterns"]) ? group["exclude-patterns"] : [];
  return group.patterns.filter(
    (pattern) => typeof pattern === "string" && !isPatternExcluded(pattern, excludePatterns),
  );
}

function minorPatchGroupCoveredPatterns(groupsBeforeCatchAll, requiredUpdateTypes) {
  const covered = new Set();
  for (const group of groupsBeforeCatchAll) {
    if (
      !isVersionUpdateGroup(group) ||
      !matchesRequiredUpdateTypes(group, requiredUpdateTypes) ||
      !Array.isArray(group.patterns)
    ) {
      continue;
    }
    for (const pattern of effectiveGroupPatterns(group)) {
      covered.add(pattern);
    }
  }
  return covered;
}

function githubActionsGroupsFinding(key, entry, policy, requiredGroups) {
  const groupList = isMapping(entry.groups) ? Object.values(entry.groups) : [];
  const catchAllIndex = groupList.findIndex((group) =>
    isCatchAllGroup(group, requiredGroups.catchAllPattern),
  );
  if (catchAllIndex === -1) {
    return finding(
      "github-actions-groups-incomplete",
      key,
      `github-actions groups must end with a catch-all version-updates group matching ${JSON.stringify(requiredGroups.catchAllPattern)} without update-types so major and community updates stay grouped`,
    );
  }
  const beforeCatchAll = groupList.slice(0, catchAllIndex);
  const covered = minorPatchGroupCoveredPatterns(
    beforeCatchAll,
    requiredGroups.minorPatchUpdateTypes,
  );
  const platformExpected = tierEcosystemPatterns(
    policy,
    requiredGroups.platformTiers,
    "github-actions",
  );
  const ecosystemExpected = tierEcosystemPatterns(
    policy,
    requiredGroups.ecosystemTiers,
    "github-actions",
  );
  const missing = [...new Set([...platformExpected, ...ecosystemExpected])]
    .filter((pattern) => !covered.has(pattern))
    .sort(compareCodeUnits);
  if (missing.length === 0) {
    return undefined;
  }
  return finding(
    "github-actions-groups-incomplete",
    key,
    `github-actions groups before the catch-all group must cover every platform and ecosystem pattern for ${JSON.stringify(requiredGroups.minorPatchUpdateTypes)} updates; missing: ${JSON.stringify(missing)}`,
  );
}

function githubActionsContractFindings(key, entry, policy) {
  const contract = policy.githubActionsContract;
  if (entry["package-ecosystem"] !== "github-actions" || !isMapping(contract)) {
    return [];
  }
  const findings = [];
  const labels = Array.isArray(entry.labels) ? entry.labels : [];
  const missingLabels = contract.requiredLabels
    .filter((label) => !labels.includes(label))
    .sort(compareCodeUnits);
  if (missingLabels.length > 0) {
    findings.push(
      finding(
        "github-actions-labels-missing",
        key,
        `github-actions entry must include required labels ${JSON.stringify(contract.requiredLabels)}; missing: ${JSON.stringify(missingLabels)}`,
      ),
    );
  }
  if (contract.requireCooldownExclude) {
    const expectedExclude = [
      ...new Set([
        ...fastTrackList(policy, "github-actions"),
        ...fastTrackList(policy, "own"),
        ...zeroCooldownTierPatterns(policy, "github-actions"),
      ]),
    ].sort(compareCodeUnits);
    const exclude = Array.isArray(entry.cooldown?.exclude) ? entry.cooldown.exclude : [];
    const missingExclude = expectedExclude.filter((pattern) => !exclude.includes(pattern));
    if (missingExclude.length > 0) {
      findings.push(
        finding(
          "github-actions-cooldown-exclude-incomplete",
          key,
          `github-actions cooldown.exclude must list the canonical zero-cooldown vendor patterns ${JSON.stringify(expectedExclude)}; missing: ${JSON.stringify(missingExclude)}`,
        ),
      );
    }
  }
  const groupFinding = githubActionsGroupsFinding(key, entry, policy, contract.requiredGroups);
  if (groupFinding) {
    findings.push(groupFinding);
  }
  return findings;
}

function scheduleFindings(key, entry, policy) {
  const interval = entry.schedule?.interval;
  const ecosystem = entry["package-ecosystem"];
  const accepted = acceptedIntervals(policy, ecosystem);
  if (accepted.includes(interval)) {
    return [];
  }
  const expected =
    accepted.length === 1
      ? JSON.stringify(accepted[0])
      : `one of ${JSON.stringify(accepted)} for ${ecosystem}`;
  return [
    finding(
      "schedule-not-standard",
      key,
      `schedule.interval must be ${expected}, found ${JSON.stringify(interval ?? null)}`,
    ),
  ];
}

function cooldownDaysBelowMinimum(entry, policy) {
  const dayKeys = UNSUPPORTED_SEMVER_COOLDOWN_ECOSYSTEMS.has(entry["package-ecosystem"])
    ? ["default-days"]
    : ["default-days", ...SEMVER_COOLDOWN_KEYS];
  return dayKeys.filter((dayKey) => {
    const value = entry.cooldown?.[dayKey];
    if (dayKey === "default-days") {
      return typeof value !== "number" || value < policy.cooldownMinimumDays;
    }
    return typeof value === "number" && value < policy.cooldownMinimumDays;
  });
}

function cooldownFindings(key, entry, policy) {
  const belowFloor = cooldownDaysBelowMinimum(entry, policy);
  if (belowFloor.length > 0) {
    return [
      finding(
        "cooldown-below-minimum",
        key,
        `cooldown ${belowFloor.join(", ")} must each be an integer >= ${policy.cooldownMinimumDays}`,
      ),
    ];
  }
  const exclude = entry.cooldown?.exclude;
  const include = entry.cooldown?.include;
  const matchAllExclude = Array.isArray(exclude) && exclude.includes("*");
  const restrictiveInclude = Array.isArray(include) && include.length > 0;
  if (!matchAllExclude && !restrictiveInclude) {
    return [];
  }
  return [
    finding(
      "cooldown-soak-bypassed",
      key,
      matchAllExclude
        ? 'cooldown.exclude contains the match-all pattern "*", so the soak applies to nothing'
        : "cooldown.include restricts the soak to a subset, so most updates skip it",
    ),
  ];
}

function groupsFindings(key, entry, policy) {
  const groupValues = isMapping(entry.groups) ? Object.values(entry.groups) : [];
  if (!policy.requireGroups || groupValues.some(isVersionUpdateGroup)) {
    return [];
  }
  return [
    finding(
      "groups-missing",
      key,
      "a groups block covering version updates is required so related bumps batch into one pull request",
    ),
  ];
}

function pullRequestLimitFindings(key, entry, policy) {
  const limit = entry["open-pull-requests-limit"];
  if (typeof limit !== "number") {
    return [];
  }
  if (limit < 1) {
    return [
      finding(
        "pr-limit-disables-updates",
        key,
        `open-pull-requests-limit of ${limit} disables version updates; set it between 1 and ${policy.maxOpenPullRequests}`,
      ),
    ];
  }
  if (limit > policy.maxOpenPullRequests) {
    return [
      finding(
        "pr-limit-too-high",
        key,
        `open-pull-requests-limit must be <= ${policy.maxOpenPullRequests}, found ${limit}`,
      ),
    ];
  }
  return [];
}

function ignoreFindings(key, entry) {
  const ignore = Array.isArray(entry.ignore) ? entry.ignore : [];
  const disablesUpdates = ignore.some(
    (rule) =>
      isMapping(rule) &&
      rule["dependency-name"] === "*" &&
      rule.versions === undefined &&
      rule["update-types"] === undefined,
  );
  if (!disablesUpdates) {
    return [];
  }
  return [
    finding(
      "ignore-disables-updates",
      key,
      'an ignore rule for dependency-name "*" with no version or update-type narrowing suppresses every update',
    ),
  ];
}

function entryFindings(key, entry, policy) {
  return [
    ...scheduleFindings(key, entry, policy),
    ...cooldownFindings(key, entry, policy),
    ...cooldownClassFindings(key, entry, policy),
    ...groupsFindings(key, entry, policy),
    ...pullRequestLimitFindings(key, entry, policy),
    ...ignoreFindings(key, entry),
    ...githubActionsContractFindings(key, entry, policy),
  ];
}

function unusedReviewOnlyFindings(policy, repository, updates) {
  const covers = (entry, { ecosystem, directory }) =>
    isMapping(entry) &&
    entry["package-ecosystem"] === ecosystem &&
    [entry.directory, ...(Array.isArray(entry.directories) ? entry.directories : [])].some(
      (pattern) => typeof pattern === "string" && path.posix.matchesGlob(directory, pattern),
    );
  return policy.autoMerge.reviewOnly
    .filter((listed) => listed.repository.toLowerCase() === repository?.toLowerCase())
    .filter((listed) => !updates.some((entry) => covers(entry, listed)))
    .map(({ ecosystem, directory, dependency }) =>
      finding(
        "review-only-directory-unused",
        `${ecosystem}:${directory}`,
        `standards components/dependabot-policy/policy.json autoMerge.reviewOnly sends ${dependency} in this directory to an AI review, but no updates entry covers the directory. Fix: if the dependency moved, correct the policy entry's directory and basis; if the dependency or the directory is gone, remove the policy entry; if both are still there, restore the updates entry. An updates entry for a directory that does not exist is not a fix.`,
      ),
    );
}

function malformedEntryFinding(index, entry) {
  if (!isMapping(entry)) {
    return finding(
      "malformed-update-entry",
      `updates[${index}]`,
      "each updates entry must be a mapping with a package-ecosystem and a directory",
    );
  }
  const ecosystem = entry["package-ecosystem"];
  const hasDirectory = typeof entry.directory === "string" || Array.isArray(entry.directories);
  if (typeof ecosystem !== "string" || ecosystem.length === 0 || !hasDirectory) {
    return finding(
      "incomplete-update-entry",
      `updates[${index}]`,
      "each updates entry requires package-ecosystem and directory or directories",
    );
  }
  return undefined;
}

function unwaivedEntryFindings(key, entry, { policy, exceptions, consumedWaives }) {
  const exception = Object.hasOwn(exceptions, key) ? exceptions[key] : undefined;
  const waived = new Set(exception?.waives ?? []);
  return entryFindings(key, entry, policy).filter(({ rule }) => {
    const waiveCategory = WAIVE_BY_RULE[rule];
    if (!waiveCategory || !waived.has(waiveCategory)) {
      return true;
    }
    consumedWaives.add(`${key}\0${waiveCategory}`);
    return false;
  });
}

function exceptionDriftFindings(exceptions, seenKeys, consumedWaives) {
  return Object.entries(exceptions).flatMap(([key, exception]) => {
    if (!seenKeys.has(key)) {
      return [
        finding(
          "exception-inventory-drift",
          key,
          "dependabot-policy exception names an updates entry that does not exist",
        ),
      ];
    }
    return exception.waives
      .filter((waiveCategory) => !consumedWaives.has(`${key}\0${waiveCategory}`))
      .map((waiveCategory) =>
        finding(
          "exception-inventory-drift",
          key,
          `waives ${JSON.stringify(waiveCategory)} but that rule is already satisfied; remove the unused waiver`,
        ),
      );
  });
}

function dependabotFindings(dependabot, { policy, exceptions, repository }) {
  const findings = [];
  if (dependabot.version !== 2) {
    findings.push(
      finding(
        "unsupported-version",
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
        undefined,
        "dependabot config declares no updates entries, so no dependency-update policy is enforced",
      ),
    );
  }

  const consumedWaives = new Set();
  const seenKeys = new Set();
  for (const [index, entry] of updates.entries()) {
    const malformed = malformedEntryFinding(index, entry);
    if (malformed) {
      findings.push(malformed);
      continue;
    }
    const key = entryKey(entry);
    seenKeys.add(key);
    findings.push(...unwaivedEntryFindings(key, entry, { policy, exceptions, consumedWaives }));
  }

  findings.push(...unusedReviewOnlyFindings(policy, repository, updates));
  findings.push(...exceptionDriftFindings(exceptions, seenKeys, consumedWaives));
  return findings;
}

export async function auditRepository({
  root = process.cwd(),
  repository,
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
  const exceptions =
    rawConfig === undefined
      ? {}
      : (validateAgainstSchema(rawConfig, validateConfigStructure, "dependabot policy")
          .exceptions ?? {});

  const dependabot = await readYamlMapping(resolve(dependabotPath), "dependabot config");
  const findings =
    dependabot === undefined
      ? await missingConfigFindings(root, dependabotPath, {
          policy,
          repository,
        })
      : dependabotFindings(dependabot, { policy, exceptions, repository });
  return sortFindings(findings, dependabotPath);
}

function sortFindings(findings, file) {
  const unique = new Map();
  for (const { rule, ...details } of findings) {
    const key = [details.entry ?? "", rule, details.message].join("\0");
    if (!unique.has(key)) {
      unique.set(key, { rule, file, ...details });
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
        repository: { type: "string" },
        root: { default: process.cwd(), type: "string" },
      },
      strict: true,
    });
    if (values.repository !== undefined && !REVIEW_ONLY_REPOSITORY.test(values.repository)) {
      throw new Error(
        `--repository is ${JSON.stringify(values.repository)}, which cannot match a review-only entry of the policy. Fix: pass the full name, <owner>/<name>. Leaving the option out is not a fix, because it skips the review-only check.`,
      );
    }
    return {
      root: values.root,
      configPath: values.config,
      dependabotPath: values.dependabot,
      policyPath: values.policy,
      repository: values.repository,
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
      process.stdout.write(
        existsSync(path.resolve(options.root, options.dependabotPath))
          ? "Dependabot policy passed.\n"
          : `Dependabot policy passed without ${options.dependabotPath}: the standards sync moves every action in ${ACTIONS_AND_WORKFLOWS}.\n`,
      );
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
