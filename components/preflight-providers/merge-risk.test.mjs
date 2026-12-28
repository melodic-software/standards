import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { GIT_ENV } from "../policy-ratchets/test-repository.mjs";
import {
  formatMergeRiskDiagnostics,
  resolveCiWorkflowsModules,
  runMergeRisk,
} from "./merge-risk.mjs";

function makeTempDir(prefix) {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initTempGitRepo(initialFiles) {
  const dir = makeTempDir("merge-risk-git-");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env: GIT_ENV });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, env: GIT_ENV });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, env: GIT_ENV });
  for (const [relPath, content] of Object.entries(initialFiles)) {
    const full = path.join(dir, relPath);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  execFileSync("git", ["add", "."], { cwd: dir, env: GIT_ENV });
  execFileSync("git", ["commit", "-q", "-m", "chore: initial commit"], { cwd: dir, env: GIT_ENV });
  return dir;
}

function createFakeCiWorkflowsRepo(rootDir, { includePolicy = true, brokenPolicy = false } = {}) {
  const previewPath = path.join(
    rootDir,
    "packages/automation-core/src/capabilities/pull-request-review/preview-merge-risk.ts",
  );
  const policyPath = path.join(
    rootDir,
    "packages/automation-core/src/capabilities/merge-risk-policy/policy-matrix.ts",
  );
  mkdirSync(path.dirname(previewPath), { recursive: true });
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
  if (includePolicy) {
    mkdirSync(path.dirname(policyPath), { recursive: true });
    writeFileSync(
      policyPath,
      brokenPolicy
        ? "throw new Error('simulated policy module load error');\n"
        : [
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
  }
  return { previewPath, policyPath };
}

test("resolveCiWorkflowsModules honors explicit PREFLIGHT_CI_WORKFLOWS_DIR and CI_WORKFLOWS_DIR", () => {
  const tmp = makeTempDir("merge-risk-resolve-");
  try {
    const fakeCi = path.join(tmp, "custom-ci");
    const { previewPath, policyPath } = createFakeCiWorkflowsRepo(fakeCi);
    const standardsDir = path.join(tmp, "standards");
    mkdirSync(standardsDir, { recursive: true });

    const viaPreflight = resolveCiWorkflowsModules({
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: fakeCi },
      standardsRoot: standardsDir,
    });
    assert.equal(viaPreflight.available, true);
    assert.equal(viaPreflight.previewModulePath, previewPath);
    assert.equal(viaPreflight.policyModulePath, policyPath);

    const viaCiEnv = resolveCiWorkflowsModules({
      env: { CI_WORKFLOWS_DIR: fakeCi },
      standardsRoot: standardsDir,
    });
    assert.equal(viaCiEnv.available, true);
    assert.equal(viaCiEnv.ciWorkflowsDir, fakeCi);

    const badExplicit = resolveCiWorkflowsModules({
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: path.join(tmp, "does-not-exist") },
      standardsRoot: standardsDir,
    });
    assert.equal(badExplicit.available, false);
    assert.match(badExplicit.reason, /PREFLIGHT_CI_WORKFLOWS_DIR/);

    const relativeEnv = resolveCiWorkflowsModules({
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: ".work/ci-workflows" },
      standardsRoot: standardsDir,
    });
    assert.equal(relativeEnv.available, false);
    assert.match(relativeEnv.reason, /must be an absolute path/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveCiWorkflowsModules discovers sibling ci-workflows from standards checkout and worktree, never from untrusted repoRoot", async () => {
  const tmp = makeTempDir("merge-risk-trust-");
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
      env: {},
      standardsRoot: worktreeDir,
    });
    assert.equal(fromWorktree.available, true);
    assert.equal(fromWorktree.ciWorkflowsDir, ciDir);

    const isolatedStandards = path.join(tmp, "isolated", "standards");
    const untrustedParent = path.join(tmp, "untrusted");
    const untrustedRepo = path.join(untrustedParent, "target-repo");
    const untrustedSiblingCi = path.join(untrustedParent, "ci-workflows");
    mkdirSync(isolatedStandards, { recursive: true });

    const plantedInsideRepo = path.join(
      untrustedRepo,
      "packages/automation-core/src/capabilities/pull-request-review/preview-merge-risk.ts",
    );
    mkdirSync(path.dirname(plantedInsideRepo), { recursive: true });
    writeFileSync(plantedInsideRepo, "throw new Error('UNTRUSTED_REPO_CODE_EXECUTED');\n", "utf8");
    const plantedSibling = path.join(
      untrustedSiblingCi,
      "packages/automation-core/src/capabilities/pull-request-review/preview-merge-risk.ts",
    );
    mkdirSync(path.dirname(plantedSibling), { recursive: true });
    writeFileSync(plantedSibling, "throw new Error('UNTRUSTED_SIBLING_CODE_EXECUTED');\n", "utf8");

    const diagnostics = await runMergeRisk({
      repoRoot: untrustedRepo,
      files: ["automation.json"],
      env: {},
      standardsRoot: isolatedStandards,
    });
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].rule, "ci-workflows-unavailable");
    assert.equal(diagnostics[0].severity, "info");
    assert.doesNotMatch(diagnostics[0].message, /UNTRUSTED_/);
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

