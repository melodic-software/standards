#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  escapeWorkflowData,
  escapeWorkflowProperty,
  parseWorkflowDocument,
} from "../github-actions-conventions/workflow-yaml.mjs";

export const LOCKFILE_VERSION = "v0.0.3";
export const DEFAULT_LOCKFILE_PATH = ".github/workflows/actions.lock";
export const SHA_REF = /^[0-9a-f]{40}$/u;

const WORKFLOW_KEY_PATTERN = /^\.github\/workflows\/[^/]+\.ya?ml$/u;
const SHA1_COMMIT = /^sha1-[0-9a-f]{40}$/u;
const YAML_SUBSET_HINT =
  "the offline parser supports YAML 1.2 anchors and aliases with a single leading '---', but rejects YAML 1.1 merge keys, explicit tags, and multi-document markers";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseYamlFile(filePath) {
  return parseWorkflowDocument(fs.readFileSync(filePath, "utf8"));
}

export function normalizeActionKey(uses) {
  const at = uses.lastIndexOf("@");
  if (at <= 0 || at === uses.length - 1) {
    throw new Error(`external uses ref is missing '@ref': ${uses}`);
  }
  const target = uses.slice(0, at);
  const ref = uses.slice(at + 1);
  const segments = target.split("/");
  if (segments.length < 2 || !segments[0] || !segments[1]) {
    throw new Error(`external uses ref is not owner/repo[@ref]: ${uses}`);
  }
  return {
    key: `${segments[0]}/${segments[1]}@${ref}`,
    repo: `${segments[0]}/${segments[1]}`,
    ref,
  };
}

export function flattenSteps(steps) {
  if (!Array.isArray(steps)) {
    return [];
  }
  const flat = [];
  for (const step of steps) {
    if (!step || typeof step !== "object") {
      continue;
    }
    if (Array.isArray(step.parallel)) {
      flat.push(...flattenSteps(step.parallel));
    } else {
      flat.push(step);
    }
  }
  return flat;
}

function resolveSelfActionFile(repoRoot, relativeDir, { allowActionYaml = true } = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const candidateDir = path.resolve(resolvedRoot, relativeDir);
  if (candidateDir !== resolvedRoot && !candidateDir.startsWith(`${resolvedRoot}${path.sep}`)) {
    return {
      error: `self-repo action escapes repository root: $/${relativeDir}`,
    };
  }
  const filenames = allowActionYaml ? ["action.yml", "action.yaml"] : ["action.yml"];
  for (const filename of filenames) {
    const file = path.join(candidateDir, filename);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      return { file };
    }
  }
  return { error: `self-repo action not found: $/${relativeDir}` };
}

function collectSelfRepoAction(uses, context) {
  const relative = uses.slice(2).replace(/\/+$/u, "");
  if (context.visitedComposites.has(relative)) {
    return;
  }
  context.visitedComposites.add(relative);
  const resolved = resolveSelfActionFile(context.repoRoot, relative, {
    allowActionYaml: context.allowActionYaml,
  });
  if (resolved.error) {
    context.findings.push({ file: context.sourceFile, message: resolved.error });
    return;
  }
  const relativeActionFile = path
    .relative(context.repoRoot, resolved.file)
    .replaceAll(path.sep, "/");
  let composite;
  try {
    composite = parseYamlFile(resolved.file);
  } catch (error) {
    context.findings.push({
      file: relativeActionFile,
      message: `composite action referenced by ${context.sourceFile} could not be parsed: ${error.message} (${YAML_SUBSET_HINT})`,
    });
    return;
  }
  collectExternalActions(composite?.runs?.steps, {
    ...context,
    sourceFile: relativeActionFile,
  });
}

function collectSingleStepAction(step, context) {
  if (!Object.hasOwn(step, "uses")) {
    return;
  }
  if (typeof step.uses !== "string" || step.uses.trim() === "") {
    context.findings.push({
      file: context.sourceFile,
      message: "step has a blank or non-string 'uses:' value",
    });
    return;
  }
  const uses = step.uses.trim();
  if (uses.startsWith("$/")) {
    collectSelfRepoAction(uses, context);
    return;
  }
  if (uses.startsWith("./")) {
    if (!context.allowLocalActions) {
      context.findings.push({
        file: context.sourceFile,
        message: `local action ref must use '$/...' instead of './...': ${uses}`,
      });
    }
    return;
  }
  if (uses.startsWith("docker://")) {
    return;
  }
  try {
    context.refs.add(normalizeActionKey(uses).key);
  } catch (error) {
    context.findings.push({ file: context.sourceFile, message: error.message });
  }
}

