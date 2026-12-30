#!/usr/bin/env node

import { existsSync, globSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { findExceptionProblems } from "../literal-ban-policy/lib/exceptions.mjs";
import {
  CONFIG_PROBE_ORDER,
  DEFAULT_CONFIG_PATH,
  LITERAL_SKIPPED_PATH_RE,
  SKIPPED_PATH_RE,
} from "../literal-ban-policy/lib/repository-paths.mjs";
import { decodeBidiCandidateBytes, isBinaryPath, isKnownTextPath } from "./lib/code-scanners.mjs";
import { findOverrideProblems, isPlainObject } from "./lib/defaults.mjs";
import {
  DEFAULT_RATCHETS,
  evaluatePolicyRatchets,
  mergeEvaluations,
  resolvePolicyRatchetSettings,
  strictestMode,
  strictestResult,
} from "./lib/evaluator.mjs";
import {
  findBaseEntry,
  gitReadError,
  holdsFolder,
  listIndex,
  openBlobs,
  readGit,
  readParents,
  readStagedDiff,
  resolveCommit,
  runGit,
} from "./lib/git-reads.mjs";
import { keepSuppressionsNewTo, SUPPRESSION_GROWTH_RULE } from "./lib/suppression-growth.mjs";
import { collectReachableHelpers } from "./lib/test-commit-helpers.mjs";
import { needsHermeticHelperResolution } from "./lib/test-commits.mjs";

export {
  DEFAULT_RATCHETS,
  evaluatePolicyRatchets,
  mergeEvaluations,
  resolvePolicyRatchetSettings,
  strictestMode,
  strictestResult,
};

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const NO_COMMON_ANCESTOR_STATUS = 1;
const GITHUB_FIXTURES_PATTERN = /^\.github\/(?:workflows|actions)\/(?:.+\/)?fixtures\//u;
const WORKFLOW_FOLDER = ".github/workflows";
const STANDARDS_DIR = path.resolve(import.meta.dirname, "../..");
const DEFAULT_BRANCH = "refs/remotes/origin/HEAD";
const REGULAR_FILE_MODES = new Set(["100644", "100755"]);
const PULL_REQUEST_MERGE_REF_PATTERN = /^refs\/pull\/\d+\/merge$/u;
const VALID_MODES = new Set(["auto", "enforcing", "advisory"]);

export class ConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigurationError";
  }
}

function normalizeConfigPath(explicitPath) {
  const raw = String(explicitPath ?? "").trim();
  if (!raw) return "";
  const normalized = path.posix.normalize(raw.replaceAll("\\", "/"));
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.endsWith("/") ||
    path.posix.isAbsolute(normalized)
  ) {
    throw new ConfigurationError(
      `config path ${raw} must be a repository-relative path to a file. Fix: write it from the repository root, as in .github/automation.json. Not a fix: copying the settings to another file.`,
    );
  }
  return normalized;
}

function isBranchName(rootDir, revision) {
  return (
    !revision.startsWith("refs/") &&
    runGit(rootDir, ["check-ref-format", "--branch", revision]).status === 0
  );
}

function baseRefCandidates(rootDir, revision) {
  if (!isBranchName(rootDir, revision)) return [revision];
  const namespaces = ["refs/remotes/origin/", "refs/remotes/", "refs/heads/", ""];
  return namespaces.map((namespace) => `${namespace}${revision}`);
}

function describeBaseRefFix(rootDir, revision) {
  const [, remote = "origin", branch = revision] =
    /^(?:refs\/remotes\/([^/]+)|origin)\/(.+)$/u.exec(revision) ?? [];
  if (isBranchName(rootDir, branch)) {
    return `run git fetch ${remote} ${branch}:refs/remotes/${remote}/${branch}, then run again`;
  }
  if (revision.startsWith("refs/")) {
    return `run git fetch origin ${revision}:${revision}, then run again`;
  }
  return "pass a commit that exists; in a shallow clone, run git fetch --unshallow origin first";
}

function resolveBaseRef(rootDir, rawBaseRef) {
  const revision = String(rawBaseRef ?? "")
    .trim()
    .replace(/^refs\/heads\//u, "");
  if (!revision) return "";
  const found = baseRefCandidates(rootDir, revision).find((ref) => resolveCommit(rootDir, ref));
  if (found) return found;
  throw new ConfigurationError(
    `base ref ${revision} does not resolve in ${rootDir}. Fix: ${describeBaseRefFix(rootDir, revision)}. Not a fix: running without --base-ref.`,
  );
}

function parsePathList(output) {
  return output
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.replaceAll("\\", "/"));
}

