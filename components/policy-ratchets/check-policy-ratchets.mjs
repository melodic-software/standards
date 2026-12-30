#!/usr/bin/env node

import { spawnSync } from "node:child_process";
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
const ABSENT_REVISION_STATUS = 1;
const NO_COMMON_ANCESTOR_STATUS = 1;
const GITHUB_FIXTURES_PATTERN = /^\.github\/(?:workflows|actions)\/(?:.+\/)?fixtures\//u;
const WORKFLOW_FOLDER = ".github/workflows";
const STANDARDS_DIR = path.resolve(import.meta.dirname, "../..");
const DEFAULT_BRANCH = "refs/remotes/origin/HEAD";
const COMPARE_INDEX = "--cached";
const ABSENT_MODE = "000000";
const SUBMODULE_MODE = "160000";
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

function runGit(rootDir, args, input) {
  return spawnSync("git", args, { cwd: rootDir, input, maxBuffer: Number.POSITIVE_INFINITY });
}

function gitReadError(rootDir, args, result) {
  const reason = (result.error?.message ?? result.stderr.toString("utf8")).trim();
  return new Error(
    `git ${args.join(" ")} failed in ${rootDir}: ${reason}. Fix: run that command there and correct what it reports; git fetch --refetch origin restores a missing object. Not a fix: running without --base-ref.`,
  );
}

function readGit(rootDir, args, input) {
  const result = runGit(rootDir, args, input);
  if (result.status !== 0) throw gitReadError(rootDir, args, result);
  return result.stdout.toString("utf8");
}

