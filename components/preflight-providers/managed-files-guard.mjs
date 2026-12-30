import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  INDEX_RELATIVE_PATH,
  lookupDestPaths,
  lookupSourcePath,
  readDestPathsIndex,
} from "../../distribution/dest-paths-index.mjs";
import { isRegularMode, lstatOrNull } from "../../distribution/sync-manifest-git.mjs";
import { originRepository } from "../github-actions-conventions/origin-repository.mjs";
import { findBase, resolveBase, resolveMergeBase } from "./git-base.mjs";

const CHECK_ID = "managed-files-guard";
const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../..");
const EXPECTED_STANDARDS_REPO = "melodic-software/standards";
const AUTOMATION_FILE = "automation.json";
const DEFAULT_CONVENTION_HOME = "docs/conventions";
const LINK_FILE_NAME = "source-control.yaml";
const DEFAULT_LINK_FILE = `${DEFAULT_CONVENTION_HOME}/${LINK_FILE_NAME}`;
const CONVENTION_HOME_BEGIN = "<!-- BEGIN GENERATED: convention-home -->";
const CONVENTION_HOME_END = "<!-- END GENERATED: convention-home -->";
const CONVENTION_HOME_MAX_LINE = 4096;
const ALLOWED_INSTRUCTION_SYMLINK_RE = /^(?:\.\/)?(?:AGENTS|CLAUDE)\.md$/u;
const SAFE_HOME_SEGMENT_RE = /^[A-Za-z0-9._-]+$/u;
const BACKTICK_TOKEN_RE = /`([^`]*)`/u;
const HOOK_FILE = "lefthook.yml";
const OWN_HOOK_FILE = ".lefthook/repository.yml";
const ISSUE_TEMPLATE_PREFIX = ".github/ISSUE_TEMPLATE/";
const ISSUE_TEMPLATE_CONFIG = ".github/ISSUE_TEMPLATE/config.yml";
const STANDARDS_LINK_KEY_RE = /^["']?standards_repository["']?\s*:/gmu;
const STANDARDS_LINK_EXACT_RE =
  /^standards_repository: melodic-software\/standards(?:\s+#.*|\s*)$/mu;
const MAX_GIT_PATHS_BUFFER_BYTES = 16 * 1024 * 1024;
const DIFF_PATHS = [
  "diff",
  "--name-only",
  "--no-renames",
  "-z",
  "--diff-filter=ACDMRTUXB",
  "--end-of-options",
];
const STATUS_PATHS = [
  "status",
  "--porcelain=v1",
  "--no-renames",
  "--ignored",
  "--untracked-files=all",
  "-z",
];
const PORCELAIN_PREFIX_LENGTH = "XY ".length;

let cachedDefaultIndex = null;

function makeGuardDiagnostic({ rule, file, message, remediation }) {
  const diagnostic = { checkId: CHECK_ID, severity: "error", message };
  if (typeof rule === "string" && rule.length > 0) {
    diagnostic.rule = rule;
  }
  if (typeof file === "string" && file.length > 0) {
    diagnostic.file = file.replaceAll("\\", "/");
  }
  if (typeof remediation === "string" && remediation.length > 0) {
    diagnostic.remediation = remediation;
  }
  return diagnostic;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function loadDestPathsIndex(standardsRoot) {
  const resolved = path.resolve(standardsRoot);
  if (resolved === STANDARDS_ROOT && cachedDefaultIndex !== null) {
    return cachedDefaultIndex;
  }
  const indexPath = path.join(resolved, INDEX_RELATIVE_PATH);
  if (!existsSync(indexPath)) {
    return null;
  }
  const parsed = readDestPathsIndex(resolved);
  if (resolved === STANDARDS_ROOT) {
    cachedDefaultIndex = parsed;
  }
  return parsed;
}

function resolveTargetRepository(repoRoot, env) {
  const explicit = String(env?.PREFLIGHT_REPOSITORY ?? "").trim();
  const raw = explicit || originRepository(repoRoot);
  return raw.trim().toLowerCase();
}

function gitPaths(repoRoot, args, files) {
  const output = execFileSync(
    "git",
    ["-C", repoRoot, "--literal-pathspecs", "--no-optional-locks", ...args, "--", ...files],
    { encoding: "utf8", maxBuffer: MAX_GIT_PATHS_BUFFER_BYTES, stdio: "pipe" },
  );
  return output
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.replaceAll("\\", "/"));
}

function diffPaths(repoRoot, compareRef, files = []) {
  return gitPaths(repoRoot, [...DIFF_PATHS, compareRef], files);
}

function matchesChange(change, file, mode, blob) {
  const [entry, changedFile] = change;
  if (change.length !== 2 || changedFile !== file) return false;
  const [, actualMode, , after, status] = entry.split(" ");
  if (actualMode !== mode || (status !== "A" && status !== "M")) return false;
  return blob === undefined || blob === after;
}

function untrackedMode(repoRoot, file, stat) {
  if (gitPaths(repoRoot, ["ls-files", "--others", "-z"], [file])[0] !== file) return null;
  const args = ["-C", repoRoot, "config", "--bool", "--default=true", "core.fileMode"];
  const tracksMode = execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();
  return tracksMode === "true" && (stat.mode & 0o100) !== 0 ? "100755" : "100644";
}

function matchesGitCopy({ repoRoot, base, file, mode }, bytes, stat) {
  const mergeBase = resolveMergeBase(repoRoot, "HEAD", base);
  if (!mergeBase) return false;

  const blob = execFileSync("git", ["-C", repoRoot, "hash-object", "--stdin"], {
    input: bytes,
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
  const diff = (...refs) =>
    gitPaths(repoRoot, ["diff", "--raw", "--no-abbrev", "--no-renames", "-z", ...refs], [file]);
  // Why: a local copy can hide a different blob or mode in HEAD or the index.
  for (const change of [diff(mergeBase, "HEAD"), diff("--cached", mergeBase)]) {
    if (change.length && !matchesChange(change, file, mode, blob)) return false;
  }
  const worktree = diff(mergeBase);
  return worktree.length
    ? matchesChange(worktree, file, mode)
    : untrackedMode(repoRoot, file, stat) === mode;
}

function isSourceCopy(copy) {
  const { repoRoot, file, standardsRoot, source, mode } = copy;
  if (!source || !isRegularMode(mode) || !existsSync(path.join(repoRoot, ".git"))) return false;
  const destination = path.resolve(repoRoot, file);
  const original = path.resolve(standardsRoot, source);
  const stat = lstatOrNull(destination);
  if (!stat?.isFile() || !lstatOrNull(original)?.isFile()) return false;
  try {
    const bytes = readFileSync(original);
    return (
      stat.size === bytes.length &&
      bytes.equals(readFileSync(destination)) &&
      matchesGitCopy(copy, bytes, stat)
    );
  } catch {
    return false;
  }
}

function checkManagedFile({ target, ...copy }) {
  if (isSourceCopy(copy)) return [];
  const { file, source } = copy;
  return [
    makeGuardDiagnostic({
      rule: "managed-file-edit",
      file,
      message: `File '${file}' is sync-managed by ${EXPECTED_STANDARDS_REPO} for ${target} and must not be hand-edited.`,
      remediation: `Revert local edits and let the standards-sync PR deliver the change from ${EXPECTED_STANDARDS_REPO} (${source ?? "see distribution/sync-manifest.yml"}), or copy the merged source file byte for byte with its Git mode (git add --chmod=+x or --chmod=-x) if both changes must land together.`,
    }),
  ];
}

function resolveGitChangedFiles(repoRoot, effectiveBase, destPaths) {
  if (!existsSync(path.join(repoRoot, ".git"))) {
    throw new Error(
      "managed-files-guard requires a git repository when no file list is provided (pass --files-stdin or --file).",
    );
  }
  if (!effectiveBase) {
    throw new Error(
      "managed-files-guard could not resolve a git base ref (pass --base <ref> or --files-stdin).",
    );
  }
  if (effectiveBase.startsWith("-")) {
    throw new Error(`Invalid --base ref '${effectiveBase}': must not start with '-'.`);
  }
  const mergeBase = resolveMergeBase(repoRoot, "HEAD", effectiveBase, (error) => {
    throw new Error(
      `managed-files-guard failed to resolve merge-base against '${effectiveBase}': ${error.message}`,
    );
  });
  const compareRef = mergeBase || effectiveBase;
  try {
    const changed = new Set([
      ...diffPaths(repoRoot, compareRef),
      ...gitPaths(repoRoot, [...DIFF_PATHS, compareRef, "HEAD"], destPaths),
      ...gitPaths(repoRoot, ["diff", "--cached", ...DIFF_PATHS.slice(1), compareRef], destPaths),
    ]);
    return [...changed].sort((a, b) => a.localeCompare(b));
  } catch (error) {
    throw new Error(
      `managed-files-guard git diff against '${effectiveBase}' failed: ${error.message}`,
    );
  }
}

function findChanges({ repoRoot, files, baseRef, destPaths, env }) {
  const { base, problems } = findBase({ checkId: CHECK_ID, repoRoot, baseRef, env });
  if (Array.isArray(files)) {
    const needsBase = files.some((file) => destPaths.includes(file));
    return { base, problems: needsBase ? problems : [], changedFiles: files };
  }
  const isComparable = problems.length === 0;
  const changedFiles = isComparable ? resolveGitChangedFiles(repoRoot, base, destPaths) : [];
  return { base, problems, changedFiles };
}

function excludeInheritedFiles(repoRoot, candidates) {
  if (candidates.length === 0 || !existsSync(path.join(repoRoot, ".git"))) {
    return candidates;
  }
  try {
    const defaultBase = resolveBase({ repoRoot });
    if (!defaultBase.startsWith("origin/")) {
      return candidates;
    }
    const mergeBase = resolveMergeBase(repoRoot, "HEAD", `refs/remotes/${defaultBase}`);
    if (!mergeBase) {
      return candidates;
    }
    const files = candidates.map(({ file }) => file);
    const changed = new Set(diffPaths(repoRoot, mergeBase, files));
    const unchanged = files.filter((file) => !changed.has(file));
    if (unchanged.length === 0) {
      return candidates;
    }
    for (const entry of gitPaths(repoRoot, STATUS_PATHS, unchanged)) {
      changed.add(entry.slice(PORCELAIN_PREFIX_LENGTH));
    }
    return candidates.filter(({ file }) => changed.has(file));
  } catch {
    return candidates;
  }
}

function isStandardsLinkTouch(file) {
  return (
    file === AUTOMATION_FILE ||
    file === "AGENTS.md" ||
    file === "CLAUDE.md" ||
    file === "source-control.yaml" ||
    file.endsWith("/source-control.yaml")
  );
}

function checkAutomationStandardsLink(repoRoot) {
  const filePath = path.join(repoRoot, AUTOMATION_FILE);
  const stat = lstatOrNull(filePath);
  if (stat === null) {
    return { status: "absent", diagnostic: null, parsed: null };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return {
      status: "error",
      diagnostic: makeGuardDiagnostic({
        rule: "standards-link-invalid",
        file: AUTOMATION_FILE,
        message: `${AUTOMATION_FILE} is not a regular file, so this repository no longer names ${EXPECTED_STANDARDS_REPO}.`,
        remediation: `Restore ${AUTOMATION_FILE} as a regular JSON file setting conventions.standardsRepository to "${EXPECTED_STANDARDS_REPO}".`,
      }),
      parsed: null,
    };
  }
  let parsed;
  try {
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/u, "");
    parsed = JSON.parse(raw);
  } catch {
    return {
      status: "error",
      diagnostic: makeGuardDiagnostic({
        rule: "standards-link-invalid",
        file: AUTOMATION_FILE,
        message: `${AUTOMATION_FILE} is not valid JSON, so conventions.standardsRepository cannot be verified.`,
        remediation: `Fix JSON syntax in ${AUTOMATION_FILE} and keep conventions.standardsRepository set to "${EXPECTED_STANDARDS_REPO}".`,
      }),
      parsed: null,
    };
  }
  if (!isPlainObject(parsed)) {
    return {
      status: "error",
      diagnostic: makeGuardDiagnostic({
        rule: "standards-link-invalid",
        file: AUTOMATION_FILE,
        message: `${AUTOMATION_FILE} must be a JSON object.`,
        remediation: `Set conventions.standardsRepository to "${EXPECTED_STANDARDS_REPO}" in ${AUTOMATION_FILE}.`,
      }),
      parsed: null,
    };
  }
  if (!Object.hasOwn(parsed, "conventions")) {
    return { status: "absent", diagnostic: null, parsed };
  }
  if (!isPlainObject(parsed.conventions)) {
    return {
      status: "error",
      diagnostic: makeGuardDiagnostic({
        rule: "standards-link-invalid",
        file: AUTOMATION_FILE,
        message: `${AUTOMATION_FILE}#conventions must be a JSON object.`,
        remediation: `Set conventions.standardsRepository to "${EXPECTED_STANDARDS_REPO}" in ${AUTOMATION_FILE}.`,
      }),
      parsed: null,
    };
  }
  if (!Object.hasOwn(parsed.conventions, "standardsRepository")) {
    return { status: "absent", diagnostic: null, parsed };
  }
  const value = parsed.conventions.standardsRepository;
  if (value === EXPECTED_STANDARDS_REPO) {
    return { status: "match", diagnostic: null, parsed };
  }
  return {
    status: "error",
    diagnostic: makeGuardDiagnostic({
      rule: "standards-link-mismatch",
      file: AUTOMATION_FILE,
      message: `${AUTOMATION_FILE}#conventions.standardsRepository must be "${EXPECTED_STANDARDS_REPO}".`,
      remediation: `Set conventions.standardsRepository to "${EXPECTED_STANDARDS_REPO}" in ${AUTOMATION_FILE}, or remove this repository from distribution/sync-manifest.yml first.`,
    }),
    parsed,
  };
}