function listTrackedFiles(rootDir) {
  return parsePathList(readGit(rootDir, ["ls-files", "-z"]));
}

function listChangedTrackedFiles(rootDir, ...revision) {
  return parsePathList(
    readGit(rootDir, ["diff", "--relative", "--name-only", "-z", ...revision, "--"]),
  );
}

function listTree(rootDir, args) {
  const entries = new Map();
  for (const record of readGit(rootDir, ["ls-tree", "-z", ...args]).split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, oid] = record.slice(0, tab).split(" ");
    entries.set(record.slice(tab + 1), { mode, type, oid });
  }
  return entries;
}

function resolveExplicitFiles(rootDir, explicitFiles) {
  if (!explicitFiles || explicitFiles.length === 0) return null;
  const resolved = [];
  for (const raw of explicitFiles) {
    const abs = path.resolve(rootDir, raw);
    const rel = path.relative(rootDir, abs).replaceAll("\\", "/");
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new ConfigurationError(
        `--files path escapes rootDir: ${raw}. Fix: pass files inside ${rootDir}, or set --root to the repository that holds them. Not a fix: a symbolic link to the file.`,
      );
    }
    resolved.push(rel);
  }
  return [...new Set(resolved)];
}

function parseGitAttrBinaryPaths(stdout) {
  const binarySet = new Set();
  const tokens = stdout.split("\0");
  for (let i = 0; i + 2 < tokens.length; i += 3) {
    const file = tokens[i]?.replaceAll("\\", "/") ?? "";
    const attr = tokens[i + 1] ?? "";
    const val = tokens[i + 2] ?? "";
    const isBinary = (attr === "binary" && val === "set") || (attr === "text" && val === "unset");
    if (file && isBinary) binarySet.add(file);
  }
  return binarySet;
}

/** baseRef has to resolve, or be empty. */
export function collectGitBinaryPaths(rootDir, candidates, baseRef = "") {
  const unknownPaths = candidates.filter((p) => !isBinaryPath(p) && !isKnownTextPath(p));
  if (unknownPaths.length === 0) return new Set();
  const attrSource = baseRef || (resolveCommit(rootDir, "origin/HEAD") && "origin/HEAD");
  const args = attrSource
    ? ["check-attr", `--source=${attrSource}`, "--stdin", "-z", "binary", "text"]
    : ["check-attr", "--stdin", "-z", "binary", "text"];
  return parseGitAttrBinaryPaths(readGit(rootDir, args, `${unknownPaths.join("\0")}\0`));
}

function readScanEntry(rootDir, normalized) {
  const full = path.join(rootDir, normalized);
  if (!existsSync(full)) return null;
  const stat = lstatSync(full);
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
  return toScanEntry(normalized, readFileSync(full));
}

function toScanEntry(filePath, raw) {
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  return { path: filePath, content: decodeBidiCandidateBytes(bytes), bytes };
}

function openWorkingTree(rootDir, comparisonCommit) {
  return {
    comparisonCommit,
    readBlobs: openBlobs(rootDir),
    listChangedPaths: () => readChangedPaths(rootDir, comparisonCommit),
    listChangedFiles: () => listChangedTrackedFiles(rootDir, comparisonCommit),
    readEntry: (filePath) => readScanEntry(rootDir, filePath),
    baseTree: comparisonCommit ? listTree(rootDir, ["-r", comparisonCommit]) : new Map(),
  };
}

const isScannedPath = (filePath) =>
  !isBinaryPath(filePath) && !LITERAL_SKIPPED_PATH_RE.test(filePath);

function openIndex(rootDir, comparisonCommit, readBlobs, nextOids = []) {
  const { index, baseTree, changedPaths } = readStagedDiff(rootDir, comparisonCommit);
  const regularFiles = [...index].filter(
    ([filePath, { mode }]) => REGULAR_FILE_MODES.has(mode) && !isBinaryPath(filePath),
  );
  const baseOids = [...baseTree]
    .filter(([filePath, { type }]) => type === "blob" && isScannedPath(filePath))
    .map(([, { oid }]) => oid);
  const contents = readBlobs(
    regularFiles.map(([, { oid }]) => oid),
    [...baseOids, ...nextOids],
  );
  const entries = regularFiles
    .map(([filePath], at) => ({ filePath, raw: contents[at] }))
    .filter(({ raw }) => raw.byteLength <= MAX_FILE_BYTES)
    .map(({ filePath, raw }) => toScanEntry(filePath, raw));
  const entryByPath = new Map(entries.map((entry) => [entry.path, entry]));
  return {
    comparisonCommit,
    readBlobs,
    listChangedPaths: () => changedPaths,
    listChangedFiles: () => changedPaths.map(({ headPath }) => headPath),
    readEntry: (filePath) => entryByPath.get(filePath) ?? null,
    baseTree,
    entryByPath,
    index,
  };
}