export function collectExternalActions(
  steps,
  {
    repoRoot,
    sourceFile,
    allowLocalActions = true,
    allowActionYaml = true,
    refs = new Set(),
    visitedComposites = new Set(),
    findings = [],
  },
) {
  const context = {
    repoRoot,
    sourceFile,
    allowLocalActions,
    allowActionYaml,
    refs,
    visitedComposites,
    findings,
  };
  for (const step of flattenSteps(steps)) {
    collectSingleStepAction(step, context);
  }
  return refs;
}

function collectWorkflowActions(workflow, options) {
  const refs = new Set();
  const visitedComposites = new Set();
  for (const job of Object.values(workflow?.jobs ?? {})) {
    if (!isPlainObject(job) || typeof job.uses === "string") {
      continue;
    }
    collectExternalActions(job.steps, { ...options, refs, visitedComposites });
  }
  return refs;
}

export function listWorkflowFiles(repoRoot) {
  const workflowsDir = path.join(repoRoot, ".github", "workflows");
  if (!fs.existsSync(workflowsDir)) {
    return [];
  }
  return fs
    .readdirSync(workflowsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/u.test(entry.name))
    .map((entry) => `.github/workflows/${entry.name}`)
    .sort((a, b) => a.localeCompare(b));
}

export function listEligibleWorkflows(repoRoot, { allowLocalActions = true, findings = [] } = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const eligible = [];
  for (const workflowPath of listWorkflowFiles(resolvedRoot)) {
    let workflow;
    try {
      workflow = parseYamlFile(path.join(resolvedRoot, workflowPath));
    } catch (error) {
      findings.push({
        file: workflowPath,
        message: `workflow could not be parsed while checking actions.lock eligibility: ${error.message} (${YAML_SUBSET_HINT})`,
      });
      continue;
    }
    const refs = collectWorkflowActions(workflow, {
      repoRoot: resolvedRoot,
      sourceFile: workflowPath,
      allowLocalActions,
      allowActionYaml: true,
      findings: [],
    });
    if (refs.size > 0) {
      eligible.push(workflowPath);
    }
  }
  return eligible;
}

function validateDependencyMetadata(depKey, record, lockfilePath, findings) {
  const commit = String(record.commit ?? "");
  if (!SHA1_COMMIT.test(commit)) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock entry '${depKey}' must record a sha1-<40-hex> commit (got '${commit}').`,
    });
  }
  if (!Number.isInteger(record.owner_id) || record.owner_id <= 0) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock entry '${depKey}' must record a positive integer owner_id.`,
    });
  }
  if (!Number.isInteger(record.repo_id) || record.repo_id <= 0) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock entry '${depKey}' must record a positive integer repo_id.`,
    });
  }
  try {
    const normalized = normalizeActionKey(depKey);
    if (normalized.key !== depKey) {
      findings.push({
        file: lockfilePath,
        message: `actions.lock dependency key '${depKey}' must be normalized to '${normalized.key}'.`,
      });
    }
    if (SHA_REF.test(normalized.ref) && commit !== `sha1-${normalized.ref}`) {
      findings.push({
        file: lockfilePath,
        message: `actions.lock commit for '${depKey}' (${commit}) does not match its pinned SHA (sha1-${normalized.ref}); run 'gh actions-lock --no-narrow --no-interactive' to update.`,
      });
    }
  } catch (error) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock dependency key '${depKey}' is invalid: ${error.message}`,
    });
  }
}

function enqueueTransitiveUses({ depKey, uses, lockfilePath, findings, reachableDeps, queue }) {
  if (uses === undefined) {
    return;
  }
  if (!Array.isArray(uses)) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock entry '${depKey}' has a non-list 'uses' field.`,
    });
    return;
  }
  for (const transitive of uses) {
    if (typeof transitive !== "string" || transitive.trim() === "") {
      findings.push({
        file: lockfilePath,
        message: `actions.lock entry '${depKey}' contains a non-string transitive 'uses' ref.`,
      });
      continue;
    }
    if (!reachableDeps.has(transitive)) {
      reachableDeps.add(transitive);
      queue.push(transitive);
    }
  }
}

function validateDependencyEntry({ depKey, record, lockfilePath, findings, reachableDeps, queue }) {
  if (!isPlainObject(record)) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock references '${depKey}' without a dependencies entry; run 'gh actions-lock --no-narrow --no-interactive' to update.`,
    });
    return;
  }
  validateDependencyMetadata(depKey, record, lockfilePath, findings);
  enqueueTransitiveUses({
    depKey,
    uses: record.uses,
    lockfilePath,
    findings,
    reachableDeps,
    queue,
  });
}

