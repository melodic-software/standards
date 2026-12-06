#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { lstat, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  detectGitRenames,
  formatConfigJson,
  parseTransferSpec,
  shrinkRatchets,
  transferRatchet,
} from "./ratchet-ops.mjs";

export { detectGitRenames, parseTransferSpec, shrinkRatchets, transferRatchet };

const MODULE_DIRECTORY = import.meta.dirname;
export const DEFAULT_POLICY_PATH = path.join(MODULE_DIRECTORY, "policy.json");
export const DEFAULT_CONFIG_REL = ".github/max-file-lines.json";
const BINARY_SAMPLE_BYTES = 8192;
const GENERATED_HEADER_LINES = 5;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const EXTENSION_PATTERN = /^\.[A-Za-z0-9][A-Za-z0-9._-]*$/;
const OVERRIDE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const REPO_NAME_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REPO_RELATIVE_PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$)).+$/;

export function globToRegExp(glob) {
  const pattern = glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) => {
    if (token === "**/") {
      return "(?:.*/)?";
    }
    if (token === "**") {
      return ".*";
    }
    if (token === "*") {
      return "[^/]*";
    }
    if (token === "?") {
      return "[^/]";
    }
    return `\\${token}`;
  });
  return new RegExp(`^${pattern}$`);
}

function isPositiveInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function assertAllowedKeys(obj, allowed, location) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`${location} contains unsupported property "${key}"`);
    }
  }
}

function validateOverrideEntry(entry, location, { allowRepo = false, ceiling = null } = {}) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error(`${location} must be an object`);
  }
  const allowed = new Set(["id", "globs", "maxLines", "reason"]);
  if (allowRepo) {
    allowed.add("repo");
  }
  assertAllowedKeys(entry, allowed, location);
  if (typeof entry.id !== "string" || !OVERRIDE_ID_PATTERN.test(entry.id)) {
    throw new Error(`${location}.id must match ${OVERRIDE_ID_PATTERN}`);
  }
  if (
    allowRepo &&
    entry.repo !== undefined &&
    (typeof entry.repo !== "string" || !REPO_NAME_PATTERN.test(entry.repo))
  ) {
    throw new Error(`${location}.repo must be owner/repo`);
  }
  if (
    !Array.isArray(entry.globs) ||
    entry.globs.length === 0 ||
    !entry.globs.every(isNonEmptyString)
  ) {
    throw new Error(`${location}.globs must be a non-empty array of strings`);
  }
  if (!isPositiveInteger(entry.maxLines)) {
    throw new Error(`${location}.maxLines must be a positive integer`);
  }
  if (ceiling !== null && entry.maxLines > ceiling) {
    throw new Error(
      `${location}.maxLines (${entry.maxLines}) cannot exceed effective defaultMaxLines (${ceiling})`,
    );
  }
  if (!isNonEmptyString(entry.reason)) {
    throw new Error(`${location}.reason must be a non-empty string`);
  }
}

export function validatePolicy(policy, location = "policy") {
  if (policy === null || typeof policy !== "object" || Array.isArray(policy)) {
    throw new Error(`${location} must be an object`);
  }
  assertAllowedKeys(
    policy,
    new Set([
      "$schema",
      "schemaVersion",
      "defaultMaxLines",
      "excludeGlobs",
      "excludeExtensions",
      "generatedHeaderPatterns",
      "overrides",
    ]),
    location,
  );
  if (policy.schemaVersion !== 1) {
    throw new Error(`${location}.schemaVersion must be 1`);
  }
  if (!isPositiveInteger(policy.defaultMaxLines)) {
    throw new Error(`${location}.defaultMaxLines must be a positive integer`);
  }
  if (!Array.isArray(policy.excludeGlobs) || !policy.excludeGlobs.every(isNonEmptyString)) {
    throw new Error(`${location}.excludeGlobs must be an array of non-empty strings`);
  }
  if (
    !Array.isArray(policy.excludeExtensions) ||
    !policy.excludeExtensions.every((ext) => typeof ext === "string" && EXTENSION_PATTERN.test(ext))
  ) {
    throw new Error(`${location}.excludeExtensions must be an array of dot-prefixed extensions`);
  }
  if (
    !Array.isArray(policy.generatedHeaderPatterns) ||
    !policy.generatedHeaderPatterns.every(isNonEmptyString)
  ) {
    throw new Error(`${location}.generatedHeaderPatterns must be an array of regex strings`);
  }
  for (const pattern of policy.generatedHeaderPatterns) {
    new RegExp(pattern, "i");
  }
  if (!Array.isArray(policy.overrides)) {
    throw new Error(`${location}.overrides must be an array`);
  }
  policy.overrides.forEach((entry, index) => {
    validateOverrideEntry(entry, `${location}.overrides[${index}]`, { allowRepo: true });
  });
  return policy;
}