function listScopes(filePath) {
  if (!SKIPPED_PATH_RE.test(filePath)) return ["files", "bidiFiles"];
  return [
    ...(GITHUB_FIXTURES_PATTERN.test(filePath) ? ["bidiFiles"] : []),
    ...(LITERAL_SKIPPED_PATH_RE.test(filePath) ? [] : ["fixtureFiles"]),
  ];
}

function separateFixtures(entries) {
  const { fixtureFiles = [], files = [] } = Object.groupBy(
    entries,
    ({ path: filePath, basePath = filePath }) =>
      SKIPPED_PATH_RE.test(basePath) ? "fixtureFiles" : "files",
  );
  return { files, fixtureFiles };
}

function collectPolicyScanFiles(trackedFiles, { readEntry }) {
  const collected = { files: [], bidiFiles: [], fixtureFiles: [] };
  for (const normalized of trackedFiles) {
    if (isBinaryPath(normalized)) continue;
    const scopes = listScopes(normalized);
    const entry = scopes.length > 0 && readEntry(normalized);
    if (!entry) continue;
    for (const scope of scopes) collected[scope].push(entry);
  }
  return collected;
}

function requireValidMode(source, key, mode) {
  if (mode === undefined || VALID_MODES.has(mode)) return;
  throw new ConfigurationError(
    `${source}: ${key} is ${JSON.stringify(mode)}. Fix: delete the key to use the shared mode, or set it to enforcing. Not a fix: advisory or auto, which let findings through.`,
  );
}

function parseJson(jsonText, source) {
  try {
    return JSON.parse(jsonText);
  } catch (error) {
    throw new ConfigurationError(
      `${source} is not valid JSON (${error.message}). Fix: correct the syntax, or run the tool that writes the file again. Not a fix: deleting the file.`,
    );
  }
}

function findShapeProblems(document) {
  return Object.entries({
    "the document": document,
    checks: document?.checks,
    "checks.runChecks": document?.checks?.runChecks,
  })
    .filter(([, value]) => value !== undefined && !isPlainObject(value))
    .map(([location]) => `${location} is not an object`);
}

function requireNoProblems(source, problems) {
  if (problems.length === 0) return;
  throw new ConfigurationError(
    `${source}: ${problems.join("; ")}. Fix: correct each value, or delete the key to use the shared one from components/policy-ratchets/policy.json in melodic-software/standards. Not a fix: pointing the check at another config file.`,
  );
}

function readRatchets(jsonText, source) {
  const document = parseJson(jsonText, source);
  requireNoProblems(source, findShapeProblems(document));
  const { ratchets = {}, runChecks } = document.checks ?? {};
  const modeOverride = runChecks?.policyRatchetsMode;
  requireValidMode(source, "checks.ratchets.mode", ratchets?.mode);
  requireValidMode(source, "checks.runChecks.policyRatchetsMode", modeOverride);
  requireNoProblems(source, findOverrideProblems(ratchets, "checks.ratchets"));
  requireNoProblems(source, findExceptionProblems(ratchets, "checks.ratchets"));
  return modeOverride === undefined ? ratchets : { ...ratchets, mode: modeOverride };
}

function isExplicit(configPath) {
  return configPath !== "" && configPath !== DEFAULT_CONFIG_PATH;
}

function configCandidates(configPath) {
  return isExplicit(configPath) ? [configPath, ...CONFIG_PROBE_ORDER] : CONFIG_PROBE_ORDER;
}

function isSubstitute(configPath, found) {
  return isExplicit(configPath) && found !== configPath;
}

function loadWorkingTreeConfig(rootDir, configPath) {
  const found = configCandidates(configPath).find((c) => existsSync(path.join(rootDir, c)));
  if (!found) {
    return { ratchets: {}, source: "working tree (no config file; shipped defaults)" };
  }
  return {
    ratchets: readRatchets(readFileSync(path.join(rootDir, found), "utf8"), found),
    source: `working tree:${found}`,
    isSubstituted: isSubstitute(configPath, found),
  };
}

