import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { ConfigurationError } from "./policy-input.mjs";
import { auditRepository } from "./runner-policy.mjs";
import { BASE_POLICY, createTestHarness } from "./test-helpers.mjs";

const { audit, consumerCarrying, repository } = createTestHarness(test);

const MULTI_ROLE_STAGE_NAME = "multi-role-stage.yml";
const MULTI_ROLE_STAGE_PATH = `melodic-software/ci-workflows/.github/workflows/${MULTI_ROLE_STAGE_NAME}`;
const MULTI_ROLE_STAGE_PERMS = {
  actions: "read",
  checks: "read",
  contents: "write",
  "id-token": "write",
  issues: "write",
  "pull-requests": "write",
};

function makeMultiRoleContract() {
  return {
    routing: "runner-input",
    runnerInput: "agent-runner",
    controlRunnerInput: "control-runner",
    roles: ["automations", "evals", "issue-lane", "reviews"],
    allowedInputs: ["agent-runner", "control-runner", "stage", "role", "options-json"],
    allowedSecretsMode: "alternatives",
    allowedSecrets: [
      { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
      oauthSecrets("AUTOMATIONS"),
      oauthSecrets("ISSUE_LANE"),
      oauthSecrets("REVIEWS"),
      { CLAUDE_API_KEY: `\${{ secrets.EVALS_CLAUDE_API_KEY }}` },
      { CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.EVALS_CLAUDE_CODE_OAUTH_TOKEN }}` },
      oauthSecrets("EVALS"),
    ],
    allowedCallerPermissions: { ...MULTI_ROLE_STAGE_PERMS },
  };
}

async function auditMultiRoleCaller(spec) {
  const root = await repository({
    visibility: "private",
    selfHostedCi: true,
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [MULTI_ROLE_STAGE_PATH]: makeMultiRoleContract(),
      },
    },
    workflows: { "caller.yml": capabilityWorkflow(spec) },
  });
  return audit(root, {
    githubRepository: "melodic-software/standards",
    repositoryVisibility: "private",
  });
}

const oauthSecrets = (prefix) => ({
  CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.${prefix}_CLAUDE_CODE_OAUTH_TOKEN }}`,
  FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
});

const meteredSecrets = (prefix) => ({
  CLAUDE_API_KEY: `\${{ secrets.${prefix}_CLAUDE_API_KEY }}`,
  ...oauthSecrets(prefix),
});

function capabilityWorkflow({ name, permissions, inputs, secrets }) {
  const permLines = Object.entries(permissions)
    .map(([scope, access]) => `      ${scope}: ${access}`)
    .join("\n");
  const inputLines = Object.entries(inputs)
    .map(([key, value]) => `      ${key}: ${JSON.stringify(value)}`)
    .join("\n");
  const secretLines = Object.entries(secrets)
    .map(([key, value]) => `      ${key}: ${value}`)
    .join("\n");
  const secretBlock = secretLines.length > 0 ? `\n    secrets:\n${secretLines}` : "";
  return `name: Call Capability
on: pull_request
permissions: {}
jobs:
  call-capability:
    name: Call Capability
    uses: melodic-software/ci-workflows/.github/workflows/${name}@main
    permissions:
${permLines}
    with:
${inputLines}${secretBlock}
`;
}

async function auditLiveCaller(spec) {
  const root = await consumerCarrying({
    body: capabilityWorkflow(spec),
    visibility: "private",
    selfHostedCi: true,
  });
  return auditRepository({
    root,
    githubRepository: "melodic-software/standards",
    repositoryVisibility: "private",
  });
}

const SINGLE_ROLE_AI_CAPABILITIES = [
  {
    name: "explore.yml",
    role: "automations",
    prefix: "AUTOMATIONS",
    permissions: { contents: "read", "id-token": "write", issues: "write" },
    inputs: {
      "issue-number": "1",
      "options-json": JSON.stringify({
        "work-item-id": "wi-1",
        scope: "repo",
        "command-label": "needs-exploration",
      }),
    },
    tightenedFromWrite: true,
  },
  {
    name: "research.yml",
    role: "automations",
    prefix: "AUTOMATIONS",
    permissions: { contents: "read", "id-token": "write", issues: "write" },
    inputs: {
      "issue-number": "2",
      "options-json": JSON.stringify({ "work-item-id": "wi-2", targets: "standards" }),
    },
    tightenedFromWrite: true,
  },
  {
    name: "implement-work-item.yml",
    role: "automations",
    prefix: "AUTOMATIONS",
    permissions: { contents: "read", "id-token": "write" },
    inputs: {
      "issue-number": "3",
      "options-json": JSON.stringify({ "work-item-id": "wi-3", scope: "packages/core" }),
    },
    tightenedFromWrite: true,
  },
  {
    name: "unblock-pull-request.yml",
    role: "automations",
    prefix: "AUTOMATIONS",
    permissions: { actions: "read", checks: "read", contents: "read", "id-token": "write" },
    inputs: {
      "pr-number": "99",
      "options-json": JSON.stringify({ "pipeline-outcome": "fail" }),
    },
    tightenedFromWrite: true,
  },
  {
    name: "simplify-code.yml",
    role: "automations",
    prefix: "AUTOMATIONS",
    permissions: { contents: "read", "id-token": "write" },
    inputs: {
      "base-branch": "main",
      "options-json": JSON.stringify({ scope: "diff", targets: "packages/core" }),
    },
    tightenedFromWrite: true,
  },
  {
    name: "tidy-code.yml",
    role: "automations",
    prefix: "AUTOMATIONS",
    permissions: { contents: "read", "id-token": "write" },
    inputs: {
      "base-branch": "main",
      "options-json": JSON.stringify({ scope: "diff", targets: "packages/core" }),
    },
    tightenedFromWrite: true,
  },
  {
    name: "scan-architecture.yml",
    role: "automations",
    prefix: "AUTOMATIONS",
    permissions: { contents: "read", "id-token": "write", issues: "write" },
    inputs: { "options-json": JSON.stringify({ partition: "0" }) },
    tightenedFromWrite: true,
  },
  {
    name: "run-mutation-tests.yml",
    role: "automations",
    prefix: "AUTOMATIONS",
    permissions: { contents: "read", "id-token": "write", issues: "write" },
    inputs: {
      "head-sha": "b".repeat(40),
      "options-json": JSON.stringify({ "base-sha": "a".repeat(40) }),
    },
    tightenedFromWrite: true,
  },
  {
    name: "triage-work-item.yml",
    role: "issue-lane",
    prefix: "ISSUE_LANE",
    permissions: { contents: "read", "id-token": "write", issues: "write" },
    inputs: {
      "work-item-id": "wi-4",
      "options-json": JSON.stringify({ "command-label": "needs-triage" }),
    },
    tightenedFromWrite: false,
  },
  {
    name: "review-pull-request.yml",
    role: "reviews",
    prefix: "REVIEWS",
    permissions: {
      contents: "read",
      "id-token": "write",
      issues: "write",
      "pull-requests": "write",
    },
    inputs: {
      "pr-number": "42",
      "config-path": "automation.json",
      "options-json": JSON.stringify({
        "capability-tier": "frontier",
        effort: "high",
        harness: "claude-code",
      }),
    },
    tightenedFromWrite: false,
  },
];

test("all 10 AI capabilities admit role OAuth+fallback and AGENT_CREDENTIAL via alternatives, reject wrong roles, and enforce tightened permissions", async () => {
  for (const spec of SINGLE_ROLE_AI_CAPABILITIES) {
    const baseInputs = {
      "agent-runner": "melodic-codex-ubuntu-24.04-x64",
      "control-runner": "melodic-ubuntu-24.04-x64",
      ...spec.inputs,
    };
    for (const secrets of [
      { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
      oauthSecrets(spec.prefix),
      meteredSecrets(spec.prefix),
    ]) {
      assert.deepEqual(
        await auditLiveCaller({
          name: spec.name,
          permissions: spec.permissions,
          inputs: baseInputs,
          secrets,
        }),
        [],
        `${spec.name} should accept ${Object.keys(secrets).join(",")}`,
      );
    }

    const wrongPrefix = spec.prefix === "REVIEWS" ? "AUTOMATIONS" : "REVIEWS";
    const wrongRole = spec.role === "reviews" ? "automations" : "reviews";
    for (const badCase of [
      { secrets: oauthSecrets(wrongPrefix), inputs: baseInputs, label: "wrong-role secret" },
      {
        secrets: {
          CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.${spec.prefix}_CLAUDE_CODE_OAUTH_TOKEN }}`,
        },
        inputs: baseInputs,
        label: "missing fallback",
      },
      {
        secrets: {
          ...oauthSecrets(spec.prefix),
          OPENAI_API_KEY: `\${{ secrets.OPENAI_API_KEY }}`,
        },
        inputs: baseInputs,
        label: "key of another provider",
      },
      {
        secrets: oauthSecrets(spec.prefix),
        inputs: { ...baseInputs, role: wrongRole },
        label: "wrong role input",
      },
    ]) {
      const findings = await auditLiveCaller({
        name: spec.name,
        permissions: spec.permissions,
        inputs: badCase.inputs,
        secrets: badCase.secrets,
      });
      assert.ok(
        findings.some(({ rule }) => rule === "runner-target-contract"),
        `${spec.name} must reject ${badCase.label}`,
      );
    }

    if (spec.tightenedFromWrite) {
      const staleWriteFindings = await auditLiveCaller({
        name: spec.name,
        permissions: {
          ...spec.permissions,
          contents: "write",
          issues: "write",
          "pull-requests": "write",
        },
        inputs: baseInputs,
        secrets: oauthSecrets(spec.prefix),
      });
      assert.ok(
        staleWriteFindings.some(({ rule }) => rule === "runner-target-contract"),
        `${spec.name} must reject stale contents:write / issues:write / pull-requests:write permissions`,
      );
    }
  }

  for (const [role, prefix] of [
    ["automations", "AUTOMATIONS"],
    ["evals", "EVALS"],
    ["issue-lane", "ISSUE_LANE"],
    ["reviews", "REVIEWS"],
  ]) {
    assert.deepEqual(
      await auditMultiRoleCaller({
        name: MULTI_ROLE_STAGE_NAME,
        permissions: MULTI_ROLE_STAGE_PERMS,
        inputs: {
          "agent-runner": "melodic-codex-ubuntu-24.04-x64",
          "control-runner": "melodic-ubuntu-24.04-x64",
          stage: "implement",
          role,
          "options-json": JSON.stringify({
            "capability-tier": "balanced",
            harness: "codex-cli",
            effort: "high",
            "config-path": "automation.json",
          }),
        },
        secrets: oauthSecrets(prefix),
      }),
      [],
    );
  }

  for (const [evalSecretKey, evalSecretValue] of [
    ["CLAUDE_API_KEY", `\${{ secrets.EVALS_CLAUDE_API_KEY }}`],
    ["CLAUDE_CODE_OAUTH_TOKEN", `\${{ secrets.EVALS_CLAUDE_CODE_OAUTH_TOKEN }}`],
  ]) {
    assert.deepEqual(
      await auditMultiRoleCaller({
        name: MULTI_ROLE_STAGE_NAME,
        permissions: MULTI_ROLE_STAGE_PERMS,
        inputs: {
          "agent-runner": "melodic-codex-ubuntu-24.04-x64",
          "control-runner": "melodic-ubuntu-24.04-x64",
          stage: "evals",
          role: "evals",
          "options-json": JSON.stringify({
            "cli-version": "latest",
            "config-path": "automation.json",
          }),
        },
        secrets: { [evalSecretKey]: evalSecretValue },
      }),
      [],
      `evals role should accept ${evalSecretKey} leg`,
    );
  }

  assert.deepEqual(
    await auditLiveCaller({
      name: "verify-trigger.yml",
      permissions: { actions: "read", contents: "read", issues: "read" },
      inputs: {
        runner: "melodic-ubuntu-24.04-x64",
        "allow-schedule": true,
        "options-json": JSON.stringify({
          "trusted-workflow-run-conclusions": "failure timed_out",
          "trusted-workflow-run-events": "push",
          "switch-name": "CLAUDE_EVALS_DISABLED",
          "switch-expected-value": "false",
          "config-path": "automation.json",
        }),
      },
      secrets: {},
    }),
    [],
  );

  for (const badStageCase of [
    {
      inputs: { role: "automations" },
      secrets: oauthSecrets("REVIEWS"),
      label: "role/secret mismatch",
    },
    { inputs: {}, secrets: oauthSecrets("REVIEWS"), label: "missing role with role-scoped secret" },
    {
      inputs: { role: "unknown-role" },
      secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
      label: "invalid role",
    },
    {
      inputs: { tier: "balanced" },
      secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
      label: "retired tier input",
    },
  ]) {
    const findings = await auditMultiRoleCaller({
      name: MULTI_ROLE_STAGE_NAME,
      permissions: MULTI_ROLE_STAGE_PERMS,
      inputs: {
        "agent-runner": "melodic-codex-ubuntu-24.04-x64",
        "control-runner": "melodic-ubuntu-24.04-x64",
        stage: "review",
        ...badStageCase.inputs,
      },
      secrets: badStageCase.secrets,
    });
    assert.ok(
      findings.some(({ rule }) => rule === "runner-target-contract"),
      `${MULTI_ROLE_STAGE_NAME} must reject ${badStageCase.label}`,
    );
  }

  const retiredStageFindings = await auditLiveCaller({
    name: "run-agent-stage.yml",
    permissions: MULTI_ROLE_STAGE_PERMS,
    inputs: {
      "agent-runner": "melodic-codex-ubuntu-24.04-x64",
      "control-runner": "melodic-ubuntu-24.04-x64",
      stage: "implement",
      role: "automations",
    },
    secrets: oauthSecrets("AUTOMATIONS"),
  });
  assert.ok(
    retiredStageFindings.some(({ rule }) => rule === "runner-target-contract"),
    "retired run-agent-stage.yml must be rejected by live policy.json",
  );
});

test("allowedSecretsMode alternatives stays permanent past 2027 while switchover deadlines and role guards still enforce", async () => {
  const { validatePolicy } = await import("./runner-policy.mjs");

  const withDeadline = structuredClone(BASE_POLICY);
  withDeadline.approvedReusableWorkflowContracts[
    "melodic-software/ci-workflows/.github/workflows/explore.yml"
  ].allowedSecretsUntil = "2026-12-31";
  assert.throws(
    () => validatePolicy(withDeadline),
    /forbidden when allowedSecretsMode is "alternatives"/u,
  );

  const singleAlternative = structuredClone(BASE_POLICY);
  singleAlternative.approvedReusableWorkflowContracts[
    "melodic-software/ci-workflows/.github/workflows/explore.yml"
  ].allowedSecrets = [{ AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` }];
  assert.throws(
    () => validatePolicy(singleAlternative),
    /requires allowedSecrets to list at least two maps/u,
  );

  const unknownPreset = structuredClone(BASE_POLICY);
  unknownPreset.approvedReusableWorkflowContracts[
    "melodic-software/ci-workflows/.github/workflows/explore.yml"
  ].allowedSecrets = { $preset: "nonexistent-preset" };
  assert.throws(() => validatePolicy(unknownPreset), /unknown secretPreset "nonexistent-preset"/u);

  const bothRoleAndRoles = structuredClone(BASE_POLICY);
  bothRoleAndRoles.approvedReusableWorkflowContracts[MULTI_ROLE_STAGE_PATH] = {
    ...makeMultiRoleContract(),
    role: "automations",
  };
  assert.throws(() => validatePolicy(bothRoleAndRoles), /must not declare both role and roles/u);

  const mixedSecretsEntry = {
    CLAUDE_API_KEY: `\${{ secrets.REVIEWS_CLAUDE_API_KEY }}`,
    CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
    FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
  };
  const mixedMap = structuredClone(BASE_POLICY);
  mixedMap.approvedReusableWorkflowContracts[MULTI_ROLE_STAGE_PATH] = makeMultiRoleContract();
  mixedMap.approvedReusableWorkflowContracts[MULTI_ROLE_STAGE_PATH].allowedSecrets[1] =
    mixedSecretsEntry;
  assert.throws(
    () => validatePolicy(mixedMap),
    (error) =>
      error instanceof ConfigurationError &&
      /must not mix secrets from multiple roles/u.test(error.message),
  );

  const policyRoot = await repository({ visibility: "public", selfHostedCi: false });
  assert.deepEqual(
    await auditRepository({
      root: policyRoot,
      githubRepository: "melodic-software/standards",
      repositoryVisibility: "public",
      today: "2027-01-01",
    }),
    [],
  );

  const noPermsRolesPolicy = structuredClone(BASE_POLICY);
  const stageContract = makeMultiRoleContract();
  delete stageContract.allowedCallerPermissions;
  stageContract.minimumCallerPermissions = { contents: "read" };
  stageContract.allowedSecrets[1] = mixedSecretsEntry;
  noPermsRolesPolicy.approvedReusableWorkflowContracts[MULTI_ROLE_STAGE_PATH] = stageContract;
  assert.throws(
    () => validatePolicy(noPermsRolesPolicy),
    (error) =>
      error instanceof ConfigurationError &&
      /must not mix secrets from multiple roles/u.test(error.message),
  );

  const repoRoot = path.resolve(import.meta.dirname, "../..");
  const [policyText, maxLinesRaw] = await Promise.all([
    readFile(path.join(repoRoot, "components/runner-policy/policy.json"), "utf8"),
    readFile(path.join(repoRoot, ".github/max-file-lines.json"), "utf8"),
  ]);
  const policyLines = policyText.trimEnd().split("\n").length;
  assert.ok(
    policyLines <= 1000,
    `policy.json line count (${policyLines}) must stay within the 1000-line ceiling`,
  );
  const maxLinesConfig = JSON.parse(maxLinesRaw);
  const excludesPolicy = (maxLinesConfig.excludeGlobs ?? []).some(
    (entry) => entry.glob === "components/runner-policy/policy.json",
  );
  assert.equal(
    excludesPolicy,
    false,
    "components/runner-policy/policy.json must not be excluded from .github/max-file-lines.json",
  );
});

test("review-pull-request.yml callers can no longer pass the removed block-outside-reads input", async () => {
  const review = SINGLE_ROLE_AI_CAPABILITIES.find(({ name }) => name === "review-pull-request.yml");
  assert.ok(review, "SINGLE_ROLE_AI_CAPABILITIES has no review-pull-request.yml entry");
  const caller = {
    name: review.name,
    permissions: review.permissions,
    secrets: oauthSecrets(review.prefix),
  };
  const inputs = {
    "agent-runner": "melodic-codex-ubuntu-24.04-x64",
    "control-runner": "melodic-ubuntu-24.04-x64",
    ...review.inputs,
    role: review.role,
  };
  assert.deepEqual(await auditLiveCaller({ ...caller, inputs }), []);
  const findings = await auditLiveCaller({
    ...caller,
    inputs: { ...inputs, "block-outside-reads": true },
  });
  const contractFindings = findings.filter(({ rule }) => rule === "runner-target-contract");
  assert.equal(contractFindings.length, 1, JSON.stringify(findings));
  assert.match(contractFindings[0].message, /block-outside-reads/u);
});