export function validateConfig(config, { location = "config", policy = null } = {}) {
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`${location} must be an object`);
  }
  assertAllowedKeys(
    config,
    new Set([
      "$schema",
      "schemaVersion",
      "defaultMaxLines",
      "overrides",
      "excludeGlobs",
      "ratchets",
    ]),
    location,
  );
  if (config.schemaVersion !== 1) {
    throw new Error(`${location}.schemaVersion must be 1`);
  }
  const effectiveDefault = config.defaultMaxLines ?? policy?.defaultMaxLines ?? null;
  if (config.defaultMaxLines !== undefined) {
    if (!isPositiveInteger(config.defaultMaxLines)) {
      throw new Error(`${location}.defaultMaxLines must be a positive integer`);
    }
    if (policy && config.defaultMaxLines > policy.defaultMaxLines) {
      throw new Error(
        `${location}.defaultMaxLines (${config.defaultMaxLines}) cannot exceed org defaultMaxLines (${policy.defaultMaxLines})`,
      );
    }
  }
  const overrides = config.overrides ?? [];
  if (!Array.isArray(overrides)) {
    throw new Error(`${location}.overrides must be an array`);
  }
  overrides.forEach((entry, index) => {
    validateOverrideEntry(entry, `${location}.overrides[${index}]`, {
      allowRepo: false,
      ceiling: effectiveDefault,
    });
  });
  const excludeGlobs = config.excludeGlobs ?? [];
  if (!Array.isArray(excludeGlobs)) {
    throw new Error(`${location}.excludeGlobs must be an array`);
  }
  excludeGlobs.forEach((entry, index) => {
    const itemLoc = `${location}.excludeGlobs[${index}]`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`${itemLoc} must be an object`);
    }
    assertAllowedKeys(entry, new Set(["glob", "reason"]), itemLoc);
    if (!isNonEmptyString(entry.glob) || !isNonEmptyString(entry.reason)) {
      throw new Error(`${itemLoc} must include non-empty glob and reason`);
    }
  });
  const ratchets = config.ratchets ?? {};
  if (ratchets === null || typeof ratchets !== "object" || Array.isArray(ratchets)) {
    throw new Error(`${location}.ratchets must be an object`);
  }
  for (const [file, entry] of Object.entries(ratchets)) {
    const itemLoc = `${location}.ratchets["${file}"]`;
    if (!REPO_RELATIVE_PATH_PATTERN.test(file)) {
      throw new Error(`${itemLoc} key must be a repository-relative path`);
    }
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`${itemLoc} must be an object`);
    }
    assertAllowedKeys(entry, new Set(["maxLines", "reason"]), itemLoc);
    if (!isPositiveInteger(entry.maxLines)) {
      throw new Error(`${itemLoc}.maxLines must be a positive integer`);
    }
    if (!isNonEmptyString(entry.reason)) {
      throw new Error(`${itemLoc}.reason must be a non-empty string`);
    }
  }
  return {
    schemaVersion: 1,
    defaultMaxLines: config.defaultMaxLines,
    overrides,
    excludeGlobs,
    ratchets,
  };
}

export function countLines(text) {
  if (text.length === 0) {
    return 0;
  }
  const normalized = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
  return normalized.length === 0 ? 0 : normalized.split("\n").length;
}

export function isBinaryBuffer(buffer) {
  const sampleLength = Math.min(buffer.byteLength, BINARY_SAMPLE_BYTES);
  for (let i = 0; i < sampleLength; i += 1) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

function hasGeneratedHeader(text, headerMatchers) {
  const lines = text.replace(/\r\n/g, "\n").split("\n", GENERATED_HEADER_LINES);
  return lines.some((line) => headerMatchers.some((re) => re.test(line)));
}

async function listTrackedFiles(root, { useGit = true } = {}) {
  if (useGit) {
    try {
      const stdout = execFileSync("git", ["-C", root, "ls-files", "-z"], {
        encoding: "utf8",
        maxBuffer: GIT_MAX_BUFFER,
        stdio: ["ignore", "pipe", "ignore"],
      });
      return stdout
        .split("\0")
        .filter((entry) => entry.length > 0)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return walkFiles(root);
    }
  }
  return walkFiles(root);
}

async function walkFiles(root) {
  const results = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  }
  await walk(root);
  return results.sort((a, b) => a.localeCompare(b));
}