function resolvePhysicalPath(targetPath) {
  try {
    return realpathSync(targetPath).replaceAll("\\", "/");
  } catch {
    return null;
  }
}

function checkInstructionSymlinks(repoRoot) {
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const filePath = path.join(repoRoot, name);
    const stat = lstatOrNull(filePath);
    if (stat?.isSymbolicLink()) {
      const target = readlinkSync(filePath);
      if (!ALLOWED_INSTRUCTION_SYMLINK_RE.test(target)) {
        return makeGuardDiagnostic({
          rule: "standards-link-invalid",
          file: name,
          message: `${name} is a symbolic link to a file that this check does not follow, and that file can name another convention home.`,
          remediation: `Replace the ${name} symlink with a regular file (or a direct link between AGENTS.md and CLAUDE.md).`,
        });
      }
    }
  }
  return null;
}

function trimBom(line) {
  return line.replace(/^\uFEFF/u, "").trim();
}

function isPureAgentsShim(text) {
  let seen = false;
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = trimBom(rawLine);
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed !== "@AGENTS.md") {
      return false;
    }
    seen = true;
  }
  return seen;
}

function classifyRegionScan({ inRegion, regions, pointers, declined, token }) {
  if (inRegion) {
    return { state: "unterminated", token: "" };
  }
  if (regions === 0) {
    return { state: "none", token: "" };
  }
  if (declined && pointers > 0) {
    return { state: "mixed", token: "" };
  }
  if (declined) {
    return { state: "declined", token: "" };
  }
  if (pointers === 0) {
    return { state: "empty", token: "" };
  }
  return pointers === 1 ? { state: "one", token } : { state: "many", token: "" };
}