function buildUncheckedResult(status, lockfilePath, findings, lockfile = null) {
  return {
    status,
    lockfilePath,
    checkedWorkflows: 0,
    checkedDependencies: 0,
    findings,
    lockfile,
  };
}

function handleMissingLockfile({ resolvedRoot, lockfilePath, requireLockfile, allowLocalActions }) {
  const findings = [];
  if (!requireLockfile) {
    return buildUncheckedResult("skipped", lockfilePath, findings);
  }
  if (requireLockfile === "when-eligible") {
    const eligible = listEligibleWorkflows(resolvedRoot, { allowLocalActions, findings });
    if (eligible.length === 0 && findings.length === 0) {
      return buildUncheckedResult("skipped", lockfilePath, findings);
    }
    if (eligible.length > 0) {
      findings.push({
        file: lockfilePath,
        message: `${lockfilePath} is missing despite ${eligible.length} eligible workflow(s) (${eligible.join(", ")}); run 'gh actions-lock --no-narrow --no-interactive' to generate it.`,
      });
    }
    return buildUncheckedResult("failed", lockfilePath, findings);
  }
  findings.push({
    file: lockfilePath,
    message: `${lockfilePath} is missing; run 'gh actions-lock --no-narrow --no-interactive' to generate it.`,
  });
  return buildUncheckedResult("failed", lockfilePath, findings);
}

function loadAndValidateLockfile(fullLockfilePath, lockfilePath, findings) {
  let lockfile;
  try {
    lockfile = parseYamlFile(fullLockfilePath);
  } catch (error) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock could not be parsed: ${error.message} (${YAML_SUBSET_HINT})`,
    });
    return null;
  }
  if (!isPlainObject(lockfile)) {
    findings.push({
      file: lockfilePath,
      message: "actions.lock top level must be a YAML mapping.",
    });
    return null;
  }
  if (lockfile.version !== LOCKFILE_VERSION) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock version must be '${LOCKFILE_VERSION}' (got '${String(lockfile.version ?? "")}').`,
    });
  }
  if (!isPlainObject(lockfile.workflows)) {
    findings.push({
      file: lockfilePath,
      message: "actions.lock must contain a workflows mapping.",
    });
  }
  if (!isPlainObject(lockfile.dependencies)) {
    findings.push({
      file: lockfilePath,
      message: "actions.lock must contain a dependencies mapping.",
    });
  }
  return lockfile;
}