function loadStagedConfig(stagedConfigs, configPath, readBlobs) {
  for (const candidate of configCandidates(configPath)) {
    if (holdsFolder([...stagedConfigs.keys()], candidate)) {
      throw new ConfigurationError(
        `index:${candidate} is a folder, but the config must be a regular file. Fix: move the folder and stage the settings at that path. Not a fix: running without the settings.`,
      );
    }
    const { mode, oid } = stagedConfigs.get(candidate) ?? {};
    if (!REGULAR_FILE_MODES.has(mode)) continue;
    const source = `index:${candidate}`;
    const [content] = readBlobs([oid]);
    const ratchets = readRatchets(content.toString("utf8"), source);
    return { ratchets, source, isSubstituted: isSubstitute(configPath, candidate) };
  }
  return { ratchets: {}, source: "index (no config file; shipped defaults)" };
}

function requireConfigBlob(entry, baseRef, filePath) {
  if (!REGULAR_FILE_MODES.has(entry.mode)) {
    throw new ConfigurationError(
      `${baseRef}:${filePath} has mode ${entry.mode}, but the config must be a regular file. Fix: commit the settings themselves at that path on the base branch. Not a fix: running without --base-ref.`,
    );
  }
  return entry.oid;
}

function loadBaseConfig(baseRef, configPath, findEntry, readBlobs) {
  for (const candidate of configCandidates(configPath)) {
    const entry = findEntry(candidate);
    if (!entry) continue;
    const oid = requireConfigBlob(entry, baseRef, candidate);
    const source = `${baseRef}:${candidate}`;
    const isSubstituted = isSubstitute(configPath, candidate);
    const [content] = readBlobs([oid]);
    try {
      return { ratchets: readRatchets(content.toString("utf8"), source), source, isSubstituted };
    } catch (error) {
      if (!(error instanceof ConfigurationError)) throw error;
      return {
        ratchets: {},
        source: `${source} (invalid; shipped defaults)`,
        isSubstituted,
        warning: `the shipped defaults and the head settings apply, because the base settings are invalid. ${error.message}`,
      };
    }
  }
  return { ratchets: {}, source: `${baseRef} (no config file; shipped defaults)` };
}

function resolveComparisonCommit(rootDir, baseRef, pullRequestMergeCommit) {
  const args = ["merge-base", baseRef, "HEAD"];
  const result = runGit(rootDir, args);
  if (result.status === 0) return result.stdout.toString("utf8").trim();
  if (result.status !== NO_COMMON_ANCESTOR_STATUS) throw gitReadError(rootDir, args, result);
  const isPullRequestMerge = resolveCommit(rootDir, "HEAD") === pullRequestMergeCommit;
  return (isPullRequestMerge && resolveCommit(rootDir, "HEAD^1")) || baseRef;
}

function readSharedWorkflows() {
  const sources = globSync("components/**/*.{yml,yaml}", { cwd: STANDARDS_DIR });
  return new Set(
    sources
      .filter((source) => !source.split(path.sep).includes("fixtures"))
      .map((source) => readFileSync(path.join(STANDARDS_DIR, source), "utf8")),
  );
}

function listSharedWorkflowBaseline(rootDir, headFiles) {
  if (realpathSync(rootDir) === realpathSync(STANDARDS_DIR)) return new Map();
  const workflows = headFiles.filter(
    ({ path: filePath }) => path.posix.dirname(filePath) === WORKFLOW_FOLDER,
  );
  if (workflows.length === 0) return new Map();
  const shared = readSharedWorkflows();
  return new Map(
    workflows.filter(({ content }) => shared.has(content)).map((file) => [file.path, file]),
  );
}

function collectBaseSnapshot(rootDir, headFiles, { listChangedFiles, readBlobs, baseTree }) {
  const changedFiles = listChangedFiles();
  const changedSet = new Set(changedFiles);
  const knownFiles = headFiles.filter(
    ({ path: filePath }) => baseTree.get(filePath)?.type === "blob",
  );
  const changedPaths = knownFiles
    .map(({ path: filePath }) => filePath)
    .filter((filePath) => changedSet.has(filePath));
  const contents = readBlobs(changedPaths.map((filePath) => baseTree.get(filePath).oid));
  const baseContents = new Map(
    changedPaths.map((filePath, at) => [filePath, decodeBidiCandidateBytes(contents[at])]),
  );
  const sharedBaseline = listSharedWorkflowBaseline(rootDir, headFiles);
  const baseFiles = knownFiles.map(({ path: filePath, content }) => ({
    path: filePath,
    content: sharedBaseline.get(filePath)?.content ?? baseContents.get(filePath) ?? content,
  }));
  for (const [filePath, file] of sharedBaseline) {
    if (!baseTree.has(filePath)) baseFiles.push(file);
  }
  const { files, fixtureFiles } = separateFixtures(baseFiles);
  return { baseFiles: files, baseFixtureFiles: fixtureFiles, changedFiles };
}

