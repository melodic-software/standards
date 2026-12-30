#!/usr/bin/env node

import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { BINARY, decodeText, UNLIMITED } from "./file-content.mjs";
import {
  listChanges,
  listTrackedFiles,
  listWorktreeChanges,
  readBlobs,
  readFileAt,
  readRepositoryName,
  resolveBase,
  resolveCommit,
} from "./git-changes.mjs";
import { GENERATED_HEADER, GUIDANCE, judgeAddedExclusion, judgeFile } from "./judge-file.mjs";
import { judgeSizes, TOO_LARGE } from "./judge-size.mjs";

const MODULE_DIRECTORY = import.meta.dirname;
export const DEFAULT_POLICY_PATH = path.join(MODULE_DIRECTORY, "policy.json");
export const DEFAULT_CONFIG_REL = ".github/max-file-lines.json";
const GENERATED_HEADER_LINES = 5;
const EXTENSION_PATTERN = /^\.[A-Za-z0-9][A-Za-z0-9._-]*$/;
const OVERRIDE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const REPO_NAME_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REPO_RELATIVE_PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$)).+$/;
const GIT_INDEX = "";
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

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function toRepositoryPath(root, file) {
  return path.relative(root, file).split(path.sep).join("/");
}

function assertObject(value, location) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${location} must be an object`);
  }
}

function assertPositiveInteger(value, location) {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${location} must be a positive integer`);
  }
}

function assertAllowedKeys(obj, allowed, location) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`${location} contains unsupported property "${key}"`);
    }
  }
}

function assertGlobs(globs, location) {
  if (!Array.isArray(globs) || globs.length === 0 || !globs.every(isNonEmptyString)) {
    throw new Error(`${location}.globs must be a non-empty array of strings`);
  }
}

function assertRepositoryName(repo, location) {
  if (typeof repo !== "string" || !REPO_NAME_PATTERN.test(repo)) {
    throw new Error(`${location}.repo must be owner/repo`);
  }
}

function assertReason(reason, location) {
  if (!isNonEmptyString(reason)) {
    throw new Error(`${location}.reason must be a non-empty string`);
  }
}

function validateRepositoryExclusion(entry, location) {
  assertObject(entry, location);
  assertAllowedKeys(entry, new Set(["repo", "globs", "reason"]), location);
  assertRepositoryName(entry.repo, location);
  assertGlobs(entry.globs, location);
  assertReason(entry.reason, location);
}

function validateOverrideEntry(entry, location, { allowRepo = false, ceiling = null } = {}) {
  assertObject(entry, location);
  const allowed = new Set(["id", "globs", "maxLines", "reason"]);
  if (allowRepo) {
    allowed.add("repo");
  }
  assertAllowedKeys(entry, allowed, location);
  if (typeof entry.id !== "string" || !OVERRIDE_ID_PATTERN.test(entry.id)) {
    throw new Error(`${location}.id must match ${OVERRIDE_ID_PATTERN}`);
  }
  if (allowRepo && entry.repo !== undefined) {
    assertRepositoryName(entry.repo, location);
  }
  assertGlobs(entry.globs, location);
  assertPositiveInteger(entry.maxLines, `${location}.maxLines`);
  if (ceiling !== null && entry.maxLines > ceiling) {
    throw new Error(
      `${location}.maxLines (${entry.maxLines}) cannot exceed effective defaultMaxLines (${ceiling})`,
    );
  }
  assertReason(entry.reason, location);
}

export function validatePolicy(policy, location = "policy") {
  assertObject(policy, location);
  assertAllowedKeys(
    policy,
    new Set([
      "$schema",
      "schemaVersion",
      "defaultMaxLines",
      "maxBytes",
      "maxBytesExclusions",
      "excludeGlobs",
      "excludeExtensions",
      "generatedHeaderPatterns",
      "overrides",
      "repositoryExclusions",
    ]),
    location,
  );
  if (policy.schemaVersion !== 1) {
    throw new Error(`${location}.schemaVersion must be 1`);
  }
  assertPositiveInteger(policy.defaultMaxLines, `${location}.defaultMaxLines`);
  assertPositiveInteger(policy.maxBytes, `${location}.maxBytes`);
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
  for (const list of ["repositoryExclusions", "maxBytesExclusions"]) {
    if (!Array.isArray(policy[list])) {
      throw new Error(`${location}.${list} must be an array`);
    }
    policy[list].forEach((entry, index) => {
      validateRepositoryExclusion(entry, `${location}.${list}[${index}]`);
    });
  }
  return policy;
}

