import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { resolveDefaultBaseRef } from "./git-base.mjs";

const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../..");
const PREVIEW_MODULE_REL =
  "packages/automation-core/src/capabilities/pull-request-review/preview-merge-risk.ts";
const POLICY_MODULE_REL =
  "packages/automation-core/src/capabilities/merge-risk-policy/policy-matrix.ts";
const CI_WORKFLOWS_ENV_KEYS = ["PREFLIGHT_CI_WORKFLOWS_DIR", "CI_WORKFLOWS_DIR"];
const MAX_FILES_PER_RULE = 20;
const MAX_GIT_DIFF_BUFFER_BYTES = 16 * 1024 * 1024;
const GITDIR_PREFIX = "gitdir:";
const WORKTREE_GITDIR_RE = /^(.*)\/\.git\/worktrees\/[^/]+$/u;
const SIGNAL_REMEDIATIONS = new Map([
  [
    "security-path",
    "Document threat/security impact in the PR description (prevents Codex P1/security review loops) and expect merge-risk escalation or owner /release-hold.",
  ],
  [
    "billing",
    "Document cost/infrastructure impact in the PR description and expect merge-risk billing escalation (owner /release-hold if held).",
  ],
]);

const moduleCache = new Map();

class GitDiffError extends Error {
  constructor(message) {
    super(message);
    this.name = "GitDiffError";
  }
}