function readChangedPaths(rootDir, revision) {
  const args = ["diff", "--relative", "--find-renames", "--name-status", "-z"];
  const fields = readGit(rootDir, [...args, revision, "--"]).split("\0");
  const changedPaths = [];
  for (let at = 0; fields[at]; at += 2) {
    const basePath = fields[at + 1];
    if (fields[at].startsWith("R")) at += 1;
    changedPaths.push({ basePath, headPath: fields[at + 1] });
  }
  return changedPaths;
}

export function collectChanges(
  rootDir,
  comparisonCommit,
  scannedPaths = [],
  { listChangedPaths, readBlobs, readEntry, baseTree } = openWorkingTree(rootDir, comparisonCommit),
) {
  const changedPaths = listChangedPaths();
  const headPaths = new Set([
    ...changedPaths.map(({ headPath }) => headPath),
    ...scannedPaths.filter((scannedPath) => !baseTree.has(scannedPath)),
  ]);
  const entries = [...headPaths].filter(isScannedPath).map((headPath) => readEntry(headPath));
  const baseEntries = changedPaths.filter(
    ({ basePath }) => isScannedPath(basePath) && baseTree.get(basePath)?.type === "blob",
  );
  const contents = readBlobs(baseEntries.map(({ basePath }) => baseTree.get(basePath).oid));
  const head = separateFixtures(entries.filter(Boolean));
  const base = separateFixtures(
    baseEntries.map(({ basePath, headPath }, index) => ({
      path: headPath,
      basePath,
      content: decodeBidiCandidateBytes(contents[index]),
    })),
  );
  return { ...head, baseFiles: base.files, baseFixtureFiles: base.fixtureFiles };
}

function loadMutationReport(rootDir, reportPath) {
  if (!reportPath) return undefined;
  const full = path.isAbsolute(reportPath) ? reportPath : path.join(rootDir, reportPath);
  if (!existsSync(full)) return undefined;
  return parseJson(readFileSync(full, "utf8"), reportPath);
}

function collectWholeTree(rootDir, comparisonCommit, source) {
  const { files } = collectPolicyScanFiles(listTrackedFiles(rootDir), source);
  if (!comparisonCommit) return { repositoryFiles: files };
  const { baseFiles } = collectBaseSnapshot(rootDir, files, source);
  return { repositoryFiles: files, baseRepositoryFiles: baseFiles };
}

function evaluateStrictest(settings, evaluateWith) {
  const isFirst = (one, index) =>
    settings.findIndex((other) => isDeepStrictEqual(other, one)) === index;
  const evaluations = settings.filter(isFirst).map(evaluateWith);
  return evaluations.reduce((merged, next) => mergeEvaluations(merged, next), evaluations[0]);
}

function keepSharedFindings([first, ...others]) {
  const isSame = (one, other) =>
    one.rule === other.rule && one.file === other.file && one.line === other.line;
  const blockingFindings = first.blockingFindings.filter((finding) =>
    others.every((other) => other.blockingFindings.some((found) => isSame(found, finding))),
  );
  return { ...first, ok: blockingFindings.length === 0, blockingFindings };
}

function findDefaultBranchMergeBase(rootDir) {
  const parents = ["HEAD", "MERGE_HEAD"].filter((parent) => resolveCommit(rootDir, parent));
  const { status, stdout } = runGit(rootDir, ["merge-base", DEFAULT_BRANCH, ...parents]);
  return status === 0 ? stdout.toString("utf8").trim() : "";
}

function keepSuppressionsNewToDefaultBranch(rootDir, scanned, evaluation, readBlobs) {
  const { [SUPPRESSION_GROWTH_RULE]: suppressions, others = [] } = Object.groupBy(
    evaluation.blockingFindings,
    ({ rule }) => (rule === SUPPRESSION_GROWTH_RULE ? rule : "others"),
  );
  if (!suppressions) return evaluation;
  const mergeBase = findDefaultBranchMergeBase(rootDir);
  if (!mergeBase) return evaluation;
  const changes = collectChanges(rootDir, mergeBase, [], openIndex(rootDir, mergeBase, readBlobs));
  const changedPaths = new Set(
    [...changes.files, ...changes.fixtureFiles].map((file) => file.path),
  );
  const isRestored = (file) => !changedPaths.has(file.path);
  const files = scanned.files.filter(isRestored);
  const fixtureFiles = scanned.fixtureFiles.filter(isRestored);
  const newSuppressions = keepSuppressionsNewTo(
    {
      files: [...changes.files, ...files],
      baseFiles: [...changes.baseFiles, ...files],
      fixtureFiles: [...changes.fixtureFiles, ...fixtureFiles],
      baseFixtureFiles: [...changes.baseFixtureFiles, ...fixtureFiles],
    },
    suppressions,
  );
  const blockingFindings = [...others, ...newSuppressions];
  return { ...evaluation, ok: blockingFindings.length === 0, blockingFindings };
}