function resolveEffectiveCap(rel, defaultCap, compiledOverrides) {
  let limit = defaultCap;
  let source = "default";
  for (const override of compiledOverrides) {
    if (override.matchers.some((re) => re.test(rel)) && override.maxLines < limit) {
      limit = override.maxLines;
      source = `override:${override.id}`;
    }
  }
  return { limit, source };
}

export function checkRatchetMonotonicity({ currentRatchets, baseRatchets, renames = new Map() }) {
  const findings = [];
  const claimedSources = new Set();
  const currentKeys = Object.keys(currentRatchets).sort((a, b) => a.localeCompare(b));
  for (const file of currentKeys) {
    const current = currentRatchets[file];
    const previous = baseRatchets[file];
    if (!previous) {
      const renamedFrom = renames.get(file);
      const sourceRatchet =
        renamedFrom &&
        !Object.hasOwn(currentRatchets, renamedFrom) &&
        !claimedSources.has(renamedFrom)
          ? baseRatchets[renamedFrom]
          : null;
      if (sourceRatchet) {
        claimedSources.add(renamedFrom);
        if (current.maxLines > sourceRatchet.maxLines) {
          findings.push({
            rule: "max-file-lines-ratchet-grew",
            file,
            actual: current.maxLines,
            limit: sourceRatchet.maxLines,
            message: `${file} (renamed from ${renamedFrom}) ratchet grew from ${sourceRatchet.maxLines} to ${current.maxLines}. Ratchet baselines may only decrease.`,
          });
        }
        continue;
      }
      findings.push({
        rule: "max-file-lines-ratchet-added",
        file,
        actual: current.maxLines,
        limit: 0,
        message: `${file} was added to ratchets (maxLines ${current.maxLines}). New oversize files cannot join the shrinking ratchet baseline; split the file to stay within the cap.`,
      });
      continue;
    }
    if (current.maxLines > previous.maxLines) {
      findings.push({
        rule: "max-file-lines-ratchet-grew",
        file,
        actual: current.maxLines,
        limit: previous.maxLines,
        message: `${file} ratchet grew from ${previous.maxLines} to ${current.maxLines}. Ratchet baselines may only decrease.`,
      });
    }
  }
  return findings;
}

function assertGitRefExists(root, ref) {
  try {
    execFileSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw new Error(`--base-ref "${ref}" does not resolve to a commit in ${root}`);
  }
}