function makeAdvisoryDiagnostic({ rule, severity = "info", file, message, remediation }) {
  const safeSeverity = severity === "warning" ? "warning" : "info";
  const diagnostic = {
    checkId: "merge-risk",
    severity: safeSeverity,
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

function isRegularFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveWorktreeMainCheckout(dir) {
  const gitFile = path.join(dir, ".git");
  if (!isRegularFile(gitFile)) {
    return null;
  }
  try {
    const firstLine = readFileSync(gitFile, "utf8").split(/\r?\n/u, 1)[0]?.trim() ?? "";
    if (!firstLine.toLowerCase().startsWith(GITDIR_PREFIX)) {
      return null;
    }
    const rawGitDir = firstLine.slice(GITDIR_PREFIX.length).trim();
    if (rawGitDir.length === 0) {
      return null;
    }
    const absGitDir = path.resolve(dir, rawGitDir).replaceAll("\\", "/");
    const match = WORKTREE_GITDIR_RE.exec(absGitDir);
    return match?.[1] ? path.resolve(match[1]) : null;
  } catch {
    return null;
  }
}

function collectTrustedCiWorkflowsDirs({ standardsRoot }) {
  const candidates = [path.resolve(standardsRoot, "..", "ci-workflows")];
  const standardsMain = resolveWorktreeMainCheckout(standardsRoot);
  if (standardsMain) {
    candidates.push(path.resolve(standardsMain, "..", "ci-workflows"));
  }
  return candidates;
}

function probeCiWorkflowsDir(dir) {
  const resolved = path.resolve(dir);
  const previewModulePath = path.join(resolved, PREVIEW_MODULE_REL);
  if (!isRegularFile(previewModulePath)) {
    return null;
  }
  const policyModulePath = path.join(resolved, POLICY_MODULE_REL);
  return {
    available: true,
    ciWorkflowsDir: resolved,
    previewModulePath,
    policyModulePath: isRegularFile(policyModulePath) ? policyModulePath : null,
  };
}

function findConfiguredCiWorkflowsEnv(env) {
  for (const key of CI_WORKFLOWS_ENV_KEYS) {
    const raw = env?.[key];
    if (typeof raw === "string" && raw.trim().length > 0) {
      return { key, dir: raw.trim() };
    }
  }
  return null;
}

export function resolveCiWorkflowsModules({
  env = process.env,
  standardsRoot = STANDARDS_ROOT,
} = {}) {
  const configured = findConfiguredCiWorkflowsEnv(env);
  if (configured !== null) {
    if (!path.isAbsolute(configured.dir)) {
      return {
        available: false,
        reason: `Configured ${configured.key} must be an absolute path.`,
      };
    }
    const hit = probeCiWorkflowsDir(configured.dir);
    return (
      hit ?? {
        available: false,
        reason: `Configured ${configured.key} does not contain ${PREVIEW_MODULE_REL}.`,
      }
    );
  }

  const visited = new Set();
  for (const dir of collectTrustedCiWorkflowsDirs({ standardsRoot })) {
    const resolved = path.resolve(dir);
    if (visited.has(resolved)) {
      continue;
    }
    visited.add(resolved);
    const hit = probeCiWorkflowsDir(resolved);
    if (hit !== null) {
      return hit;
    }
  }

  return {
    available: false,
    reason: "Local melodic-software/ci-workflows checkout not found.",
  };
}

async function loadPolicyEvaluator(policyModulePath) {
  if (!policyModulePath) {
    return {
      evaluateMergeRiskPolicy: null,
      policyUnavailableReason: `${POLICY_MODULE_REL} is not present in ci-workflows checkout.`,
    };
  }
  try {
    const policyMod = await import(pathToFileURL(policyModulePath).href);
    if (typeof policyMod?.evaluateMergeRiskPolicy === "function") {
      return {
        evaluateMergeRiskPolicy: policyMod.evaluateMergeRiskPolicy,
        policyUnavailableReason: null,
      };
    }
    return {
      evaluateMergeRiskPolicy: null,
      policyUnavailableReason: `${POLICY_MODULE_REL} does not export evaluateMergeRiskPolicy.`,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      evaluateMergeRiskPolicy: null,
      policyUnavailableReason: `Failed to load ${POLICY_MODULE_REL}: ${detail}`,
    };
  }
}

async function loadCiWorkflowsClassifier(resolved) {
  const cacheKey = `${resolved.previewModulePath}\0${resolved.policyModulePath ?? ""}`;
  if (moduleCache.has(cacheKey)) {
    return moduleCache.get(cacheKey);
  }
  const [previewMod, policyLoad] = await Promise.all([
    import(pathToFileURL(resolved.previewModulePath).href),
    loadPolicyEvaluator(resolved.policyModulePath),
  ]);
  if (typeof previewMod.runPreviewMergeRisk !== "function") {
    throw new Error("preview-merge-risk.ts does not export runPreviewMergeRisk");
  }
  const engine = {
    runPreviewMergeRisk: previewMod.runPreviewMergeRisk,
    evaluateMergeRiskPolicy: policyLoad.evaluateMergeRiskPolicy,
    policyUnavailableReason: policyLoad.policyUnavailableReason,
  };
  moduleCache.set(cacheKey, engine);
  return engine;
}

function readGitDiffRawNumstat({ repoDir, baseRef, staged }) {
  const effectiveBase = String(baseRef ?? "").trim();
  if (!staged && effectiveBase.length === 0) {
    throw new GitDiffError("Could not resolve a default git base ref for merge-risk diff.");
  }
  if (!staged && effectiveBase.startsWith("-")) {
    throw new GitDiffError(`Invalid --base ref '${baseRef}': must not start with '-'.`);
  }
  const args = staged
    ? ["diff", "--cached", "--no-ext-diff", "-M", "--raw", "--numstat", "-z"]
    : [
        "diff",
        "--no-ext-diff",
        "-M",
        "--raw",
        "--numstat",
        "-z",
        "--end-of-options",
        `${effectiveBase}...HEAD`,
      ];
  const result = spawnSync("git", args, {
    cwd: repoDir,
    encoding: "utf8",
    maxBuffer: MAX_GIT_DIFF_BUFFER_BYTES,
  });
  if (result.error) {
    throw new GitDiffError(`git diff against '${effectiveBase}' failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr ?? "").trim() || `exit status ${String(result.status)}`;
    throw new GitDiffError(`git diff against '${effectiveBase}' failed: ${detail}`);
  }
  return result.stdout ?? "";
}

function createPreviewAdapters() {
  return {
    readGitDiffZ: readGitDiffRawNumstat,
    readTextFile(filePath) {
      if (!isRegularFile(filePath)) {
        return null;
      }
      return readFileSync(filePath, "utf8");
    },
    joinPath: (...segments) => path.join(...segments),
  };
}

function emitBoundedFileWarnings({ diagnostics, rule, files, message, remediation }) {
  const uniqueFiles = [...new Set(files)].sort((a, b) => a.localeCompare(b));
  const shown = uniqueFiles.slice(0, MAX_FILES_PER_RULE);
  for (const file of shown) {
    diagnostics.push(
      makeAdvisoryDiagnostic({
        rule,
        severity: "warning",
        file,
        message,
        remediation,
      }),
    );
  }
  if (uniqueFiles.length > MAX_FILES_PER_RULE) {
    diagnostics.push(
      makeAdvisoryDiagnostic({
        rule: `${rule}-overflow`,
        severity: "info",
        message: `${uniqueFiles.length - MAX_FILES_PER_RULE} additional file(s) also matched '${rule}' (showing first ${MAX_FILES_PER_RULE}).`,
        remediation,
      }),
    );
  }
}

function appendEscalatedSignalDiagnostics(diagnostics, previewResult) {
  if (!previewResult.mergeRiskEnabled) {
    return;
  }
  const escalateSet = new Set(previewResult.escalateOn ?? []);
  for (const signal of previewResult.assessment.signals ?? []) {
    if (!escalateSet.has(signal.id)) {
      continue;
    }
    const rule = `escalate-${signal.id}`;
    const message = `Matches merge-risk escalateOn rule '${signal.id}' (+${signal.weight}): ${signal.reason}.`;
    const remediation =
      SIGNAL_REMEDIATIONS.get(signal.id) ??
      `Review '${signal.id}' impact upfront and document rationale in the PR description.`;
    if (Array.isArray(signal.matchedPaths) && signal.matchedPaths.length > 0) {
      emitBoundedFileWarnings({
        diagnostics,
        rule,
        files: signal.matchedPaths,
        message,
        remediation,
      });
    } else {
      diagnostics.push(
        makeAdvisoryDiagnostic({
          rule,
          severity: "warning",
          message,
          remediation,
        }),
      );
    }
  }
}

function appendBlastRadiusDiagnostics(diagnostics, policyDecision) {
  const blastRadius = policyDecision?.blastRadius;
  if (!blastRadius) {
    return;
  }
  if (
    Array.isArray(blastRadius.matchedCriticalPaths) &&
    blastRadius.matchedCriticalPaths.length > 0
  ) {
    emitBoundedFileWarnings({
      diagnostics,
      rule: "blast-radius-irreversible-live-prod",
      files: blastRadius.matchedCriticalPaths,
      message:
        "Matches merge-risk blast-radius 'irreversible-live-prod': PR policy enters hold-critical regardless of deterministic score.",
      remediation:
        "Document threat/production rollback impact in the PR description and plan for owner /release-hold <40-char-head-sha> after CI and AI reviews pass.",
    });
  }
  if (
    Array.isArray(blastRadius.matchedTrustRootPaths) &&
    blastRadius.matchedTrustRootPaths.length > 0
  ) {
    emitBoundedFileWarnings({
      diagnostics,
      rule: "blast-radius-trust-root-control-plane",
      files: blastRadius.matchedTrustRootPaths,
      message:
        "Matches merge-risk blast-radius 'trust-root-control-plane': review policy/rubric edits require explicit human oversight.",
      remediation:
        "Document policy-change rationale in the PR description; trust-root review edits cannot self-approve unattended.",
    });
  }
}

function buildSummaryDiagnostic({ previewResult, policyDecision }) {
  const { assessment, willHold, mode } = previewResult;
  const policyHold = Boolean(policyDecision?.holdRequired);
  const policyTier = policyDecision?.tier ?? (willHold ? "hold" : "allow");
  const radius = policyDecision?.blastRadius?.radius ?? "unknown";
  const signals = (assessment.signals ?? []).map((signal) => `${signal.id}(+${signal.weight})`);
  const hasHold = willHold || policyHold;
  const shouldEmitSummary =
    hasHold ||
    signals.length > 0 ||
    policyTier === "allow-with-digest" ||
    policyTier === "hold-critical";
  if (!shouldEmitSummary) {
    return null;
  }

  const modeNote =
    mode === "files" ? "files-only preview; line-count and diff-hunk rules run in CI" : "git diff";
  const signalText = signals.length > 0 ? ` signals=[${signals.join(", ")}]` : "";
  const message =
    `merge-risk preview: tier=${assessment.tier} score=${assessment.score}/100 ` +
    `hold=${String(hasHold)} policy=${policyTier} blastRadius=${radius}${signalText} ` +
    `(${assessment.filesAnalyzed} file(s); ${modeNote}).`;
  const remediation = hasHold
    ? "Preview full diff/hunk policy with ci-workflows preview-merge-risk.ts; once CI and AI reviews pass, release authorized holds via /release-hold <40-char-head-sha>."
    : "Advisory only; no merge-risk hold predicted from changed file paths.";

  return makeAdvisoryDiagnostic({
    rule: "merge-risk-summary",
    severity: "info",
    message,
    remediation,
  });
}

export function formatMergeRiskDiagnostics({
  previewResult,
  policyDecision = null,
  policyUnavailableReason = null,
}) {
  if (
    !previewResult ||
    typeof previewResult !== "object" ||
    !previewResult.assessment ||
    typeof previewResult.assessment !== "object"
  ) {
    throw new Error("merge-risk engine returned an invalid preview result without assessment.");
  }

  const diagnostics = [];

  if (
    Array.isArray(previewResult.holdPathFloorMatches) &&
    previewResult.holdPathFloorMatches.length > 0
  ) {
    emitBoundedFileWarnings({
      diagnostics,
      rule: "hold-path-floor",
      files: previewResult.holdPathFloorMatches,
      message:
        "Matches HOLD_PATH_FLOOR: PR will enter deterministic merge-risk hold (needs-human) until released.",
      remediation:
        "Document security/change impact in the PR description and plan for owner /release-hold <40-char-head-sha> after CI and AI reviews pass.",
    });
  }

  appendEscalatedSignalDiagnostics(diagnostics, previewResult);
  if (previewResult.mergeRiskEnabled) {
    appendBlastRadiusDiagnostics(diagnostics, policyDecision);

    if (typeof policyUnavailableReason === "string" && policyUnavailableReason.length > 0) {
      diagnostics.push(
        makeAdvisoryDiagnostic({
          rule: "blast-radius-unavailable",
          severity: "info",
          message: `Blast-radius policy evaluation unavailable: ${policyUnavailableReason}`,
          remediation:
            "Update your local melodic-software/ci-workflows checkout so blast-radius hold-critical paths are evaluated alongside HOLD_PATH_FLOOR and escalateOn rules.",
        }),
      );
    }
  }

  const summary = buildSummaryDiagnostic({
    previewResult,
    policyDecision: previewResult.mergeRiskEnabled ? policyDecision : null,
  });
  if (summary !== null) {
    diagnostics.push(summary);
  }

  return diagnostics;
}

async function resolveActiveClassifier({ engine, env, standardsRoot }) {
  if (engine !== null) {
    return { ok: true, engine };
  }
  const resolved = resolveCiWorkflowsModules({ env, standardsRoot });
  if (!resolved.available) {
    return {
      ok: false,
      diagnostic: makeAdvisoryDiagnostic({
        rule: "ci-workflows-unavailable",
        severity: "info",
        message: `Skipped merge-risk: ${resolved.reason}`,
        remediation:
          "Clone melodic-software/ci-workflows alongside standards (ghq get melodic-software/ci-workflows) or set PREFLIGHT_CI_WORKFLOWS_DIR / CI_WORKFLOWS_DIR.",
      }),
    };
  }
  try {
    return { ok: true, engine: await loadCiWorkflowsClassifier(resolved) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      diagnostic: makeAdvisoryDiagnostic({
        rule: "ci-workflows-unavailable",
        severity: "info",
        message: `Skipped merge-risk: failed to load ci-workflows preview engine (${detail}).`,
        remediation:
          "Verify Node >= 24 and a clean melodic-software/ci-workflows checkout, or run preview-merge-risk.ts directly.",
      }),
    };
  }
}

function evaluatePolicySafely(activeEngine, previewResult) {
  if (!previewResult?.mergeRiskEnabled) {
    return { policyDecision: null, policyUnavailableReason: null };
  }
  if (typeof activeEngine.evaluateMergeRiskPolicy !== "function") {
    return {
      policyDecision: null,
      policyUnavailableReason: activeEngine.policyUnavailableReason ?? null,
    };
  }
  try {
    return {
      policyDecision: activeEngine.evaluateMergeRiskPolicy({
        actor: { isSameRepo: true, authorAssociation: "OWNER" },
        files: previewResult.changedFiles,
        deterministicAssessment: previewResult.assessment,
      }),
      policyUnavailableReason: null,
    };
  } catch (policyError) {
    const detail = policyError instanceof Error ? policyError.message : String(policyError);
    return {
      policyDecision: null,
      policyUnavailableReason: `Policy evaluator threw at runtime: ${detail}`,
    };
  }
}

export async function runMergeRisk({
  repoRoot,
  files,
  baseRef = "",
  env = process.env,
  engine = null,
  standardsRoot = STANDARDS_ROOT,
}) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  if (files === null && !existsSync(path.join(repoRoot, ".git"))) {
    return [
      makeAdvisoryDiagnostic({
        rule: "git-repository-required",
        severity: "info",
        message: "Skipped merge-risk: repository has no .git metadata and no file list was given.",
        remediation: "Pass changed files via --files-stdin or run inside a git working tree.",
      }),
    ];
  }

  const engineResult = await resolveActiveClassifier({ engine, env, standardsRoot });
  if (!engineResult.ok) {
    return [engineResult.diagnostic];
  }
  const activeEngine = engineResult.engine;

  try {
    const normalizedFiles = Array.isArray(files) ? files : [];
    const effectiveBaseRef =
      normalizedFiles.length > 0 ? undefined : baseRef || resolveDefaultBaseRef(repoRoot);
    const previewResult = activeEngine.runPreviewMergeRisk(
      {
        repoDir: repoRoot,
        files: normalizedFiles,
        baseRef: effectiveBaseRef,
        staged: false,
        json: true,
        failOnHold: false,
        help: false,
      },
      createPreviewAdapters(),
    );

    const { policyDecision, policyUnavailableReason } = evaluatePolicySafely(
      activeEngine,
      previewResult,
    );

    return formatMergeRiskDiagnostics({
      previewResult,
      policyDecision,
      policyUnavailableReason,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (error instanceof GitDiffError) {
      return [
        makeAdvisoryDiagnostic({
          rule: "git-diff-failed",
          severity: "info",
          message: `Skipped merge-risk: ${detail}`,
          remediation:
            "Pass changed files via --files-stdin or supply a valid --base <ref> commit.",
        }),
      ];
    }
    return [
      makeAdvisoryDiagnostic({
        rule: "merge-risk-engine-failed",
        severity: "info",
        message: `Skipped merge-risk: engine execution failed (${detail}).`,
        remediation:
          "Update your local melodic-software/ci-workflows checkout or run preview-merge-risk.ts directly to diagnose.",
      }),
    ];
  }
}