function readHelpers(readBlobs, tests, entriesByPath) {
  const oidByPath = new Map(
    [...entriesByPath]
      .filter(
        ([filePath, { mode }]) =>
          REGULAR_FILE_MODES.has(mode) &&
          !isBinaryPath(filePath) &&
          !SKIPPED_PATH_RE.test(filePath),
      )
      .map(([filePath, { oid }]) => [filePath.replaceAll("\\", "/"), oid]),
  );
  return collectReachableHelpers(tests, oidByPath, (paths) => {
    const contents = readBlobs(paths.map((filePath) => oidByPath.get(filePath)));
    return paths
      .map((filePath, at) => ({ filePath, raw: contents[at] }))
      .filter(({ raw }) => raw.byteLength <= MAX_FILE_BYTES)
      .map(({ filePath, raw }) => toScanEntry(filePath, raw));
  });
}

function collectStagedHelpers(rootDir, files, sources, baseSnapshots) {
  const tests = files.filter(needsHermeticHelperResolution);
  if (tests.length === 0) return { baseSnapshots };
  return {
    helperFiles: readHelpers(sources[0].readBlobs, tests, listIndex(rootDir)),
    baseSnapshots: baseSnapshots.map(
      (snapshot, at) => snapshot && addBaseHelpers(rootDir, snapshot, sources[at]),
    ),
  };
}

function addBaseHelpers(rootDir, snapshot, { comparisonCommit, readBlobs }) {
  const tests = snapshot.baseFiles.filter(needsHermeticHelperResolution);
  const tree = listTree(rootDir, ["-r", comparisonCommit]);
  return { ...snapshot, baseHelperFiles: readHelpers(readBlobs, tests, tree) };
}

function selectStagedFiles(rootDir, first, mergeHead) {
  const sources = [first, ...(mergeHead ? [openIndex(rootDir, mergeHead, first.readBlobs)] : [])];
  const trackedFiles = [...sources[0].entryByPath.keys()].filter((filePath) =>
    sources.every(({ entryByPath }) => entryByPath.has(filePath)),
  );
  const allPaths = [...sources[0].index.keys()].filter((filePath) =>
    sources.every(({ index }) => index.has(filePath)),
  );
  return { trackedFiles, allPaths, sources, wholeTree: { repositoryFiles: [] } };
}