function scanConventionHomeLine(state, rawLine) {
  const line = rawLine.slice(0, CONVENTION_HOME_MAX_LINE);
  const trimmed = trimBom(line);
  if (trimmed === CONVENTION_HOME_BEGIN) {
    if (state.inRegion) {
      return false;
    }
    state.inRegion = true;
    state.regions += 1;
    return true;
  }
  if (trimmed === CONVENTION_HOME_END) {
    state.inRegion = false;
    return true;
  }
  if (!state.inRegion) {
    return true;
  }
  if (trimmed === "declined") {
    state.declined = true;
    return true;
  }
  const match = BACKTICK_TOKEN_RE.exec(line);
  if (match !== null) {
    state.pointers += 1;
    if (state.pointers === 1) {
      state.token = match[1];
    }
  }
  return true;
}

function scanConventionHomeRegion(text) {
  const state = { inRegion: false, regions: 0, pointers: 0, declined: false, token: "" };
  for (const rawLine of text.split(/\r?\n/u)) {
    if (!scanConventionHomeLine(state, rawLine)) {
      return { state: "nested", token: "" };
    }
  }
  return classifyRegionScan(state);
}

function isValidConventionHomeToken(rawToken) {
  if (
    rawToken.startsWith("/") ||
    rawToken.startsWith("~") ||
    rawToken.includes("\\") ||
    rawToken.includes(":")
  ) {
    return false;
  }
  const normalized = rawToken.replace(/\/+$/u, "");
  if (normalized.length === 0) {
    return false;
  }
  for (const segment of normalized.split("/")) {
    const bare = segment.replace(/\.+$/u, "").toLowerCase();
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      bare === ".git" ||
      !SAFE_HOME_SEGMENT_RE.test(segment)
    ) {
      return false;
    }
  }
  return true;
}