function readGitFile(root, ref, rel) {
  try {
    return execFileSync("git", ["-C", root, "show", `${ref}:${rel}`], {
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function checkBootstrapRatchets({ root, baseRef, currentRatchets }) {
  const findings = [];
  const currentKeys = Object.keys(currentRatchets).sort((a, b) => a.localeCompare(b));
  for (const file of currentKeys) {
    const current = currentRatchets[file];
    const baseRaw = readGitFile(root, baseRef, file);
    if (baseRaw === null) {
      findings.push({
        rule: "max-file-lines-ratchet-added",
        file,
        actual: current.maxLines,
        limit: 0,
        message: `${file} does not exist at ${baseRef}. Initial ratchet bootstrap may only baseline pre-existing oversize files.`,
      });
      continue;
    }
    const baseLines = countLines(baseRaw.toString("utf8"));
    if (current.maxLines > baseLines) {
      findings.push({
        rule: "max-file-lines-ratchet-grew",
        file,
        actual: current.maxLines,
        limit: baseLines,
        message: `${file} bootstrap ratchet (${current.maxLines}) exceeds its ${baseRef} line count (${baseLines}).`,
      });
    }
  }
  return findings;
}

export async function scanRepository({
  root,
  policy,
  config = { schemaVersion: 1, overrides: [], excludeGlobs: [], ratchets: {} },
  repo = null,
  baseConfig = null,
  baseRef = null,
  configRel = DEFAULT_CONFIG_REL,
  strictRatchet = false,
  useGit = true,
}) {
  const files = await listTrackedFiles(root, { useGit });
  const fileSet = new Set(files);
  const defaultCap = config.defaultMaxLines ?? policy.defaultMaxLines;
  const excludeMatchers = [
    ...policy.excludeGlobs.map(globToRegExp),
    ...config.excludeGlobs.map((entry) => globToRegExp(entry.glob)),
  ];
  const excludeExtensions = new Set(policy.excludeExtensions.map((ext) => ext.toLowerCase()));
  const headerMatchers = policy.generatedHeaderPatterns.map((pattern) => new RegExp(pattern, "i"));
  const compiledOverrides = [
    ...policy.overrides.filter((entry) => !entry.repo || entry.repo === repo),
    ...config.overrides,
  ].map((entry) => ({
    ...entry,
    matchers: entry.globs.map(globToRegExp),
  }));

  const findings = [];
  const tightenableRatchets = [];
  let filesChecked = 0;
  let filesExcluded = 0;

  for (const rel of files) {
    const ext = path.extname(rel).toLowerCase();
    if (excludeExtensions.has(ext) || excludeMatchers.some((re) => re.test(rel))) {
      filesExcluded += 1;
      if (config.ratchets[rel]) {
        findings.push({
          rule: "max-file-lines-obsolete-ratchet",
          file: rel,
          actual: 0,
          limit: config.ratchets[rel].maxLines,
          source: "excluded",
          message: `${rel} is excluded by policy or config. Remove its obsolete ratchet entry from ${configRel}.`,
        });
      }
      continue;
    }
    const full = path.join(root, rel);
    const stat = await lstat(full);
    if (!stat.isFile()) {
      continue;
    }
    const raw = await readFile(full);
    if (isBinaryBuffer(raw)) {
      filesExcluded += 1;
      continue;
    }
    const text = raw.toString("utf8");
    if (hasGeneratedHeader(text, headerMatchers)) {
      filesExcluded += 1;
      if (config.ratchets[rel]) {
        findings.push({
          rule: "max-file-lines-obsolete-ratchet",
          file: rel,
          actual: 0,
          limit: config.ratchets[rel].maxLines,
          source: "excluded",
          message: `${rel} carries a generated-file header and is excluded. Remove its obsolete ratchet entry from ${configRel}.`,
        });
      }
      continue;
    }
    filesChecked += 1;
    const lines = countLines(text);
    const { limit: effectiveCap, source } = resolveEffectiveCap(rel, defaultCap, compiledOverrides);
    const ratchet = config.ratchets[rel];

    if (ratchet) {
      if (lines <= effectiveCap) {
        findings.push({
          rule: "max-file-lines-obsolete-ratchet",
          file: rel,
          actual: lines,
          limit: effectiveCap,
          source,
          message: `${rel} is ${lines} lines (within ${effectiveCap} cap from ${source}). Remove its obsolete ratchet entry from ${configRel}.`,
        });
      } else if (lines > ratchet.maxLines) {
        findings.push({
          rule: "max-file-lines-ratchet-exceeded",
          file: rel,
          actual: lines,
          limit: ratchet.maxLines,
          source: "ratchet",
          message: `${rel} is ${lines} lines, exceeding its ratchet ceiling of ${ratchet.maxLines} (cap ${effectiveCap}). Shrink the file; ratchets may only decrease.`,
        });
      } else if (lines < ratchet.maxLines) {
        tightenableRatchets.push({ file: rel, actual: lines, ratchetMaxLines: ratchet.maxLines });
        if (strictRatchet) {
          findings.push({
            rule: "max-file-lines-ratchet-tightenable",
            file: rel,
            actual: lines,
            limit: lines,
            source: "ratchet",
            message: `${rel} shrank to ${lines} lines below its ratchet ceiling (${ratchet.maxLines}). Lower its ratchet in ${configRel} to ${lines}.`,
          });
        }
      }
      continue;
    }

    if (lines > effectiveCap) {
      findings.push({
        rule: "max-file-lines-exceeded",
        file: rel,
        actual: lines,
        limit: effectiveCap,
        source,
        message: `${rel} is ${lines} lines (max ${effectiveCap} from ${source}). Split this file into focused modules.`,
      });
    }
  }

  for (const rel of Object.keys(config.ratchets).sort((a, b) => a.localeCompare(b))) {
    if (!fileSet.has(rel)) {
      findings.push({
        rule: "max-file-lines-stale-ratchet",
        file: rel,
        actual: 0,
        limit: config.ratchets[rel].maxLines,
        source: "ratchet",
        message: `${rel} is listed in ${configRel} ratchets but no longer exists in the repository. Remove the stale entry.`,
      });
    }
  }

  if (baseConfig !== null) {
    findings.push(
      ...checkRatchetMonotonicity({
        currentRatchets: config.ratchets,
        baseRatchets: baseConfig.ratchets,
      }),
    );
  } else if (baseRef !== null) {
    assertGitRefExists(root, baseRef);
    const baseConfigRaw = readGitFile(root, baseRef, configRel);
    if (baseConfigRaw !== null) {
      const parsedBase = validateConfig(JSON.parse(baseConfigRaw.toString("utf8")), {
        location: `${baseRef}:${configRel}`,
        policy,
      });
      const renames = detectGitRenames(root, baseRef);
      findings.push(
        ...checkRatchetMonotonicity({
          currentRatchets: config.ratchets,
          baseRatchets: parsedBase.ratchets,
          renames,
        }),
      );
    } else if (Object.keys(config.ratchets).length > 0) {
      findings.push(
        ...checkBootstrapRatchets({
          root,
          baseRef,
          currentRatchets: config.ratchets,
        }),
      );
    }
  }

  return { filesChecked, filesExcluded, findings, tightenableRatchets };
}

export function parseArguments(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      root: { default: ".", type: "string" },
      policy: { default: DEFAULT_POLICY_PATH, type: "string" },
      config: { type: "string" },
      repo: { type: "string" },
      "base-config": { type: "string" },
      "base-ref": { type: "string" },
      "strict-ratchet": { default: false, type: "boolean" },
      shrink: { default: false, type: "boolean" },
      transfer: { type: "string" },
      mode: { default: "enforcing", type: "string" },
      json: { default: false, type: "boolean" },
    },
    strict: true,
  });
  if (!["enforcing", "advisory"].includes(values.mode)) {
    throw new Error(`--mode must be enforcing or advisory, got ${values.mode}`);
  }
  if (values["base-config"] && values["base-ref"]) {
    throw new Error("Pass at most one of --base-config or --base-ref");
  }
  if (values.shrink && values.transfer !== undefined) {
    throw new Error("Pass at most one of --shrink or --transfer");
  }
  if (
    (values.shrink || values.transfer !== undefined) &&
    (values["base-config"] || values["base-ref"])
  ) {
    throw new Error("--shrink and --transfer cannot be combined with --base-config or --base-ref");
  }
  const transfer = values.transfer !== undefined ? parseTransferSpec(values.transfer) : null;
  return {
    root: path.resolve(values.root),
    policyPath: path.resolve(values.policy),
    configPath: values.config ? path.resolve(values.config) : null,
    repo: values.repo ?? null,
    baseConfigPath: values["base-config"] ? path.resolve(values["base-config"]) : null,
    baseRef: values["base-ref"] ?? null,
    strictRatchet: values["strict-ratchet"],
    shrink: values.shrink,
    transfer,
    mode: values.mode,
    json: values.json,
  };
}

async function readRawOptionalConfig(root, explicitPath) {
  const target = explicitPath ?? path.join(root, DEFAULT_CONFIG_REL);
  let text;
  try {
    text = await readFile(target, "utf8");
  } catch (error) {
    if (error.code === "ENOENT" && explicitPath === null) {
      return { target, exists: false, raw: { schemaVersion: 1, ratchets: {} } };
    }
    throw error;
  }
  return { target, exists: true, raw: JSON.parse(text) };
}

async function writeConfigAtomically(target, config) {
  const tempPath = `${target}.${process.pid}.tmp`;
  await writeFile(tempPath, formatConfigJson(config), "utf8");
  await rename(tempPath, target);
}

async function runShrink({ args, policy, rawConfig, target, configRel }) {
  const validated = validateConfig(rawConfig, { location: target, policy });
  const result = await scanRepository({
    root: args.root,
    policy,
    config: validated,
    repo: args.repo,
    configRel,
  });
  const shrunk = shrinkRatchets({ rawConfig, scanResult: result });
  if (shrunk.changed) {
    validateConfig(shrunk.nextConfig, { location: target, policy });
    await writeConfigAtomically(target, shrunk.nextConfig);
  }
  if (args.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          action: "shrink",
          changed: shrunk.changed,
          tightened: shrunk.tightened,
          removed: shrunk.removed,
        },
        null,
        2,
      )}\n`,
    );
  } else if (!shrunk.changed) {
    process.stdout.write(`max-file-lines (shrink): ${configRel} already tight.\n`);
  } else {
    process.stdout.write(
      `max-file-lines (shrink): updated ${configRel} (${shrunk.tightened.length} tightened, ${shrunk.removed.length} removed).\n`,
    );
  }
}

async function runTransfer({ args, policy, rawConfig, target, configRel }) {
  const validated = validateConfig(rawConfig, { location: target, policy });
  const { from, to } = args.transfer;
  let targetLines = null;
  try {
    const destRaw = await readFile(path.join(args.root, to));
    if (!isBinaryBuffer(destRaw)) {
      targetLines = countLines(destRaw.toString("utf8"));
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
  const defaultCap = validated.defaultMaxLines ?? policy.defaultMaxLines;
  const compiledOverrides = [
    ...policy.overrides.filter((entry) => !entry.repo || entry.repo === args.repo),
    ...validated.overrides,
  ].map((entry) => ({
    ...entry,
    matchers: entry.globs.map(globToRegExp),
  }));
  const { limit: effectiveCap } = resolveEffectiveCap(to, defaultCap, compiledOverrides);
  const transferred = transferRatchet({
    rawConfig,
    from,
    to,
    targetLines,
    effectiveCap,
  });
  validateConfig(transferred.nextConfig, { location: target, policy });
  await writeConfigAtomically(target, transferred.nextConfig);
  if (args.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          action: "transfer",
          from: transferred.from,
          to: transferred.to,
          previousMaxLines: transferred.previousMaxLines,
          newMaxLines: transferred.newMaxLines,
          pruned: transferred.pruned,
        },
        null,
        2,
      )}\n`,
    );
  } else if (transferred.pruned) {
    process.stdout.write(
      `max-file-lines (transfer): ${from} -> ${to} fits within cap (${effectiveCap}); removed ratchet from ${configRel}.\n`,
    );
  } else {
    process.stdout.write(
      `max-file-lines (transfer): moved ratchet ${from} -> ${to} (maxLines ${transferred.newMaxLines}) in ${configRel}.\n`,
    );
  }
}