function existsInWorktree(rootDir, filePath) {
  try {
    return lstatSync(path.join(rootDir, filePath), { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    if (error?.code === "ENOTDIR") return false;
    throw error;
  }
}

function selectWorkingTreeFiles(rootDir, comparisonCommit, { files, changedOnly }) {
  const source = openWorkingTree(rootDir, comparisonCommit);
  const explicitFiles = resolveExplicitFiles(rootDir, files);
  const present = (filePath) => existsInWorktree(rootDir, filePath);
  if (explicitFiles === null && !changedOnly) {
    const trackedFiles = listTrackedFiles(rootDir);
    return {
      trackedFiles,
      allPaths: trackedFiles.filter(present),
      sources: [source],
      wholeTree: {},
    };
  }
  const trackedFiles = explicitFiles ?? listChangedTrackedFiles(rootDir, "HEAD");
  return {
    trackedFiles,
    allPaths: trackedFiles.filter(present),
    sources: [source],
    wholeTree: collectWholeTree(rootDir, comparisonCommit, source),
  };
}

function listEnforcedRatchets(headSettings, baseSettings) {
  const { ratchets } = baseSettings ?? headSettings;
  const needsDefaultsFloor = headSettings.isSubstituted || baseSettings?.isSubstituted;
  return [
    ratchets,
    ...(baseSettings ? [headSettings.ratchets] : []),
    ...(needsDefaultsFloor ? [{ mode: ratchets.mode }] : []),
  ];
}

const findTreeEntry = (rootDir, revision) => (filePath) =>
  listTree(rootDir, [revision, "--", filePath]).get(filePath);

function openWorkingTreeChange(rootDir, options) {
  const baseRef = resolveBaseRef(rootDir, options.baseRef);
  const configPath = normalizeConfigPath(options.configPath);
  const findEntry = findTreeEntry(rootDir, baseRef);
  return {
    baseRef,
    comparisonCommit:
      baseRef && resolveComparisonCommit(rootDir, baseRef, options.pullRequestMergeCommit),
    headSettings: loadWorkingTreeConfig(rootDir, configPath),
    baseSettings: baseRef
      ? loadBaseConfig(baseRef, configPath, findEntry, openBlobs(rootDir))
      : null,
  };
}

function resolveStagedBase(rootDir, { baseRef: rawBaseRef, pullRequestMergeCommit }, head) {
  if (!rawBaseRef) return { baseRef: head && "HEAD", comparisonCommit: head };
  const baseRef = resolveBaseRef(rootDir, rawBaseRef);
  const comparisonCommit =
    baseRef && resolveComparisonCommit(rootDir, baseRef, pullRequestMergeCommit);
  return { baseRef, comparisonCommit };
}

// Why: a Git process takes 30 to 60 ms on Windows, so one read brings the settings and all contents.
function openStagedChange(rootDir, options) {
  const { head, mergeHead } = readParents(rootDir);
  const { baseRef, comparisonCommit } = resolveStagedBase(rootDir, options, head);
  const configPath = normalizeConfigPath(options.configPath);
  const stagedConfigs = listIndex(rootDir, configCandidates(configPath));
  const configOids = [...stagedConfigs.values()].map(({ oid }) => oid);
  const source = openIndex(rootDir, comparisonCommit, openBlobs(rootDir), configOids);
  const findEntry = options.baseRef
    ? findTreeEntry(rootDir, baseRef)
    : (filePath) => findBaseEntry(filePath, stagedConfigs, source);
  return {
    baseRef,
    comparisonCommit,
    mergeHead,
    source,
    headSettings: loadStagedConfig(stagedConfigs, configPath, source.readBlobs),
    baseSettings: baseRef ? loadBaseConfig(baseRef, configPath, findEntry, source.readBlobs) : null,
  };
}

export function runPolicyRatchets(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const compared = options.staged
    ? openStagedChange(rootDir, options)
    : openWorkingTreeChange(rootDir, options);
  const { baseRef, comparisonCommit, headSettings, baseSettings } = compared;
  const enforcedRatchets = listEnforcedRatchets(headSettings, baseSettings);
  const needsTestCommitHelpers = enforcedRatchets.some(
    (ratchets) => resolvePolicyRatchetSettings(ratchets).hermeticTestCommits !== "off",
  );
  const { trackedFiles, allPaths, sources, wholeTree } = options.staged
    ? selectStagedFiles(rootDir, compared.source, compared.mergeHead)
    : selectWorkingTreeFiles(rootDir, comparisonCommit, options);
  const gitBinaryPaths = collectGitBinaryPaths(rootDir, trackedFiles, baseRef);
  const { files, bidiFiles, fixtureFiles } = collectPolicyScanFiles(trackedFiles, sources[0]);
  const comparedFiles = [...files, ...fixtureFiles];
  const comparedSnapshots = sources.map((source) =>
    comparisonCommit
      ? {
          ...collectBaseSnapshot(rootDir, comparedFiles, source),
          changes: collectChanges(rootDir, source.comparisonCommit, trackedFiles, source),
        }
      : undefined,
  );
  const { baseSnapshots, ...helpers } =
    options.staged && needsTestCommitHelpers
      ? collectStagedHelpers(rootDir, files, sources, comparedSnapshots)
      : { baseSnapshots: comparedSnapshots };
  const mutationReport = loadMutationReport(rootDir, options.mutationReportPath);
  const mode = VALID_MODES.has(options.mode) ? options.mode : "auto";

  const evaluateWith = (ratchets) =>
    keepSharedFindings(
      baseSnapshots.map((baseSnapshot) =>
        evaluatePolicyRatchets({
          files,
          bidiFiles,
          fixtureFiles,
          trackedPaths: allPaths,
          ...wholeTree,
          ...helpers,
          gitBinaryPaths,
          ...baseSnapshot,
          ...(mutationReport ? { mutationReport } : {}),
          ratchets,
          mode,
        }),
      ),
    );

  const authority = baseSettings ?? headSettings;
  const strictest = evaluateStrictest(enforcedRatchets, evaluateWith);
  const evaluation =
    options.staged && !options.baseRef
      ? keepSuppressionsNewToDefaultBranch(
          rootDir,
          { files, fixtureFiles },
          strictest,
          compared.source.readBlobs,
        )
      : strictest;
  return {
    ...evaluation,
    configSource: authority.source,
    ...(authority.warning ? { configWarning: authority.warning } : {}),
    filesScanned: files.length,
  };
}

function consumeOptionValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new ConfigurationError(
      `${flag} requires a value. Fix: write the value after ${flag}. Not a fix: leaving ${flag} out.`,
    );
  }
  return value;
}