function isRealDirectoryUnderRoot(repoRoot, relativeDir) {
  const dirPath = path.join(repoRoot, relativeDir);
  const stat = lstatOrNull(dirPath);
  if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) {
    return false;
  }
  const rootPhys = resolvePhysicalPath(repoRoot);
  const dirPhys = resolvePhysicalPath(dirPath);
  return rootPhys !== null && dirPhys === `${rootPhys}/${relativeDir}`;
}

function readInstructionConventionHome(repoRoot) {
  const agentsPath = path.join(repoRoot, "AGENTS.md");
  const claudePath = path.join(repoRoot, "CLAUDE.md");
  const hasAgents = existsSync(agentsPath) && lstatOrNull(agentsPath) !== null;
  if (hasAgents) {
    const agentsResult = scanConventionHomeRegion(readFileSync(agentsPath, "utf8"));
    if (agentsResult.state !== "none") {
      return { ...agentsResult, file: "AGENTS.md" };
    }
  }
  const hasClaude = existsSync(claudePath) && lstatOrNull(claudePath) !== null;
  if (!hasClaude) {
    return { state: "none", token: "", file: DEFAULT_LINK_FILE };
  }
  if (hasAgents) {
    const agentsPhys = resolvePhysicalPath(agentsPath);
    const claudePhys = resolvePhysicalPath(claudePath);
    if (agentsPhys !== null && agentsPhys === claudePhys) {
      return { state: "none", token: "", file: DEFAULT_LINK_FILE };
    }
  }
  const claudeText = readFileSync(claudePath, "utf8");
  if (isPureAgentsShim(claudeText)) {
    return { state: "none", token: "", file: DEFAULT_LINK_FILE };
  }
  return { ...scanConventionHomeRegion(claudeText), file: "CLAUDE.md" };
}

