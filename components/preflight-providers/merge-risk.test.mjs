import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  formatMergeRiskDiagnostics,
  resolveCiWorkflowsModules,
  runMergeRisk,
} from "./merge-risk.mjs";

function makeTempDir(prefix) {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeCiWorkflowsRepo(rootDir) {
  const previewPath = path.join(
    rootDir,
    "packages/automation-core/src/capabilities/pull-request-review/preview-merge-risk.ts",
  );
  const policyPath = path.join(
    rootDir,
    "packages/automation-core/src/capabilities/merge-risk-policy/policy-matrix.ts",
  );
  mkdirSync(path.dirname(previewPath), { recursive: true });
  mkdirSync(path.dirname(policyPath), { recursive: true });
  writeFileSync(
    previewPath,
    [
      "export function runPreviewMergeRisk(options) {",
      "  const files = options.files ?? [];",
      "  const holdPathFloorMatches = files.filter((f) => f === 'automation.json' || f.startsWith('.github/workflows/'));",
      "  const securityFiles = files.filter((f) => f.startsWith('.github/workflows/') || f.includes('auth'));",
      "  const billingFiles = files.filter((f) => f.includes('billing') || f.endsWith('.tf'));",
      "  const signals = [];",
      "  if (securityFiles.length > 0) {",
      "    signals.push({ id: 'security-path', weight: 35, reason: 'touches security paths', matchedPaths: securityFiles });",
      "  }",
      "  if (billingFiles.length > 0) {",
      "    signals.push({ id: 'billing', weight: 30, reason: 'touches billing or IaC paths', matchedPaths: billingFiles });",
      "  }",
      "  const score = signals.reduce((sum, s) => sum + s.weight, 0);",
      "  const willHold = holdPathFloorMatches.length > 0 || signals.length > 0;",
      "  return {",
      "    assessment: {",
      "      score,",
      "      tier: score >= 55 ? 'high' : score >= 25 ? 'medium' : 'low',",
      "      signals,",
      "      escalateToLlm: willHold,",
      "      escalationReasons: [],",
      "      filesAnalyzed: files.length,",
      "      totalChangedLines: 0,",
      "      truncated: false,",
      "    },",
      "    changedFiles: files.map((filename) => ({ filename, additions: 0, deletions: 0, changes: 0 })),",
      "    holdPathFloorMatches,",
      "    willHold,",
      "    escalateOn: ['security-path', 'billing'],",
      "    mergeRiskEnabled: true,",
      "    configSource: null,",
      "    mode: 'files',",
      "  };",
      "}",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    policyPath,
    [
      "export function evaluateMergeRiskPolicy({ files }) {",
      "  const names = files.map((f) => f.filename);",
      "  const matchedCriticalPaths = names.filter((f) => f.endsWith('OrgRulesets.cs'));",
      "  const matchedTrustRootPaths = names.filter((f) => f.startsWith('docs/review/'));",
      "  if (matchedCriticalPaths.length > 0) {",
      "    return {",
      "      tier: 'hold-critical',",
      "      holdRequired: true,",
      "      blastRadius: { radius: 'irreversible-live-prod', matchedCriticalPaths, matchedTrustRootPaths: [], matchedDigestPaths: [] },",
      "    };",
      "  }",
      "  if (matchedTrustRootPaths.length > 0) {",
      "    return {",
      "      tier: 'allow-with-digest',",
      "      holdRequired: false,",
      "      blastRadius: { radius: 'trust-root-control-plane', matchedCriticalPaths: [], matchedTrustRootPaths, matchedDigestPaths: [] },",
      "    };",
      "  }",
      "  return {",
      "    tier: 'allow',",
      "    holdRequired: false,",
      "    blastRadius: { radius: 'reversible-local', matchedCriticalPaths: [], matchedTrustRootPaths: [], matchedDigestPaths: [] },",
      "  };",
      "}",
    ].join("\n"),
    "utf8",
  );
  return { previewPath, policyPath };
}

test("resolveCiWorkflowsModules honors explicit PREFLIGHT_CI_WORKFLOWS_DIR and CI_WORKFLOWS_DIR", () => {
  const tmp = makeTempDir("merge-risk-resolve-");
  try {
    const fakeCi = path.join(tmp, "custom-ci");
    const { previewPath, policyPath } = createFakeCiWorkflowsRepo(fakeCi);
    const repo = path.join(tmp, "repo");
    mkdirSync(repo, { recursive: true });

    const viaPreflight = resolveCiWorkflowsModules({
      repoRoot: repo,
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: fakeCi },
      standardsRoot: repo,
    });
    assert.equal(viaPreflight.available, true);
    assert.equal(viaPreflight.previewModulePath, previewPath);
    assert.equal(viaPreflight.policyModulePath, policyPath);

    const viaCiEnv = resolveCiWorkflowsModules({
      repoRoot: repo,
      env: { CI_WORKFLOWS_DIR: fakeCi },
      standardsRoot: repo,
    });
    assert.equal(viaCiEnv.available, true);
    assert.equal(viaCiEnv.ciWorkflowsDir, fakeCi);

    const badExplicit = resolveCiWorkflowsModules({
      repoRoot: repo,
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: path.join(tmp, "does-not-exist") },
      standardsRoot: repo,
    });
    assert.equal(badExplicit.available, false);
    assert.match(badExplicit.reason, /PREFLIGHT_CI_WORKFLOWS_DIR/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveCiWorkflowsModules discovers sibling ci-workflows from both main checkout and git worktree", () => {
  const tmp = makeTempDir("merge-risk-worktree-");
  try {
    const orgDir = path.join(tmp, "org");
    const ciDir = path.join(orgDir, "ci-workflows");
    const standardsMain = path.join(orgDir, "standards");
    const worktreeDir = path.join(tmp, "worktrees", "standards", "feat-branch");
    const worktreeGitDir = path.join(standardsMain, ".git", "worktrees", "feat-branch");

    createFakeCiWorkflowsRepo(ciDir);
    mkdirSync(worktreeGitDir, { recursive: true });
    mkdirSync(worktreeDir, { recursive: true });
    writeFileSync(path.join(worktreeDir, ".git"), `gitdir: ${worktreeGitDir}\n`, "utf8");

    const fromWorktree = resolveCiWorkflowsModules({
      repoRoot: worktreeDir,
      env: {},
      standardsRoot: worktreeDir,
    });
    assert.equal(fromWorktree.available, true);
    assert.equal(fromWorktree.ciWorkflowsDir, ciDir);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("runMergeRisk skips cleanly with advisory info when ci-workflows is unavailable", async () => {
  const tmp = makeTempDir("merge-risk-missing-");
  try {
    const repo = path.join(tmp, "standalone");
    mkdirSync(repo, { recursive: true });

    const diagnostics = await runMergeRisk({
      repoRoot: repo,
      files: ["automation.json"],
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: path.join(tmp, "missing-ci") },
      standardsRoot: repo,
    });
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].checkId, "merge-risk");
    assert.equal(diagnostics[0].rule, "ci-workflows-unavailable");
    assert.equal(diagnostics[0].severity, "info");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("runMergeRisk emits zero diagnostics for routine files and advisory warnings for HOLD_PATH_FLOOR, security-path, billing, and blastRadius", async () => {
  const tmp = makeTempDir("merge-risk-e2e-");
  try {
    const fakeCi = path.join(tmp, "ci-workflows");
    createFakeCiWorkflowsRepo(fakeCi);
    const repo = path.join(tmp, "target");
    mkdirSync(repo, { recursive: true });

    const routine = await runMergeRisk({
      repoRoot: repo,
      files: ["README.md", "src/utils.mjs"],
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: fakeCi },
      standardsRoot: repo,
    });
    assert.deepEqual(routine, []);

    const risky = await runMergeRisk({
      repoRoot: repo,
      files: [
        ".github/workflows/ci.yml",
        "automation.json",
        "infra/main.tf",
        "OrgRulesets.cs",
        "docs/review/policy.md",
      ],
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: fakeCi },
      standardsRoot: repo,
    });
    assert.ok(risky.every((d) => d.severity === "warning" || d.severity === "info"));
    assert.ok(
      risky.some(
        (d) =>
          d.rule === "hold-path-floor" &&
          d.severity === "warning" &&
          d.file === ".github/workflows/ci.yml",
      ),
    );
    assert.ok(
      risky.some(
        (d) =>
          d.rule === "hold-path-floor" && d.severity === "warning" && d.file === "automation.json",
      ),
    );
    assert.ok(
      risky.some(
        (d) =>
          d.rule === "escalate-security-path" &&
          d.severity === "warning" &&
          d.file === ".github/workflows/ci.yml" &&
          d.remediation.includes("threat/security impact"),
      ),
    );
    assert.ok(
      risky.some(
        (d) =>
          d.rule === "escalate-billing" && d.severity === "warning" && d.file === "infra/main.tf",
      ),
    );
    assert.ok(
      risky.some(
        (d) =>
          d.rule === "blast-radius-irreversible-live-prod" &&
          d.severity === "warning" &&
          d.file === "OrgRulesets.cs",
      ),
    );
    assert.ok(
      risky.some(
        (d) =>
          d.rule === "merge-risk-summary" &&
          d.severity === "info" &&
          d.message.includes("hold=true"),
      ),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("formatMergeRiskDiagnostics bounds per-rule file warnings and emits overflow info", () => {
  const manyWorkflows = Array.from(
    { length: 25 },
    (_, index) => `.github/workflows/w-${index}.yml`,
  );
  const diagnostics = formatMergeRiskDiagnostics({
    previewResult: {
      assessment: {
        score: 50,
        tier: "medium",
        signals: [],
        escalateToLlm: true,
        escalationReasons: ["matched HOLD_PATH_FLOOR"],
        filesAnalyzed: manyWorkflows.length,
        totalChangedLines: 0,
        truncated: false,
      },
      changedFiles: [],
      holdPathFloorMatches: manyWorkflows,
      willHold: true,
      escalateOn: ["security-path", "billing"],
      mergeRiskEnabled: true,
      configSource: null,
      mode: "files",
    },
    policyDecision: null,
  });

  const fileWarnings = diagnostics.filter((d) => d.rule === "hold-path-floor");
  const overflow = diagnostics.find((d) => d.rule === "hold-path-floor-overflow");
  assert.equal(fileWarnings.length, 20);
  assert.ok(overflow);
  assert.equal(overflow.severity, "info");
  assert.match(overflow.message, /5 additional file\(s\)/);
  assert.ok(diagnostics.every((d) => d.severity !== "error"));
});