async function main() {
  try {
    const args = parseArguments(process.argv.slice(2));
    const policy = validatePolicy(
      JSON.parse(await readFile(args.policyPath, "utf8")),
      args.policyPath,
    );
    const { target, raw: rawConfig } = await readRawOptionalConfig(args.root, args.configPath);
    const configRel = args.configPath
      ? path.relative(args.root, args.configPath).split(path.sep).join("/")
      : DEFAULT_CONFIG_REL;

    if (args.shrink) {
      await runShrink({ args, policy, rawConfig, target, configRel });
      return;
    }
    if (args.transfer) {
      await runTransfer({ args, policy, rawConfig, target, configRel });
      return;
    }

    const config = validateConfig(rawConfig, { location: target, policy });
    const baseConfig = args.baseConfigPath
      ? validateConfig(JSON.parse(await readFile(args.baseConfigPath, "utf8")), {
          location: args.baseConfigPath,
          policy,
        })
      : null;
    const result = await scanRepository({
      root: args.root,
      policy,
      config,
      repo: args.repo,
      baseConfig,
      baseRef: args.baseRef,
      configRel,
      strictRatchet: args.strictRatchet,
    });
    if (args.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            ok: result.findings.length === 0 || args.mode === "advisory",
            mode: args.mode,
            ...result,
          },
          null,
          2,
        )}\n`,
      );
    } else if (result.findings.length === 0) {
      process.stdout.write(
        `max-file-lines (${args.mode}): ${result.filesChecked} file(s) checked (${result.filesExcluded} excluded), 0 findings.\n`,
      );
      for (const item of result.tightenableRatchets) {
        process.stdout.write(
          `max-file-lines (hint): ${item.file} shrank to ${item.actual} lines (ratchet ${item.ratchetMaxLines}); lower its ratchet in ${configRel}.\n`,
        );
      }
    } else {
      for (const item of result.findings) {
        process.stderr.write(`${item.file}: ${item.rule}: ${item.message}\n`);
      }
    }
    if (result.findings.length > 0 && args.mode === "enforcing") {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`max-file-lines: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