function selectConventionHomeCandidate(repoRoot, automationParsed) {
  const conventions = automationParsed?.conventions;
  if (
    isPlainObject(conventions) &&
    Object.hasOwn(conventions, "home") &&
    conventions.home !== null
  ) {
    if (typeof conventions.home !== "string") {
      return { state: "invalid-type", token: "", file: AUTOMATION_FILE };
    }
    return { state: "one", token: conventions.home, file: AUTOMATION_FILE };
  }
  return readInstructionConventionHome(repoRoot);
}

function resolveLegacyConventionHome(repoRoot, automationParsed) {
  const candidate = selectConventionHomeCandidate(repoRoot, automationParsed);
  if (candidate.state === "none" || candidate.state === "empty" || candidate.state === "declined") {
    return { ok: true, home: DEFAULT_CONVENTION_HOME };
  }
  if (candidate.state !== "one") {
    return {
      ok: false,
      file: candidate.file,
      message: `The convention home declared in ${candidate.file} is invalid (${candidate.state}), so this repository no longer names ${EXPECTED_STANDARDS_REPO}.`,
    };
  }
  const homeDir = candidate.token.replace(/\/+$/u, "");
  if (
    !isValidConventionHomeToken(candidate.token) ||
    !isRealDirectoryUnderRoot(repoRoot, homeDir)
  ) {
    return {
      ok: false,
      file: candidate.file,
      message: `The convention home '${candidate.token}' named in ${candidate.file} is not a valid existing directory, so this repository no longer names ${EXPECTED_STANDARDS_REPO}.`,
    };
  }
  return { ok: true, home: homeDir };
}