function resolveCommit(rootDir, revision) {
  const args = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`];
  const result = runGit(rootDir, args);
  if (result.status === 0) return result.stdout.toString("utf8").trim();
  if (result.status === ABSENT_REVISION_STATUS && result.stderr.length === 0) return "";
  throw gitReadError(rootDir, args, result);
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

function findStagedConfig(rootDir, filePath) {
  const record = readGit(rootDir, ["ls-files", "--stage", "-z", "--", filePath]);
  const [mode, oid] = record.split(" ");
  return REGULAR_FILE_MODES.has(mode) ? oid : "";
}

function readStagedDiff(rootDir, revision) {
  const args = ["diff", COMPARE_INDEX, "--raw", "--no-abbrev", "--no-renames", "--relative", "-z"];
  const fields = readGit(rootDir, [...args, ...[revision].filter(Boolean), "--"]).split("\0");
  const index = new Map();
  const baseTree = new Map();
  for (let at = 0; fields[at]; at += 2) {
    const [baseMode, mode, baseOid, oid] = fields[at].slice(1).split(" ");
    const filePath = fields[at + 1];
    if (mode !== ABSENT_MODE) index.set(filePath, { mode, oid });
    if (baseMode !== ABSENT_MODE) {
      const type = baseMode === SUBMODULE_MODE ? "commit" : "blob";
      baseTree.set(filePath, { mode: baseMode, type, oid: baseOid });
    }
  }
  return { index, baseTree };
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

function resolveAttrSource(rootDir, baseRef) {
  return [baseRef, "origin/HEAD"].find((ref) => ref && resolveCommit(rootDir, ref)) ?? "";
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

export function collectGitBinaryPaths(rootDir, candidates, baseRef = "") {
  const unknownPaths = candidates.filter((p) => !isBinaryPath(p) && !isKnownTextPath(p));
  if (unknownPaths.length === 0) return new Set();
  const attrSource = resolveAttrSource(rootDir, baseRef);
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
    diffFlags: [],
    readEntry: (filePath) => readScanEntry(rootDir, filePath),
    baseTree: comparisonCommit ? listTree(rootDir, ["-r", comparisonCommit]) : new Map(),
  };
}

function openIndex(rootDir, comparisonCommit) {
  const { index, baseTree } = readStagedDiff(rootDir, comparisonCommit);
  const regularFiles = [...index].filter(
    ([filePath, { mode }]) => REGULAR_FILE_MODES.has(mode) && !isBinaryPath(filePath),
  );
  const contents = readBlobs(
    rootDir,
    regularFiles.map(([, { oid }]) => oid),
  );
  const entries = regularFiles
    .map(([filePath], at) => ({ filePath, raw: contents[at] }))
    .filter(({ raw }) => raw.byteLength <= MAX_FILE_BYTES)
    .map(({ filePath, raw }) => toScanEntry(filePath, raw));
  const entryByPath = new Map(entries.map((entry) => [entry.path, entry]));
  return {
    comparisonCommit,
    diffFlags: [COMPARE_INDEX],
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

function loadStagedConfig(rootDir, configPath) {
  for (const candidate of configCandidates(configPath)) {
    const oid = findStagedConfig(rootDir, candidate);
    if (!oid) continue;
    const source = `index:${candidate}`;
    const ratchets = readRatchets(readGit(rootDir, ["cat-file", "blob", oid]), source);
    return { ratchets, source, isSubstituted: isSubstitute(configPath, candidate) };
  }
  return { ratchets: {}, source: "index (no config file; shipped defaults)" };
}

function findConfigBlob(rootDir, baseRef, filePath) {
  const entry = listTree(rootDir, [baseRef, "--", filePath]).get(filePath);
  if (!entry) return "";
  if (!REGULAR_FILE_MODES.has(entry.mode)) {
    throw new ConfigurationError(
      `${baseRef}:${filePath} has mode ${entry.mode}, but the config must be a regular file. Fix: commit the settings themselves at that path on the base branch. Not a fix: running without --base-ref.`,
    );
  }
  return entry.oid;
}

function loadBaseConfig(rootDir, baseRef, configPath) {
  for (const candidate of configCandidates(configPath)) {
    const oid = findConfigBlob(rootDir, baseRef, candidate);
    if (!oid) continue;
    const source = `${baseRef}:${candidate}`;
    const isSubstituted = isSubstitute(configPath, candidate);
    const jsonText = readGit(rootDir, ["cat-file", "blob", oid]);
    try {
      return { ratchets: readRatchets(jsonText, source), source, isSubstituted };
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

function collectBaseSnapshot(rootDir, comparisonCommit, headFiles, { diffFlags, baseTree }) {
  const changedFiles = listChangedTrackedFiles(rootDir, ...diffFlags, comparisonCommit);
  const changedSet = new Set(changedFiles);
  const knownFiles = headFiles.filter(
    ({ path: filePath }) => baseTree.get(filePath)?.type === "blob",
  );
  const changedPaths = knownFiles
    .map(({ path: filePath }) => filePath)
    .filter((filePath) => changedSet.has(filePath));
  const contents = readBlobs(
    rootDir,
    changedPaths.map((filePath) => baseTree.get(filePath).oid),
  );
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

function readChangedPaths(rootDir, ...revision) {
  const args = ["diff", "--relative", "--find-renames", "--name-status", "-z"];
  const fields = readGit(rootDir, [...args, ...revision, "--"]).split("\0");
  const changedPaths = [];
  for (let at = 0; fields[at]; at += 2) {
    const basePath = fields[at + 1];
    if (fields[at].startsWith("R")) at += 1;
    changedPaths.push({ basePath, headPath: fields[at + 1] });
  }
  return changedPaths;
}

function readBlobs(rootDir, oids) {
  const args = ["cat-file", "--batch"];
  const result = runGit(rootDir, args, `${oids.join("\n")}\n`);
  if (result.status !== 0) throw gitReadError(rootDir, args, result);
  let start = 0;
  return oids.map((oid) => {
    const headerEnd = result.stdout.indexOf("\n", start);
    const size = Number(result.stdout.toString("utf8", start, headerEnd).split(" ")[2]);
    if (Number.isNaN(size)) return Buffer.from(readGit(rootDir, ["cat-file", "blob", oid]));
    const contentStart = headerEnd + 1;
    start = contentStart + size + 1;
    return result.stdout.subarray(contentStart, contentStart + size);
  });
}

export function collectChanges(
  rootDir,
  comparisonCommit,
  scannedPaths = [],
  { diffFlags, readEntry, baseTree } = openWorkingTree(rootDir, comparisonCommit),
) {
  const changedPaths = readChangedPaths(rootDir, ...diffFlags, comparisonCommit);
  const isScanned = (filePath) =>
    !isBinaryPath(filePath) && !LITERAL_SKIPPED_PATH_RE.test(filePath);
  const headPaths = new Set([
    ...changedPaths.map(({ headPath }) => headPath),
    ...scannedPaths.filter((scannedPath) => !baseTree.has(scannedPath)),
  ]);
  const entries = [...headPaths].filter(isScanned).map((headPath) => readEntry(headPath));
  const baseEntries = changedPaths.filter(
    ({ basePath }) => isScanned(basePath) && baseTree.get(basePath)?.type === "blob",
  );
  const contents = readBlobs(
    rootDir,
    baseEntries.map(({ basePath }) => baseTree.get(basePath).oid),
  );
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
  const { baseFiles } = collectBaseSnapshot(rootDir, comparisonCommit, files, source);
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

function keepSuppressionsNewToDefaultBranch(rootDir, scanned, evaluation) {
  const { [SUPPRESSION_GROWTH_RULE]: suppressions, others = [] } = Object.groupBy(
    evaluation.blockingFindings,
    ({ rule }) => (rule === SUPPRESSION_GROWTH_RULE ? rule : "others"),
  );
  if (!suppressions) return evaluation;
  const mergeBase = findDefaultBranchMergeBase(rootDir);
  if (!mergeBase) return evaluation;
  const changes = collectChanges(rootDir, mergeBase, [], openIndex(rootDir, mergeBase));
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

function listIndex(rootDir) {
  const entries = new Map();
  for (const record of readGit(rootDir, ["ls-files", "--stage", "-z"]).split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, oid] = record.slice(0, tab).split(" ");
    entries.set(record.slice(tab + 1), { mode, oid });
  }
  return entries;
}

function readHelpers(rootDir, tests, entriesByPath) {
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
    const contents = readBlobs(
      rootDir,
      paths.map((filePath) => oidByPath.get(filePath)),
    );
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
    helperFiles: readHelpers(rootDir, tests, listIndex(rootDir)),
    baseSnapshots: baseSnapshots.map(
      (snapshot, at) => snapshot && addBaseHelpers(rootDir, snapshot, sources[at].comparisonCommit),
    ),
  };
}

function addBaseHelpers(rootDir, snapshot, comparisonCommit) {
  const tests = snapshot.baseFiles.filter(needsHermeticHelperResolution);
  const tree = listTree(rootDir, ["-r", comparisonCommit]);
  return { ...snapshot, baseHelperFiles: readHelpers(rootDir, tests, tree) };
}

function selectStagedFiles(rootDir, comparisonCommit) {
  const mergeHead = resolveCommit(rootDir, "MERGE_HEAD");
  const sources = [comparisonCommit, ...(mergeHead ? [mergeHead] : [])].map((commit) =>
    openIndex(rootDir, commit),
  );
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

export function runPolicyRatchets(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const stagedBaseRef = options.staged && resolveCommit(rootDir, "HEAD") ? "HEAD" : "";
  const baseRef = resolveBaseRef(rootDir, options.baseRef || stagedBaseRef);
  const configPath = normalizeConfigPath(options.configPath);
  const headSettings = options.staged
    ? loadStagedConfig(rootDir, configPath)
    : loadWorkingTreeConfig(rootDir, configPath);
  const baseSettings = baseRef ? loadBaseConfig(rootDir, baseRef, configPath) : null;

  const enforcedRatchets = listEnforcedRatchets(headSettings, baseSettings);
  const needsTestCommitHelpers = enforcedRatchets.some(
    (ratchets) => resolvePolicyRatchetSettings(ratchets).hermeticTestCommits !== "off",
  );
  const comparisonCommit =
    baseRef && resolveComparisonCommit(rootDir, baseRef, options.pullRequestMergeCommit);
  const { trackedFiles, allPaths, sources, wholeTree } = options.staged
    ? selectStagedFiles(rootDir, comparisonCommit)
    : selectWorkingTreeFiles(rootDir, comparisonCommit, options);
  const gitBinaryPaths = collectGitBinaryPaths(rootDir, trackedFiles, baseRef);
  const { files, bidiFiles, fixtureFiles } = collectPolicyScanFiles(trackedFiles, sources[0]);
  const comparedFiles = [...files, ...fixtureFiles];
  const comparedSnapshots = sources.map((source) =>
    comparisonCommit
      ? {
          ...collectBaseSnapshot(rootDir, source.comparisonCommit, comparedFiles, source),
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
      ? keepSuppressionsNewToDefaultBranch(rootDir, { files, fixtureFiles }, strictest)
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