export function validateConfig(config, { location = "config", policy = null } = {}) {
  assertObject(config, location);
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
    assertPositiveInteger(config.defaultMaxLines, `${location}.defaultMaxLines`);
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
      ceiling: effectiveDefault,
    });
  });
  const excludeGlobs = config.excludeGlobs ?? [];
  if (!Array.isArray(excludeGlobs)) {
    throw new Error(`${location}.excludeGlobs must be an array`);
  }
  excludeGlobs.forEach((entry, index) => {
    const itemLoc = `${location}.excludeGlobs[${index}]`;
    assertObject(entry, itemLoc);
    assertAllowedKeys(entry, new Set(["glob", "reason"]), itemLoc);
    if (!isNonEmptyString(entry.glob) || !isNonEmptyString(entry.reason)) {
      throw new Error(`${itemLoc} must include non-empty glob and reason`);
    }
  });
  const ratchets = config.ratchets ?? {};
  assertObject(ratchets, `${location}.ratchets`);
  for (const [file, entry] of Object.entries(ratchets)) {
    const itemLoc = `${location}.ratchets["${file}"]`;
    if (!REPO_RELATIVE_PATH_PATTERN.test(file)) {
      throw new Error(`${itemLoc} key must be a repository-relative path`);
    }
    assertObject(entry, itemLoc);
    assertAllowedKeys(entry, new Set(["maxLines", "reason"]), itemLoc);
    assertPositiveInteger(entry.maxLines, `${itemLoc}.maxLines`);
    assertReason(entry.reason, itemLoc);
  }
  return {
    schemaVersion: 1,
    defaultMaxLines: config.defaultMaxLines,
    overrides,
    excludeGlobs,
    ratchets,
  };
}

