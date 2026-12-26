import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  INDEX_RELATIVE_PATH,
  lookupDestPaths,
  readDestPathsIndex,
} from "../../distribution/dest-paths.mjs";
import { originRepository } from "../github-actions-conventions/origin-repository.mjs";
import { resolveDefaultBaseRef } from "./git-base.mjs";

const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../..");
const EXPECTED_STANDARDS_REPO = "melodic-software/standards";
const AUTOMATION_FILE = "automation.json";
const DEFAULT_LINK_FILE = "docs/conventions/source-control.yaml";
const ISSUE_TEMPLATE_PREFIX = ".github/ISSUE_TEMPLATE/";
const ISSUE_TEMPLATE_CONFIG = ".github/ISSUE_TEMPLATE/config.yml";
const STANDARDS_LINK_KEY_RE = /^["']?standards_repository["']?\s*:/gmu;
const STANDARDS_LINK_EXACT_RE =
  /^standards_repository: melodic-software\/standards(?:\s+#.*|\s*)$/mu;
const MAX_GIT_DIFF_BUFFER_BYTES = 16 * 1024 * 1024;

let cachedDefaultIndex = null;

function makeGuardDiagnostic({ rule, file, message, remediation }) {
  const diagnostic = {
    checkId: "managed-files-guard",
    severity: "error",
    message,
  };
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

function lstatOrNull(filePath) {
  try {
    return lstatSync(filePath);
  } catch {
    return null;
  }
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

function resolveGitChangedFiles(repoRoot, baseRef) {
  if (!existsSync(path.join(repoRoot, ".git"))) {
    throw new Error(
      "managed-files-guard requires a git repository when no file list is provided (pass --files-stdin or --file).",
    );
  }
  const explicitBase = String(baseRef ?? "").trim();
  const effectiveBase = explicitBase || resolveDefaultBaseRef(repoRoot);
  if (!effectiveBase) {
    throw new Error(
      "managed-files-guard could not resolve a git base ref (pass --base <ref> or --files-stdin).",
    );
  }
  if (effectiveBase.startsWith("-")) {
    throw new Error(`Invalid --base ref '${effectiveBase}': must not start with '-'.`);
  }
  const mergeBaseResult = spawnSync(
    "git",
    ["-C", repoRoot, "merge-base", "--", effectiveBase, "HEAD"],
    { encoding: "utf8" },
  );
  if (mergeBaseResult.error) {
    throw new Error(
      `managed-files-guard failed to resolve merge-base against '${effectiveBase}': ${mergeBaseResult.error.message}`,
    );
  }
  const compareRef =
    mergeBaseResult.status === 0 && mergeBaseResult.stdout.trim().length > 0
      ? mergeBaseResult.stdout.trim()
      : effectiveBase;
  const diffResult = spawnSync(
    "git",
    [
      "-C",
      repoRoot,
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      "--diff-filter=ACDMRTUXB",
      "--end-of-options",
      compareRef,
    ],
    { encoding: "utf8", maxBuffer: MAX_GIT_DIFF_BUFFER_BYTES },
  );
  if (diffResult.error) {
    throw new Error(
      `managed-files-guard failed to diff against '${effectiveBase}': ${diffResult.error.message}`,
    );
  }
  if (diffResult.status !== 0) {
    const detail = (diffResult.stderr ?? "").trim() || `exit status ${String(diffResult.status)}`;
    throw new Error(`managed-files-guard git diff against '${effectiveBase}' failed: ${detail}`);
  }
  if (!diffResult.stdout) {
    return [];
  }
  return [
    ...new Set(
      diffResult.stdout
        .split("\0")
        .filter((entry) => entry.length > 0)
        .map((entry) => entry.replaceAll("\\", "/")),
    ),
  ].sort((a, b) => a.localeCompare(b));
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
    return { status: "absent", diagnostic: null };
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
    };
  }
  if (!Object.hasOwn(parsed, "conventions")) {
    return { status: "absent", diagnostic: null };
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
    };
  }
  if (!Object.hasOwn(parsed.conventions, "standardsRepository")) {
    return { status: "absent", diagnostic: null };
  }
  const value = parsed.conventions.standardsRepository;
  if (value === EXPECTED_STANDARDS_REPO) {
    return { status: "match", diagnostic: null };
  }
  return {
    status: "error",
    diagnostic: makeGuardDiagnostic({
      rule: "standards-link-mismatch",
      file: AUTOMATION_FILE,
      message: `${AUTOMATION_FILE}#conventions.standardsRepository must be "${EXPECTED_STANDARDS_REPO}".`,
      remediation: `Set conventions.standardsRepository to "${EXPECTED_STANDARDS_REPO}" in ${AUTOMATION_FILE}, or remove this repository from distribution/sync-manifest.yml first.`,
    }),
  };
}

function checkLegacyStandardsLink(repoRoot) {
  const filePath = path.join(repoRoot, DEFAULT_LINK_FILE);
  const stat = lstatOrNull(filePath);
  if (stat === null || stat.isSymbolicLink() || !stat.isFile()) {
    return makeGuardDiagnostic({
      rule: "standards-link-missing",
      file: DEFAULT_LINK_FILE,
      message: `${DEFAULT_LINK_FILE} is missing and ${AUTOMATION_FILE}#conventions.standardsRepository does not name ${EXPECTED_STANDARDS_REPO}.`,
      remediation: `Set conventions.standardsRepository to "${EXPECTED_STANDARDS_REPO}" in ${AUTOMATION_FILE} or keep "standards_repository: ${EXPECTED_STANDARDS_REPO}" in ${DEFAULT_LINK_FILE}.`,
    });
  }
  const text = readFileSync(filePath, "utf8");
  const keyMatches = text.match(STANDARDS_LINK_KEY_RE) ?? [];
  if (keyMatches.length !== 1 || !STANDARDS_LINK_EXACT_RE.test(text)) {
    return makeGuardDiagnostic({
      rule: "standards-link-missing",
      file: DEFAULT_LINK_FILE,
      message: `${DEFAULT_LINK_FILE} no longer names ${EXPECTED_STANDARDS_REPO} as its standards_repository.`,
      remediation: `Set conventions.standardsRepository to "${EXPECTED_STANDARDS_REPO}" in ${AUTOMATION_FILE} or keep "standards_repository: ${EXPECTED_STANDARDS_REPO}" once in ${DEFAULT_LINK_FILE}.`,
    });
  }
  return null;
}

function checkStandardsLink(repoRoot, changedFiles) {
  if (!changedFiles.some(isStandardsLinkTouch)) {
    return [];
  }
  const automationResult = checkAutomationStandardsLink(repoRoot);
  if (automationResult.status === "match") {
    return [];
  }
  if (automationResult.status === "error") {
    return [automationResult.diagnostic];
  }
  const legacyDiagnostic = checkLegacyStandardsLink(repoRoot);
  return legacyDiagnostic ? [legacyDiagnostic] : [];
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
  const changedFiles = Array.isArray(files) ? files : resolveGitChangedFiles(repoRoot, baseRef);
  if (changedFiles.length === 0) {
    return [];
  }

  const managedSet = new Set(destPaths);
  const managesIssueForms = destPaths.some((entry) => entry.startsWith(ISSUE_TEMPLATE_PREFIX));
  const diagnostics = [];

  for (const file of changedFiles) {
    if (managedSet.has(file)) {
      diagnostics.push(
        makeGuardDiagnostic({
          rule: "managed-file-edit",
          file,
          message: `File '${file}' is sync-managed by ${EXPECTED_STANDARDS_REPO} for ${target} and must not be hand-edited.`,
          remediation: `Revert local edits to '${file}' and apply the change in ${EXPECTED_STANDARDS_REPO} (see distribution/sync-manifest.yml); the standards-sync PR delivers it.`,
        }),
      );
      continue;
    }
    if (
      managesIssueForms &&
      file.startsWith(ISSUE_TEMPLATE_PREFIX) &&
      file !== ISSUE_TEMPLATE_CONFIG &&
      lstatOrNull(path.join(repoRoot, file)) !== null
    ) {
      diagnostics.push(
        makeGuardDiagnostic({
          rule: "foreign-issue-template",
          file,
          message: `File '${file}' is an unmanaged issue form in ${ISSUE_TEMPLATE_PREFIX} where ${EXPECTED_STANDARDS_REPO} manages issue forms for ${target}.`,
          remediation: `Delete '${file}' locally (only ${ISSUE_TEMPLATE_CONFIG} belongs to this repository), or add the form to components/issue-body-contract/forms in ${EXPECTED_STANDARDS_REPO}.`,
        }),
      );
    }
  }

  diagnostics.push(...checkStandardsLink(repoRoot, changedFiles));
  return diagnostics;
}
