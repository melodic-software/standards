import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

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

function collectCandidateCiWorkflowsDirs({ repoRoot, standardsRoot }) {
  const candidates = [repoRoot, path.resolve(repoRoot, "..", "ci-workflows")];
  const repoMain = resolveWorktreeMainCheckout(repoRoot);
  if (repoMain) {
    candidates.push(repoMain, path.resolve(repoMain, "..", "ci-workflows"));
  }
  candidates.push(path.resolve(standardsRoot, "..", "ci-workflows"));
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
  repoRoot,
  env = process.env,
  standardsRoot = STANDARDS_ROOT,
}) {
  const configured = findConfiguredCiWorkflowsEnv(env);
  if (configured !== null) {
    const hit = probeCiWorkflowsDir(configured.dir);
    return (
      hit ?? {
        available: false,
        reason: `Configured ${configured.key} does not contain ${PREVIEW_MODULE_REL}.`,
      }
    );
  }

  const visited = new Set();
  for (const dir of collectCandidateCiWorkflowsDirs({ repoRoot, standardsRoot })) {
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

async function loadCiWorkflowsEngine(resolved) {
  const cacheKey = `${resolved.previewModulePath}\0${resolved.policyModulePath ?? ""}`;
  if (moduleCache.has(cacheKey)) {
    return moduleCache.get(cacheKey);
  }
  const [previewMod, policyMod] = await Promise.all([
    import(pathToFileURL(resolved.previewModulePath).href),
    resolved.policyModulePath
      ? import(pathToFileURL(resolved.policyModulePath).href).catch(() => null)
      : Promise.resolve(null),
  ]);
  if (typeof previewMod.runPreviewMergeRisk !== "function") {
    throw new Error("preview-merge-risk.ts does not export runPreviewMergeRisk");
  }
  const evaluateMergeRiskPolicy =
    typeof policyMod?.evaluateMergeRiskPolicy === "function"
      ? policyMod.evaluateMergeRiskPolicy
      : null;
  const engine = {
    runPreviewMergeRisk: previewMod.runPreviewMergeRisk,
    evaluateMergeRiskPolicy,
  };
  moduleCache.set(cacheKey, engine);
  return engine;
}

function readGitDiffRawNumstat({ repoDir, baseRef, staged }) {
  const effectiveBase = String(baseRef ?? "origin/main").trim() || "origin/main";
  if (!staged && effectiveBase.startsWith("-")) {
    throw new Error(`Invalid --base ref '${baseRef}': must not start with '-'.`);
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
  if (result.status !== 0) {
    return "";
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

export function formatMergeRiskDiagnostics({ previewResult, policyDecision = null }) {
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
  appendBlastRadiusDiagnostics(diagnostics, policyDecision);

  const summary = buildSummaryDiagnostic({ previewResult, policyDecision });
  if (summary !== null) {
    diagnostics.push(summary);
  }

  return diagnostics;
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

  let activeEngine = engine;
  if (activeEngine === null) {
    const resolved = resolveCiWorkflowsModules({ repoRoot, env, standardsRoot });
    if (!resolved.available) {
      return [
        makeAdvisoryDiagnostic({
          rule: "ci-workflows-unavailable",
          severity: "info",
          message: `Skipped merge-risk: ${resolved.reason}`,
          remediation:
            "Clone melodic-software/ci-workflows alongside standards (ghq get melodic-software/ci-workflows) or set PREFLIGHT_CI_WORKFLOWS_DIR / CI_WORKFLOWS_DIR.",
        }),
      ];
    }
    try {
      activeEngine = await loadCiWorkflowsEngine(resolved);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return [
        makeAdvisoryDiagnostic({
          rule: "ci-workflows-unavailable",
          severity: "info",
          message: `Skipped merge-risk: failed to load ci-workflows preview engine (${detail}).`,
          remediation:
            "Verify Node >= 24 and a clean melodic-software/ci-workflows checkout, or run preview-merge-risk.ts directly.",
        }),
      ];
    }
  }

  const normalizedFiles = Array.isArray(files) ? files : [];
  const previewResult = activeEngine.runPreviewMergeRisk(
    {
      repoDir: repoRoot,
      files: normalizedFiles,
      baseRef: baseRef || undefined,
      staged: false,
      json: true,
      failOnHold: false,
      help: false,
    },
    createPreviewAdapters(),
  );

  const policyDecision =
    typeof activeEngine.evaluateMergeRiskPolicy === "function"
      ? activeEngine.evaluateMergeRiskPolicy({
          actor: { isSameRepo: true, authorAssociation: "OWNER" },
          files: previewResult.changedFiles,
          deterministicAssessment: previewResult.assessment,
        })
      : null;

  return formatMergeRiskDiagnostics({ previewResult, policyDecision });
}