function hasGeneratedHeader(text, headerMatchers) {
  const lines = text.split(/\r?\n/, GENERATED_HEADER_LINES);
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
        results.push(toRepositoryPath(root, full));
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

function isForRepository(entry, repo) {
  return entry.repo.toLowerCase() === repo?.toLowerCase();
}

export function compileRules({ policy, config, repo = null, configRel = DEFAULT_CONFIG_REL }) {
  const defaultCap = config.defaultMaxLines ?? policy.defaultMaxLines;
  const excludeExtensions = new Set(policy.excludeExtensions.map((ext) => ext.toLowerCase()));
  const headerMatchers = policy.generatedHeaderPatterns.map((pattern) => new RegExp(pattern, "i"));
  const orgExcludes = [
    ...policy.excludeGlobs,
    ...policy.repositoryExclusions
      .filter((entry) => isForRepository(entry, repo))
      .flatMap(({ globs }) => globs),
  ];
  const excludes = [
    ...orgExcludes.map((glob) => ({ glob, owner: "the org policy" })),
    ...config.excludeGlobs.map(({ glob }) => ({ glob, owner: configRel })),
  ].map(({ glob, owner }) => ({
    matcher: globToRegExp(glob),
    source: `the exclusion "${glob}" in ${owner}`,
  }));
  const overrides = [
    ...policy.overrides.filter((entry) => !entry.repo || isForRepository(entry, repo)),
    ...config.overrides,
  ].map((entry) => ({ ...entry, matchers: entry.globs.map(globToRegExp) }));

  function capFor(file) {
    const extension = path.extname(file).toLowerCase();
    if (excludeExtensions.has(extension)) {
      return {
        limit: UNLIMITED,
        source: `the excluded extension "${extension}" in the org policy`,
      };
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

function judgeChangedSizes({ root, policy, repo }, changes) {
  const excludes = policy.maxBytesExclusions
    .filter((entry) => isForRepository(entry, repo))
    .flatMap(({ globs }) => globs.map(globToRegExp));
  const isExcluded = (file) => excludes.some((matcher) => matcher.test(file));
  return judgeSizes({ root, changes, maxBytes: policy.maxBytes, isExcluded });
}

function readWorktreeContent(root, file) {
  const full = path.join(root, file);
  return lstatSync(full, { throwIfNoEntry: false })?.isFile()
    ? decodeText(readFileSync(full))
    : null;
}

function readBlobContent(root, blob) {
  return blob === null ? null : decodeText(readBlobs(root, [blob]).get(blob));
}

function judgeCandidates({ candidates, rules, baseRules, configRel }) {
  const result = { filesChecked: 0, filesExcluded: 0, findings: [] };
  for (const { file, baseFile = file, isUntracked, readContent, readBaseContent } of candidates) {
    const content = isExempt({ file, baseFile }, rules, baseRules) ? null : readContent();
    if (content === null) {
      result.filesExcluded += 1;
      continue;
    }
    const isCounted = content !== BINARY && rules.capOf(file, content).limit !== UNLIMITED;
    result[isCounted ? "filesChecked" : "filesExcluded"] += 1;
    const change = { file, baseFile, isUntracked, content, readBaseContent };
    const finding = judgeFile({ ...change, rules, baseRules, configRel });
    if (finding !== null) {
      result.findings.push(finding);
    }
  }
  return result;
}

function isExempt({ file, baseFile }, rules, baseRules) {
  return rules.capFor(file).limit === UNLIMITED && baseRules.capFor(baseFile).limit === UNLIMITED;
}

function loadBase(context, ref) {
  const { root, configRel } = context;
  const raw = readFileAt(root, ref, configRel);
  let config = EMPTY_CONFIG;
  const notes = [];
  if (raw !== null) {
    try {
      config = validateConfig(JSON.parse(raw));
    } catch (error) {
      notes.push(
        `${configRel} at the base is not valid (${error.message}), so every exclusion in this change counts as added. If this change only repairs the file, ask the repository owner to merge it.`,
      );
    }
  }
  return { config, notes, baseRules: compileRules({ ...context, config }) };
}

function rejectAddedExclusions(context, bases) {
  const { config, configText, configRel } = context;
  const known = new Set(bases.flatMap((base) => base.config.excludeGlobs.map(({ glob }) => glob)));
  const isKnown = ({ glob }) => known.has(glob);
  const accepted = { ...config, excludeGlobs: config.excludeGlobs.filter(isKnown) };
  return {
    rules: compileRules({ ...context, config: accepted }),
    exclusionFindings: config.excludeGlobs
      .filter((entry) => !isKnown(entry))
      .map(({ glob }) => judgeAddedExclusion({ glob, configText, configRel })),
  };
}

function unchangedButLoosened({ root, config, rules }, base, changes) {
  if (JSON.stringify(config) === JSON.stringify(base.config)) {
    return [];
  }
  const changed = new Set(changes.map(({ file }) => file));
  return listTrackedFiles(root)
    .filter(({ file }) => !changed.has(file))
    .filter(({ file }) => rules.capFor(file).limit > base.baseRules.capFor(file).limit);
}

function scanAgainstBase(context, baseRef) {
  const { root, configRel } = context;
  const { ref, label, notes } = resolveBase(root, baseRef);
  const base = loadBase(context, ref);
  const { baseRules } = base;
  const { rules, exclusionFindings } = rejectAddedExclusions(context, [base]);
  const changes = listWorktreeChanges(root, ref);
  const candidates = changes.map(({ file, baseFile, baseBlob, isUntracked }) => ({
    file,
    baseFile,
    isUntracked,
    readContent: () => readWorktreeContent(root, file),
    readBaseContent: () => readBlobContent(root, baseBlob),
  }));
  for (const { file } of unchangedButLoosened({ ...context, rules }, base, changes)) {
    const readContent = () => readWorktreeContent(root, file);
    candidates.push({ file, readContent, readBaseContent: readContent });
  }
  const judged = judgeCandidates({ candidates, rules, baseRules, configRel });
  return {
    base: label,
    notes: [...notes, ...base.notes],
    ...judged,
    findings: [
      ...exclusionFindings,
      ...judged.findings,
      ...judgeChangedSizes(context, listChanges(root, ref, { head: "HEAD" })),
    ],
  };
}

function judgeStagedAgainst(context, base, isWanted) {
  const { root, configRel, rules } = context;
  const { diffRef, baseRules } = base;
  const allChanges = listChanges(root, diffRef, { staged: true });
  const changes = allChanges.filter(({ file }) => isWanted(file));
  const counted = changes.filter((change) => !isExempt(change, rules, baseRules));
  const loosenedFiles = unchangedButLoosened(context, base, allChanges);
  const contents = readBlobs(
    root,
    [...counted, ...loosenedFiles].map(({ blob }) => blob),
  );
  const candidates = changes.map(({ file, baseFile, blob, baseBlob }) => ({
    file,
    baseFile,
    readContent: () => decodeText(contents.get(blob)),
    readBaseContent: () => readBlobContent(root, baseBlob),
  }));
  for (const { file, blob } of loosenedFiles) {
    const readContent = () => decodeText(contents.get(blob));
    candidates.push({ file, readContent, readBaseContent: readContent });
  }
  const judged = judgeCandidates({ candidates, rules, baseRules, configRel });
  judged.findings.push(...judgeChangedSizes(context, changes));
  return judged;
}

function scanStaged(context, stagedFiles) {
  const { root } = context;
  const wanted = new Set(
    stagedFiles.map((file) => toRepositoryPath(root, path.resolve(root, file))),
  );
  const parents = [{ ref: "HEAD", diffRef: null }];
  if (resolveCommit(root, "MERGE_HEAD") !== null) {
    parents.push({ ref: "MERGE_HEAD", diffRef: "MERGE_HEAD" });
  }
  const bases = parents.map((parent) => ({ ...parent, ...loadBase(context, parent.ref) }));
  const { rules, exclusionFindings } = rejectAddedExclusions(context, bases);
  const [own, ...merged] = bases.map((base) =>
    judgeStagedAgainst({ ...context, rules }, base, (file) => wanted.has(file)),
  );
  const failsEveryParent = ({ file }) =>
    merged.every(({ findings }) => findings.some((finding) => finding.file === file));
  return {
    base: parents.map(({ ref }) => ref).join(" and "),
    notes: bases.flatMap(({ notes }) => notes),
    ...own,
    findings: [...exclusionFindings, ...own.findings.filter(failsEveryParent)],
  };
}

async function reportWithoutBase(context, useGit) {
  const { root, configRel } = context;
  const rules = compileRules(context);
  const tracked = useGit ? listTrackedFiles(root) : null;
  const files = tracked?.map(({ file }) => file) ?? (await walkFiles(root));
  const candidates = files.map((file) => ({
    file,
    readContent: () => readWorktreeContent(root, file),
    readBaseContent: () => undefined,
  }));
  const judged = judgeCandidates({ candidates, rules, baseRules: rules, configRel });
  judged.findings.push(...judgeChangedSizes(context, tracked ?? []));
  return { base: null, notes: [], ...judged };
}

export async function scanRepository({
  root,
  policy,
  config = EMPTY_CONFIG,
  configText = "",
  repo = null,
  baseRef = null,
  stagedFiles = null,
  configRel = DEFAULT_CONFIG_REL,
  useGit = true,
}) {
  const context = { root, policy, config, configText, repo, configRel };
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

function parseValidated(text, { location, schema, validate }) {
  try {
    return validate(JSON.parse(text));
  } catch (error) {
    throw new Error(
      `${location}: ${error.message}. Fix: correct that entry to match components/max-file-lines/${schema} in melodic-software/standards. Not a fix: raising a limit or adding an exclusion.`,
    );
  }
}

async function readConfigText({ root, configPath, stagedFiles }, configRel) {
  if (stagedFiles !== null) {
    return readFileAt(root, GIT_INDEX, configRel);
  }
  try {
    return await readFile(configPath ?? path.join(root, DEFAULT_CONFIG_REL), "utf8");
  } catch (error) {
    if (error.code === "ENOENT" && configPath === null) {
      return null;
    }
    throw error;
  }
}

const needsSplitGuidance = (findings) => findings.some(({ rule }) => rule !== TOO_LARGE);

function writeTextReport({ mode, base, notes, filesChecked, filesExcluded, findings }) {
  for (const note of notes) {
    process.stderr.write(`max-file-lines: ${note}\n`);
  }
  for (const { file, line, rule, message } of findings) {
    process.stderr.write(`${file}:${line}: ${rule}: ${message}\n`);
  }
  if (needsSplitGuidance(findings)) {
    process.stderr.write(`${GUIDANCE.join("\n")}\n`);
  }
  process.stdout.write(
    `max-file-lines (${mode}; base: ${base ?? "none, so this run only reports"}): ${filesChecked} file(s) checked (${filesExcluded} excluded), ${findings.length} finding(s).\n`,
  );
}

async function main() {
  try {
    const args = parseArguments(process.argv.slice(2));
    const policy = parseValidated(await readFile(args.policyPath, "utf8"), {
      location: args.policyPath,
      schema: "policy.schema.json",
      validate: (value) => validatePolicy(value),
    });
    const configRel = args.configPath
      ? toRepositoryPath(args.root, args.configPath)
      : DEFAULT_CONFIG_REL;
    const configText = await readConfigText(args, configRel);
    const config =
      configText === null
        ? EMPTY_CONFIG
        : parseValidated(configText, {
            location: configRel,
            schema: "repository-config.schema.json",
            validate: (value) => validateConfig(value, { policy }),
          });
    const result = await scanRepository({
      root: args.root,
      policy,
      config,
      configText: configText ?? "",
      repo: args.repo ?? readRepositoryName(args.root),
      baseRef: args.baseRef,
      stagedFiles: args.stagedFiles,
      configRel,
    });
    const mode = result.base === null ? "advisory" : args.mode;
    const ok = result.findings.length === 0 || mode === "advisory";
    if (args.json) {
      const guidance = needsSplitGuidance(result.findings) ? GUIDANCE : [];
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

const entryPoint = process.argv[1];
if (entryPoint && realpathSync(entryPoint) === realpathSync(import.meta.filename)) {
  await main();
}