function checkLegacyStandardsLinkFile(repoRoot, homeDir) {
  const relFile = `${homeDir}/${LINK_FILE_NAME}`;
  const filePath = path.join(repoRoot, relFile);
  const stat = lstatOrNull(filePath);
  if (
    !isRealDirectoryUnderRoot(repoRoot, homeDir) ||
    stat === null ||
    stat.isSymbolicLink() ||
    !stat.isFile()
  ) {
    return makeGuardDiagnostic({
      rule: "standards-link-missing",
      file: relFile,
      message: `${relFile} is missing (or not a regular file in a regular directory) and ${AUTOMATION_FILE}#conventions.standardsRepository does not name ${EXPECTED_STANDARDS_REPO}.`,
      remediation: `Set conventions.standardsRepository to "${EXPECTED_STANDARDS_REPO}" in ${AUTOMATION_FILE} or keep "standards_repository: ${EXPECTED_STANDARDS_REPO}" in ${relFile}.`,
    });
  }
  const text = readFileSync(filePath, "utf8");
  const keyMatches = text.match(STANDARDS_LINK_KEY_RE) ?? [];
  if (keyMatches.length !== 1 || !STANDARDS_LINK_EXACT_RE.test(text)) {
    return makeGuardDiagnostic({
      rule: "standards-link-missing",
      file: relFile,
      message: `${relFile} no longer names ${EXPECTED_STANDARDS_REPO} as its standards_repository.`,
      remediation: `Set conventions.standardsRepository to "${EXPECTED_STANDARDS_REPO}" in ${AUTOMATION_FILE} or keep "standards_repository: ${EXPECTED_STANDARDS_REPO}" once in ${relFile}.`,
    });
  }
  return null;
}

function checkStandardsLink(repoRoot, changedFiles) {
  if (!changedFiles.some(isStandardsLinkTouch)) {
    return [];
  }
  const symlinkDiagnostic = checkInstructionSymlinks(repoRoot);
  if (symlinkDiagnostic !== null) {
    return [symlinkDiagnostic];
  }
  const automationResult = checkAutomationStandardsLink(repoRoot);
  if (automationResult.status === "match") {
    return [];
  }
  if (automationResult.status === "error") {
    return [automationResult.diagnostic];
  }
  const resolvedHome = resolveLegacyConventionHome(repoRoot, automationResult.parsed);
  if (!resolvedHome.ok) {
    return [
      makeGuardDiagnostic({
        rule: "standards-link-missing",
        file: resolvedHome.file,
        message: resolvedHome.message,
        remediation: `Set conventions.standardsRepository to "${EXPECTED_STANDARDS_REPO}" in ${AUTOMATION_FILE}, or fix the convention-home pointer and keep "standards_repository: ${EXPECTED_STANDARDS_REPO}" in ${DEFAULT_LINK_FILE} and <conventionHome>/${LINK_FILE_NAME}.`,
      }),
    ];
  }
  const diagnostics = [];
  const defaultDiagnostic = checkLegacyStandardsLinkFile(repoRoot, DEFAULT_CONVENTION_HOME);
  if (defaultDiagnostic !== null) {
    diagnostics.push(defaultDiagnostic);
  }
  if (resolvedHome.home !== DEFAULT_CONVENTION_HOME) {
    const customDiagnostic = checkLegacyStandardsLinkFile(repoRoot, resolvedHome.home);
    if (customDiagnostic !== null) {
      diagnostics.push(customDiagnostic);
    }
  }
  return diagnostics;
}