function parseActualWorkflowRefs({
  workflowPath,
  actualList,
  lockfilePath,
  findings,
  reachableDeps,
}) {
  if (!Array.isArray(actualList)) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock entry for '${workflowPath}' must be a list of action refs.`,
    });
    return null;
  }
  const actualSet = new Set();
  let listMalformed = false;
  for (const item of actualList) {
    if (typeof item !== "string" || item.trim() === "") {
      findings.push({
        file: lockfilePath,
        message: `actions.lock entry for '${workflowPath}' contains a non-string action ref.`,
      });
      listMalformed = true;
      continue;
    }
    if (actualSet.has(item)) {
      findings.push({
        file: lockfilePath,
        message: `actions.lock entry for '${workflowPath}' lists duplicate ref '${item}'.`,
      });
    }
    actualSet.add(item);
    reachableDeps.add(item);
  }
  return listMalformed ? null : actualSet;
}

function reportRefDiff({ workflowPath, lockfilePath, expected, actualSet, findings }) {
  const missing = [...expected]
    .filter((dep) => !actualSet.has(dep))
    .sort((a, b) => a.localeCompare(b));
  const extra = [...actualSet]
    .filter((dep) => !expected.has(dep))
    .sort((a, b) => a.localeCompare(b));
  if (missing.length > 0) {
    findings.push({
      file: workflowPath,
      message: `${lockfilePath} is missing action ref(s) used by ${workflowPath}: ${missing.join(", ")}; run 'gh actions-lock --no-narrow --no-interactive' to update.`,
    });
  }
  if (extra.length > 0) {
    findings.push({
      file: workflowPath,
      message: `${lockfilePath} lists stale action ref(s) no longer used by ${workflowPath}: ${extra.join(", ")}; run 'gh actions-lock --no-narrow --no-interactive' to update.`,
    });
  }
}

function verifyOnboardedWorkflow({
  workflowPath,
  lockfile,
  lockfilePath,
  resolvedRoot,
  diskSet,
  allowLocalActions,
  requireAllWorkflows,
  reachableDeps,
  findings,
}) {
  if (!WORKFLOW_KEY_PATTERN.test(workflowPath)) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock workflow key '${workflowPath}' is not a valid '.github/workflows/<name>.yml' path.`,
    });
    return false;
  }
  if (!diskSet.has(workflowPath)) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock lists '${workflowPath}', which does not exist on disk; run 'gh actions-lock --no-narrow --no-interactive' to refresh.`,
    });
    return false;
  }
  let workflow;
  try {
    workflow = parseYamlFile(path.join(resolvedRoot, workflowPath));
  } catch (error) {
    findings.push({
      file: workflowPath,
      message: `onboarded workflow could not be parsed: ${error.message} (${YAML_SUBSET_HINT})`,
    });
    return false;
  }
  const expected = collectWorkflowActions(workflow, {
    repoRoot: resolvedRoot,
    sourceFile: workflowPath,
    allowLocalActions,
    allowActionYaml: !requireAllWorkflows,
    findings,
  });
  const actualSet = parseActualWorkflowRefs({
    workflowPath,
    actualList: lockfile.workflows[workflowPath],
    lockfilePath,
    findings,
    reachableDeps,
  });
  if (actualSet !== null) {
    reportRefDiff({ workflowPath, lockfilePath, expected, actualSet, findings });
  }
  return true;
}

function verifyDependenciesGraph({ lockfile, lockfilePath, reachableDeps, findings }) {
  const queue = [...reachableDeps];
  const validatedDeps = new Set();
  while (queue.length > 0) {
    const depKey = queue.pop();
    if (validatedDeps.has(depKey)) {
      continue;
    }
    validatedDeps.add(depKey);
    validateDependencyEntry({
      depKey,
      record: lockfile.dependencies[depKey],
      lockfilePath,
      findings,
      reachableDeps,
      queue,
    });
  }
  const orphans = Object.keys(lockfile.dependencies)
    .filter((dep) => !reachableDeps.has(dep))
    .sort((a, b) => a.localeCompare(b));
  if (orphans.length > 0) {
    findings.push({
      file: lockfilePath,
      message: `actions.lock contains orphaned dependencies not referenced by any onboarded workflow: ${orphans.join(", ")}; run 'gh actions-lock --no-narrow --no-interactive' to prune.`,
    });
  }
  return validatedDeps.size;
}

export function verifyActionsLock({
  repoRoot,
  lockfilePath = DEFAULT_LOCKFILE_PATH,
  requireAllWorkflows = false,
  allowLocalActions = true,
  requireLockfile = false,
}) {
  const resolvedRoot = path.resolve(repoRoot);
  const fullLockfilePath = path.resolve(resolvedRoot, lockfilePath);
  if (!fs.existsSync(fullLockfilePath)) {
    return handleMissingLockfile({
      resolvedRoot,
      lockfilePath,
      requireLockfile,
      allowLocalActions,
    });
  }

  const findings = [];
  const lockfile = loadAndValidateLockfile(fullLockfilePath, lockfilePath, findings);
  if (lockfile === null || findings.length > 0) {
    return buildUncheckedResult("failed", lockfilePath, findings, lockfile);
  }

  const diskWorkflows = listWorkflowFiles(resolvedRoot);
  const diskSet = new Set(diskWorkflows);
  const lockedWorkflows = Object.keys(lockfile.workflows).sort((a, b) => a.localeCompare(b));
  const lockedSet = new Set(lockedWorkflows);

  if (requireAllWorkflows) {
    for (const workflowPath of diskWorkflows) {
      if (!lockedSet.has(workflowPath)) {
        findings.push({
          file: workflowPath,
          message: `${workflowPath} is missing from ${lockfilePath}; run 'gh actions-lock --no-narrow --no-interactive' to onboard it.`,
        });
      }
    }
  }

  const reachableDeps = new Set();
  let checkedWorkflows = 0;
  for (const workflowPath of lockedWorkflows) {
    const checked = verifyOnboardedWorkflow({
      workflowPath,
      lockfile,
      lockfilePath,
      resolvedRoot,
      diskSet,
      allowLocalActions,
      requireAllWorkflows,
      reachableDeps,
      findings,
    });
    if (checked) {
      checkedWorkflows += 1;
    }
  }

  const checkedDependencies = verifyDependenciesGraph({
    lockfile,
    lockfilePath,
    reachableDeps,
    findings,
  });

  return {
    status: findings.length === 0 ? "ok" : "failed",
    lockfilePath,
    checkedWorkflows,
    checkedDependencies,
    findings,
    lockfile,
  };
}

export function formatErrorAnnotation({ file, message }) {
  return `::error file=${escapeWorkflowProperty(file)}::${escapeWorkflowData(message)}`;
}

function parseBooleanSetting(raw, name, defaultValue) {
  if (raw === undefined || raw === "") {
    return defaultValue;
  }
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  throw new Error(`${name} must be 'true' or 'false' (got '${raw}')`);
}

function parseRequireLockfileSetting(raw, name, defaultValue) {
  if (raw === undefined || raw === "") {
    return defaultValue;
  }
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  if (raw === "when-eligible") {
    return "when-eligible";
  }
  throw new Error(`${name} must be 'true', 'false', or 'when-eligible' (got '${raw}')`);
}

function firstNonEmpty(primary, fallback) {
  if (typeof primary === "string" && primary.trim() !== "") {
    return primary;
  }
  return fallback;
}

export function parseCliOptions(argv, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      "disallow-local-actions": { default: false, type: "boolean" },
      json: { default: false, type: "boolean" },
      lockfile: { type: "string" },
      "require-all-workflows": { default: false, type: "boolean" },
      "require-lockfile": { default: false, type: "boolean" },
      "require-lockfile-when-eligible": { default: false, type: "boolean" },
      root: { type: "string" },
    },
    strict: true,
  });

  let requireLockfile = parseRequireLockfileSetting(
    firstNonEmpty(env["INPUT_REQUIRE-LOCKFILE"], env.REQUIRE_LOCKFILE),
    "REQUIRE_LOCKFILE",
    false,
  );
  if (values["require-lockfile"]) {
    requireLockfile = true;
  } else if (values["require-lockfile-when-eligible"]) {
    requireLockfile = "when-eligible";
  }

  return {
    repoRoot: values.root ?? (firstNonEmpty(env.INPUT_ROOT, env.VERIFY_ROOT) || process.cwd()),
    lockfilePath:
      values.lockfile ??
      (firstNonEmpty(env.INPUT_LOCKFILE, env.LOCKFILE_PATH) || DEFAULT_LOCKFILE_PATH),
    requireAllWorkflows:
      values["require-all-workflows"] ||
      parseBooleanSetting(
        firstNonEmpty(env["INPUT_REQUIRE-ALL-WORKFLOWS"], env.REQUIRE_ALL_WORKFLOWS),
        "REQUIRE_ALL_WORKFLOWS",
        false,
      ),
    allowLocalActions: values["disallow-local-actions"]
      ? false
      : parseBooleanSetting(
          firstNonEmpty(env["INPUT_ALLOW-LOCAL-ACTIONS"], env.ALLOW_LOCAL_ACTIONS),
          "ALLOW_LOCAL_ACTIONS",
          true,
        ),
    requireLockfile,
    json: values.json,
  };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  let options;
  try {
    options = parseCliOptions(argv, env);
  } catch (error) {
    process.stdout.write(`::error::verify-actions-lock: ${escapeWorkflowData(error.message)}\n`);
    return 2;
  }

  const result = verifyActionsLock(options);
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: result.status !== "failed",
          status: result.status,
          lockfilePath: result.lockfilePath,
          checkedWorkflows: result.checkedWorkflows,
          checkedDependencies: result.checkedDependencies,
          findings: result.findings,
        },
        null,
        2,
      )}\n`,
    );
    return result.status === "failed" ? 1 : 0;
  }

  if (result.status === "skipped") {
    process.stdout.write(`actions.lock verification skipped: ${result.lockfilePath} not found.\n`);
    return 0;
  }

  for (const finding of result.findings) {
    process.stdout.write(`${formatErrorAnnotation(finding)}\n`);
  }

  if (result.status === "failed") {
    process.stdout.write(
      `actions.lock verification failed with ${result.findings.length} finding(s) across ${result.checkedWorkflows} onboarded workflow(s).\n`,
    );
    return 1;
  }

  process.stdout.write(
    `actions.lock verified: ${result.checkedWorkflows} onboarded workflow(s), ${result.checkedDependencies} dependency(ies).\n`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
