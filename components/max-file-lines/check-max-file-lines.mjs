#!/usr/bin/env node

import { lstatSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  listChanges,
  listTrackedFiles,
  readBlobs,
  readFileAt,
  resolveBase,
  resolveCommit,
} from "./git-changes.mjs";
import { GENERATED_HEADER, GUIDANCE, judgeFile } from "./judge-file.mjs";

const MODULE_DIRECTORY = import.meta.dirname;
export const DEFAULT_POLICY_PATH = path.join(MODULE_DIRECTORY, "policy.json");
export const DEFAULT_CONFIG_REL = ".github/max-file-lines.json";
const BINARY_SAMPLE_BYTES = 8192;
const GENERATED_HEADER_LINES = 5;
const EXTENSION_PATTERN = /^\.[A-Za-z0-9][A-Za-z0-9._-]*$/;
const OVERRIDE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const REPO_NAME_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REPO_RELATIVE_PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$)).+$/;
const UNLIMITED = Number.POSITIVE_INFINITY;
const EMPTY_CONFIG = { schemaVersion: 1, overrides: [], excludeGlobs: [], ratchets: {} };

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

export function compileRules({ policy, config, repo = null, configRel = DEFAULT_CONFIG_REL }) {
  const defaultCap = config.defaultMaxLines ?? policy.defaultMaxLines;
  const excludeExtensions = new Set(policy.excludeExtensions.map((ext) => ext.toLowerCase()));
  const headerMatchers = policy.generatedHeaderPatterns.map((pattern) => new RegExp(pattern, "i"));
  const excludes = [
    ...policy.excludeGlobs.map((glob) => ({ glob, owner: "the org policy" })),
    ...config.excludeGlobs.map(({ glob }) => ({ glob, owner: configRel })),
  ].map(({ glob, owner }) => ({
    matcher: globToRegExp(glob),
    source: `excludeGlobs "${glob}" in ${owner}`,
  }));
  const overrides = [
    ...policy.overrides.filter((entry) => !entry.repo || entry.repo === repo),
    ...config.overrides,
  ].map((entry) => ({ ...entry, matchers: entry.globs.map(globToRegExp) }));

  function capFor(file) {
    const extension = path.extname(file).toLowerCase();
    if (excludeExtensions.has(extension)) {
      return { limit: UNLIMITED, source: `excludeExtensions "${extension}" in the org policy` };
    }
    const exclude = excludes.find(({ matcher }) => matcher.test(file));
    return exclude
      ? { limit: UNLIMITED, source: exclude.source }
      : resolveEffectiveCap(file, defaultCap, overrides);
  }

  return {
    capFor,
    capOf: (file, text) =>
      hasGeneratedHeader(text, headerMatchers) ? GENERATED_HEADER : capFor(file),
  };
}

function decodeText(raw) {
  return isBinaryBuffer(raw) ? null : raw.toString("utf8");
}

function readWorktreeText(root, file) {
  const full = path.join(root, file);
  return lstatSync(full, { throwIfNoEntry: false })?.isFile()
    ? decodeText(readFileSync(full))
    : null;
}

function readBlobText(root, blob) {
  return blob === null ? null : readBlobs(root, [blob]).get(blob).toString("utf8");
}

function judgeCandidates({ candidates, rules, baseRules, configRel }) {
  const result = { filesChecked: 0, filesExcluded: 0, findings: [] };
  for (const { file, readText, readBaseText } of candidates) {
    const text = isExempt(file, rules, baseRules) ? null : readText();
    if (text === null) {
      result.filesExcluded += 1;
      continue;
    }
    result[rules.capOf(file, text).limit === UNLIMITED ? "filesExcluded" : "filesChecked"] += 1;
    const finding = judgeFile({ file, text, rules, baseRules, readBaseText, configRel });
    if (finding !== null) {
      result.findings.push(finding);
    }
  }
  return result;
}

function isExempt(file, ...ruleSets) {
  return ruleSets.every((rules) => rules.capFor(file).limit === UNLIMITED);
}

function loadBaseConfig({ root, configRel }, ref) {
  const raw = readFileAt(root, ref, configRel);
  return raw === null
    ? EMPTY_CONFIG
    : validateConfig(JSON.parse(raw), { location: `${ref}:${configRel}` });
}

function listUnchangedButLoosened({ root, rules, baseRules, changes }) {
  const changed = new Set(changes.map(({ file }) => file));
  return listTrackedFiles(root).filter(
    (file) => !changed.has(file) && rules.capFor(file).limit > baseRules.capFor(file).limit,
  );
}

function scanAgainstBase(context, baseRef) {
  const { root, config, rules, configRel } = context;
  const base = resolveBase(root, baseRef);
  const baseConfig = loadBaseConfig(context, base.ref);
  const baseRules = compileRules({ ...context, config: baseConfig });
  const changes = listChanges(root, base.ref);
  const candidates = changes.map(({ file, baseBlob }) => ({
    file,
    readText: () => readWorktreeText(root, file),
    readBaseText: () => readBlobText(root, baseBlob),
  }));
  if (JSON.stringify(config) !== JSON.stringify(baseConfig)) {
    for (const file of listUnchangedButLoosened({ root, rules, baseRules, changes })) {
      const readText = () => readWorktreeText(root, file);
      candidates.push({ file, readText, readBaseText: readText });
    }
  }
  return { base: base.label, ...judgeCandidates({ candidates, rules, baseRules, configRel }) };
}