test("runMergeRisk emits blast-radius-unavailable info when policy-matrix.ts is missing or fails to load", async () => {
  const tmp = makeTempDir("merge-risk-policy-missing-");
  try {
    const ciMissingPolicy = path.join(tmp, "ci-no-policy");
    const ciBrokenPolicy = path.join(tmp, "ci-broken-policy");
    createFakeCiWorkflowsRepo(ciMissingPolicy, { includePolicy: false });
    createFakeCiWorkflowsRepo(ciBrokenPolicy, { includePolicy: true, brokenPolicy: true });
    const repo = path.join(tmp, "target");
    mkdirSync(repo, { recursive: true });

    const missingDiags = await runMergeRisk({
      repoRoot: repo,
      files: ["OrgRulesets.cs"],
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: ciMissingPolicy },
      standardsRoot: repo,
    });
    assert.ok(
      missingDiags.some(
        (d) =>
          d.rule === "blast-radius-unavailable" &&
          d.severity === "info" &&
          d.message.includes("not present"),
      ),
      JSON.stringify(missingDiags),
    );

    const brokenDiags = await runMergeRisk({
      repoRoot: repo,
      files: ["automation.json"],
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: ciBrokenPolicy },
      standardsRoot: repo,
    });
    assert.ok(
      brokenDiags.some((d) => d.rule === "hold-path-floor" && d.severity === "warning"),
      JSON.stringify(brokenDiags),
    );
    assert.ok(
      brokenDiags.some(
        (d) =>
          d.rule === "blast-radius-unavailable" &&
          d.severity === "info" &&
          d.message.includes("simulated policy module load error"),
      ),
      JSON.stringify(brokenDiags),
    );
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

test("runMergeRisk catches throwing or malformed engines and returns advisory info without failing", async () => {
  const tmp = makeTempDir("merge-risk-throw-");
  try {
    const throwDiags = await runMergeRisk({
      repoRoot: tmp,
      files: ["README.md"],
      engine: {
        runPreviewMergeRisk() {
          throw new Error("boom from drifted engine");
        },
      },
    });
    assert.equal(throwDiags.length, 1);
    assert.equal(throwDiags[0].rule, "merge-risk-engine-failed");
    assert.equal(throwDiags[0].severity, "info");
    assert.match(throwDiags[0].message, /boom from drifted engine/);

    const malformedDiags = await runMergeRisk({
      repoRoot: tmp,
      files: ["README.md"],
      engine: {
        runPreviewMergeRisk() {
          return { changedFiles: [] };
        },
      },
    });
    assert.equal(malformedDiags.length, 1);
    assert.equal(malformedDiags[0].rule, "merge-risk-engine-failed");
    assert.equal(malformedDiags[0].severity, "info");
    assert.match(malformedDiags[0].message, /without assessment/);

    const policyThrowDiags = await runMergeRisk({
      repoRoot: tmp,
      files: ["automation.json"],
      engine: {
        runPreviewMergeRisk() {
          return {
            assessment: {
              score: 0,
              tier: "low",
              signals: [],
              escalateToLlm: true,
              escalationReasons: ["matched HOLD_PATH_FLOOR (automation.json)"],
              filesAnalyzed: 1,
              totalChangedLines: 0,
              truncated: false,
            },
            changedFiles: [{ filename: "automation.json", additions: 0, deletions: 0, changes: 0 }],
            holdPathFloorMatches: ["automation.json"],
            willHold: true,
            escalateOn: ["security-path", "billing"],
            mergeRiskEnabled: true,
            configSource: null,
            mode: "files",
          };
        },
        evaluateMergeRiskPolicy() {
          throw new Error("drifted policy contract");
        },
      },
    });
    assert.ok(
      policyThrowDiags.some(
        (d) =>
          d.rule === "hold-path-floor" && d.severity === "warning" && d.file === "automation.json",
      ),
      JSON.stringify(policyThrowDiags),
    );
    assert.ok(
      policyThrowDiags.some(
        (d) =>
          d.rule === "blast-radius-unavailable" &&
          d.severity === "info" &&
          d.message.includes("drifted policy contract"),
      ),
      JSON.stringify(policyThrowDiags),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("formatMergeRiskDiagnostics suppresses escalateOn and blastRadius when mergeRiskEnabled is false", () => {
  const diagnostics = formatMergeRiskDiagnostics({
    previewResult: {
      assessment: {
        score: 35,
        tier: "medium",
        signals: [
          {
            id: "security-path",
            weight: 35,
            reason: "touches security paths",
            matchedPaths: ["src/auth.mjs"],
          },
        ],
        escalateToLlm: false,
        escalationReasons: [],
        filesAnalyzed: 2,
        totalChangedLines: 0,
        truncated: false,
      },
      changedFiles: [],
      holdPathFloorMatches: [],
      willHold: false,
      escalateOn: ["security-path", "billing"],
      mergeRiskEnabled: false,
      configSource: "automation.json",
      mode: "files",
    },
    policyDecision: {
      tier: "hold-critical",
      holdRequired: true,
      blastRadius: {
        radius: "irreversible-live-prod",
        matchedCriticalPaths: ["OrgRulesets.cs"],
        matchedTrustRootPaths: [],
        matchedDigestPaths: [],
      },
    },
    policyUnavailableReason: "should not appear when disabled",
  });

  assert.ok(!diagnostics.some((d) => d.rule === "escalate-security-path"));
  assert.ok(!diagnostics.some((d) => d.rule === "blast-radius-irreversible-live-prod"));
  assert.ok(!diagnostics.some((d) => d.rule === "blast-radius-unavailable"));
  const summary = diagnostics.find((d) => d.rule === "merge-risk-summary");
  assert.ok(summary);
  assert.match(summary.message, /hold=false/);
});

test("runMergeRisk handles files: null via default git base, readTextFile, unknown base ref, leading-dash base ref, and non-git directories", async () => {
  const nonGitDir = makeTempDir("merge-risk-nongit-");
  const repo = initTempGitRepo({
    "README.md": "# demo\n",
    "automation.json": JSON.stringify({ schemaVersion: 1 }),
  });
  try {
    const nonGitDiags = await runMergeRisk({
      repoRoot: nonGitDir,
      files: null,
      engine: { runPreviewMergeRisk: () => ({}) },
    });
    assert.equal(nonGitDiags.length, 1);
    assert.equal(nonGitDiags[0].rule, "git-repository-required");
    assert.equal(nonGitDiags[0].severity, "info");

    execFileSync("git", ["checkout", "-q", "-b", "feat/workflow-change"], {
      cwd: repo,
      env: GIT_ENV,
    });
    mkdirSync(path.join(repo, ".github/workflows"), { recursive: true });
    writeFileSync(path.join(repo, ".github/workflows/ci.yml"), "name: CI\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo, env: GIT_ENV });
    execFileSync("git", ["commit", "-q", "-m", "ci: add workflow"], { cwd: repo, env: GIT_ENV });

    let capturedDiff = "";
    let capturedAutomation = null;
    let capturedMissingFile = "sentinel";
    let capturedBaseRef = "";
    const diffEngine = {
      runPreviewMergeRisk(options, adapters) {
        capturedBaseRef = options.baseRef;
        capturedDiff = adapters.readGitDiffZ({
          repoDir: options.repoDir,
          baseRef: options.baseRef,
          staged: false,
        });
        capturedAutomation = adapters.readTextFile(
          adapters.joinPath(options.repoDir, "automation.json"),
        );
        capturedMissingFile = adapters.readTextFile(
          adapters.joinPath(options.repoDir, "does-not-exist.json"),
        );
        return {
          assessment: {
            score: 35,
            tier: "medium",
            signals: [],
            escalateToLlm: true,
            escalationReasons: [],
            filesAnalyzed: 1,
            totalChangedLines: 1,
            truncated: false,
          },
          changedFiles: [
            { filename: ".github/workflows/ci.yml", additions: 1, deletions: 0, changes: 1 },
          ],
          holdPathFloorMatches: [".github/workflows/ci.yml"],
          willHold: true,
          escalateOn: ["security-path", "billing"],
          mergeRiskEnabled: true,
          configSource: "automation.json",
          mode: "base",
          baseRef: options.baseRef,
        };
      },
    };

    const okDiags = await runMergeRisk({
      repoRoot: repo,
      files: null,
      engine: diffEngine,
    });
    assert.equal(capturedBaseRef, "main");
    assert.match(capturedDiff, /\.github\/workflows\/ci\.yml/);
    assert.equal(capturedAutomation, JSON.stringify({ schemaVersion: 1 }));
    assert.equal(capturedMissingFile, null);
    assert.ok(okDiags.some((d) => d.rule === "hold-path-floor" && d.severity === "warning"));

    const unknownBaseDiags = await runMergeRisk({
      repoRoot: repo,
      files: null,
      baseRef: "refs/heads/does-not-exist",
      engine: diffEngine,
    });
    assert.equal(unknownBaseDiags.length, 1);
    assert.equal(unknownBaseDiags[0].rule, "git-diff-failed");
    assert.equal(unknownBaseDiags[0].severity, "info");
    assert.match(unknownBaseDiags[0].message, /refs\/heads\/does-not-exist/);

    const dashBaseDiags = await runMergeRisk({
      repoRoot: repo,
      files: null,
      baseRef: "--output=/tmp/evil",
      engine: diffEngine,
    });
    assert.equal(dashBaseDiags.length, 1);
    assert.equal(dashBaseDiags[0].rule, "git-diff-failed");
    assert.equal(dashBaseDiags[0].severity, "info");
    assert.match(dashBaseDiags[0].message, /must not start with '-'/);
  } finally {
    rmSync(nonGitDir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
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