async function checkOwnHookFile({ repoRoot, changedFiles, managedSet, standardsRoot }) {
  if (!changedFiles.includes(OWN_HOOK_FILE) || !managedSet.has(HOOK_FILE)) return [];
  if (!existsSync(path.join(repoRoot, OWN_HOOK_FILE))) return [];
  const { findProtectedJobSettings } = await import("./own-hook-file.mjs");
  return findProtectedJobSettings(repoRoot, OWN_HOOK_FILE, standardsRoot).map((setting) =>
    makeGuardDiagnostic({
      rule: "protected-hook-job",
      file: OWN_HOOK_FILE,
      message: `'${setting}' reaches a shared hook job that keeps secrets and other people's work safe, or the job that runs this check.`,
      remediation: `Remove that setting, or name only the other jobs that need it. If this repository needs it, record the reason in ${EXPECTED_STANDARDS_REPO} as distribution/ESCAPE-HATCHES.md describes. Not a fix: another setting with the same effect.`,
    }),
  );
}

export async function runManagedFilesGuard({
  repoRoot,
  files,
  baseRef = "",
  env = process.env,
  standardsRoot = STANDARDS_ROOT,
}) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  const index = loadDestPathsIndex(standardsRoot);
  if (index === null) {
    return [];
  }
  const target = resolveTargetRepository(repoRoot, env);
  if (!target) {
    return [];
  }
  const destPaths = lookupDestPaths(index, target);
  if (destPaths.length === 0) {
    return [];
  }
  const { base, problems, changedFiles } = findChanges({
    repoRoot,
    files,
    baseRef,
    destPaths,
    env,
  });
  if (changedFiles.length === 0) {
    return problems;
  }

  const managedSet = new Set(destPaths);
  const managesIssueTemplates = destPaths.some((entry) => entry.startsWith(ISSUE_TEMPLATE_PREFIX));
  const diagnostics = [];

  for (const file of changedFiles) {
    if (managedSet.has(file)) {
      const source = lookupSourcePath(index, target, file);
      const mode = index.sourceModes?.[source];
      diagnostics.push(
        ...checkManagedFile({ repoRoot, file, standardsRoot, source, mode, base, target }),
      );
      continue;
    }
    if (
      managesIssueTemplates &&
      file.startsWith(ISSUE_TEMPLATE_PREFIX) &&
      file !== ISSUE_TEMPLATE_CONFIG &&
      lstatOrNull(path.join(repoRoot, file)) !== null
    ) {
      diagnostics.push(
        makeGuardDiagnostic({
          rule: "foreign-issue-template",
          file,
          message: `File '${file}' is an unmanaged issue template in ${ISSUE_TEMPLATE_PREFIX} where ${EXPECTED_STANDARDS_REPO} manages issue templates for ${target}.`,
          remediation: `Delete '${file}' locally (only ${ISSUE_TEMPLATE_CONFIG} belongs to this repository), or add the template to components/issue-body-contract/contract.json in ${EXPECTED_STANDARDS_REPO}.`,
        }),
      );
    }
  }

  return [
    ...problems,
    ...excludeInheritedFiles(repoRoot, diagnostics),
    ...(await checkOwnHookFile({ repoRoot, changedFiles, managedSet, standardsRoot })),
    ...checkStandardsLink(repoRoot, changedFiles),
  ];
}