function judgeStagedAgainst(context, { ref, diffRef }, isWanted) {
  const { root, rules, configRel } = context;
  const baseRules = compileRules({ ...context, config: loadBaseConfig(context, ref) });
  const changes = listChanges(root, diffRef, { staged: true }).filter(({ file }) => isWanted(file));
  const contents = readBlobs(
    root,
    changes.filter(({ file }) => !isExempt(file, rules, baseRules)).map(({ blob }) => blob),
  );
  const candidates = changes.map(({ file, blob, baseBlob }) => ({
    file,
    readText: () => decodeText(contents.get(blob)),
    readBaseText: () => readBlobText(root, baseBlob),
  }));
  return judgeCandidates({ candidates, rules, baseRules, configRel });
}

function scanStaged(context, stagedFiles) {
  const { root } = context;
  const wanted = new Set(
    stagedFiles.map((file) =>
      path.relative(root, path.resolve(root, file)).split(path.sep).join("/"),
    ),
  );
  const parents = [{ ref: "HEAD", diffRef: null }];
  if (resolveCommit(root, "MERGE_HEAD") !== null) {
    parents.push({ ref: "MERGE_HEAD", diffRef: "MERGE_HEAD" });
  }
  const [own, ...merged] = parents.map((parent) =>
    judgeStagedAgainst(context, parent, (file) => wanted.has(file)),
  );
  const failsEveryParent = ({ file }) =>
    merged.every(({ findings }) => findings.some((finding) => finding.file === file));
  return {
    base: parents.map(({ ref }) => ref).join(" and "),
    ...own,
    findings: own.findings.filter(failsEveryParent),
  };
}

async function reportWithoutBase({ root, rules, configRel }, useGit) {
  const files = (useGit ? listTrackedFiles(root) : null) ?? (await walkFiles(root));
  const candidates = files.map((file) => ({
    file,
    readText: () => readWorktreeText(root, file),
    readBaseText: () => undefined,
  }));
  return { base: null, ...judgeCandidates({ candidates, rules, baseRules: rules, configRel }) };
}

export async function scanRepository({
  root,
  policy,
  config = EMPTY_CONFIG,
  repo = null,
  baseRef = null,
  stagedFiles = null,
  configRel = DEFAULT_CONFIG_REL,
  useGit = true,
}) {
  const rules = compileRules({ policy, config, repo, configRel });
  const context = { root, policy, config, repo, configRel, rules };
  if (stagedFiles !== null) {
    return scanStaged(context, stagedFiles);
  }
  return baseRef === null ? reportWithoutBase(context, useGit) : scanAgainstBase(context, baseRef);
}

export function parseArguments(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { default: ".", type: "string" },
      policy: { default: DEFAULT_POLICY_PATH, type: "string" },
      config: { type: "string" },
      repo: { type: "string" },
      "base-ref": { type: "string" },
      files: { default: false, type: "boolean" },
      mode: { default: "enforcing", type: "string" },
      json: { default: false, type: "boolean" },
    },
    strict: true,
  });
  if (!["enforcing", "advisory"].includes(values.mode)) {
    throw new Error(`--mode must be enforcing or advisory, got ${values.mode}`);
  }
  if (values.files && values["base-ref"]) {
    throw new Error("--files compares staged files with HEAD; pass it without --base-ref");
  }
  if (!values.files && positionals.length > 0) {
    throw new Error(`unexpected argument "${positionals[0]}"; pass staged paths after --files`);
  }
  return {
    root: path.resolve(values.root),
    policyPath: path.resolve(values.policy),
    configPath: values.config ? path.resolve(values.config) : null,
    repo: values.repo ?? null,
    baseRef: values["base-ref"] ?? null,
    stagedFiles: values.files ? positionals : null,
    mode: values.mode,
    json: values.json,
  };
}

async function readOptionalConfig(root, explicitPath, policy) {
  const target = explicitPath ?? path.join(root, DEFAULT_CONFIG_REL);
  let text;
  try {
    text = await readFile(target, "utf8");
  } catch (error) {
    if (error.code === "ENOENT" && explicitPath === null) {
      return EMPTY_CONFIG;
    }
    throw error;
  }
  return validateConfig(JSON.parse(text), { location: target, policy });
}

function writeTextReport({ mode, base, filesChecked, filesExcluded, findings }) {
  for (const { file, line, rule, message } of findings) {
    process.stderr.write(`${file}:${line}: ${rule}: ${message}\n`);
  }
  if (findings.length > 0) {
    process.stderr.write(`${GUIDANCE.join("\n")}\n`);
  }
  process.stdout.write(
    `max-file-lines (${mode}; base: ${base ?? "none, so this run only reports"}): ${filesChecked} file(s) checked (${filesExcluded} excluded), ${findings.length} finding(s).\n`,
  );
}

async function main() {
  try {
    const args = parseArguments(process.argv.slice(2));
    const policy = validatePolicy(
      JSON.parse(await readFile(args.policyPath, "utf8")),
      args.policyPath,
    );
    const configRel = args.configPath
      ? path.relative(args.root, args.configPath).split(path.sep).join("/")
      : DEFAULT_CONFIG_REL;
    const result = await scanRepository({
      root: args.root,
      policy,
      config: await readOptionalConfig(args.root, args.configPath, policy),
      repo: args.repo,
      baseRef: args.baseRef,
      stagedFiles: args.stagedFiles,
      configRel,
    });
    const mode = result.base === null ? "advisory" : args.mode;
    const ok = result.findings.length === 0 || mode === "advisory";
    if (args.json) {
      const guidance = result.findings.length > 0 ? GUIDANCE : [];
      process.stdout.write(`${JSON.stringify({ ok, mode, ...result, guidance }, null, 2)}\n`);
    } else {
      writeTextReport({ mode, ...result });
    }
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`max-file-lines: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