const VALUE_FLAG_KEYS = new Map([
  ["--root", "rootDir"],
  ["--config", "configPath"],
  ["--base-ref", "baseRef"],
  ["--mutation-report", "mutationReportPath"],
]);

const BOOLEAN_FLAG_KEYS = new Map([
  ["--changed", "changedOnly"],
  ["--staged", "staged"],
  ["--json", "json"],
]);

const KNOWN_FLAGS = [...VALUE_FLAG_KEYS.keys(), "--mode", "--files", ...BOOLEAN_FLAG_KEYS.keys()];

function applyArgToken(argv, index, state) {
  const arg = argv[index];
  const booleanKey = BOOLEAN_FLAG_KEYS.get(arg);
  if (booleanKey) {
    state[booleanKey] = true;
    state.collectingFiles = false;
    return index;
  }
  if (arg === "--files") {
    state.collectingFiles = true;
    return index;
  }
  if (arg === "--mode") {
    const value = consumeOptionValue(argv, index, "--mode");
    if (!VALID_MODES.has(value)) {
      throw new ConfigurationError(
        `--mode must be auto, enforcing, or advisory, got ${value}. Fix: leave --mode out to use the configured mode, or pass enforcing. Not a fix: advisory, which lets findings through.`,
      );
    }
    state.mode = value;
    state.collectingFiles = false;
    return index + 1;
  }
  const valueKey = VALUE_FLAG_KEYS.get(arg);
  if (valueKey) {
    state[valueKey] = consumeOptionValue(argv, index, arg);
    state.collectingFiles = false;
    return index + 1;
  }
  if (arg.startsWith("--")) {
    throw new ConfigurationError(
      `Unknown option: ${arg}. Fix: use one of ${KNOWN_FLAGS.join(", ")}. Not a fix: dropping the check from the command.`,
    );
  }
  if (state.collectingFiles) {
    state.files.push(arg);
    return index;
  }
  throw new ConfigurationError(
    `Unexpected positional argument: ${arg}. Fix: put --files before the paths to scan. Not a fix: leaving a changed file out.`,
  );
}

export function parseArguments(argv, env = process.env) {
  const state = {
    rootDir: env.GITHUB_WORKSPACE || process.cwd(),
    configPath: env.AUTOMATION_CONFIG_PATH || "",
    baseRef: env.BASE_REF || "",
    mode: VALID_MODES.has(env.POLICY_RATCHETS_MODE) ? env.POLICY_RATCHETS_MODE : "auto",
    mutationReportPath: env.MUTATION_REPORT_PATH || "",
    pullRequestMergeCommit: PULL_REQUEST_MERGE_REF_PATTERN.test(env.GITHUB_REF ?? "")
      ? env.GITHUB_SHA
      : "",
    files: [],
    changedOnly: false,
    staged: false,
    json: false,
    collectingFiles: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    i = applyArgToken(argv, i, state);
  }
  const { collectingFiles: _unused, ...options } = state;
  return options;
}

function writeTextReport(result) {
  for (const item of result.blockingFindings) {
    const loc = item.line ? `:${String(item.line)}` : "";
    process.stderr.write(`[error] ${item.file}${loc}: [${item.rule}] ${item.message}\n`);
  }
  for (const item of result.advisoryFindings) {
    const loc = item.line ? `:${String(item.line)}` : "";
    process.stdout.write(`[advisory] ${item.file}${loc}: [${item.rule}] ${item.message}\n`);
  }
  if (result.configWarning) process.stdout.write(`warning: ${result.configWarning}\n`);
  process.stdout.write(
    `policy-ratchets (${result.mode}): ${String(result.blockingFindings.length)} blocking, ${String(result.advisoryFindings.length)} advisory (${result.configSource}).\n`,
  );
}

export function main(argv = process.argv.slice(2)) {
  try {
    const options = parseArguments(argv);
    const result = runPolicyRatchets(options);
    if (options.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      writeTextReport(result);
    }
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`policy-ratchets: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main();
}
