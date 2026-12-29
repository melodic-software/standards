import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { ConfigurationError } from "./policy-input.mjs";
import { auditRepository, validatePolicy } from "./runner-policy.mjs";
import { BASE_POLICY, createTestHarness } from "./test-helpers.mjs";

const { audit, consumer, repository } = createTestHarness(test);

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
    roles: ["automations", "evals", "issue-lane", "reviews"],
    allowedInputs: ["stage", "role", "options-json"],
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

async function auditMultiRoleCaller(caller) {
  const root = await repository({
    contracts: {
      [MULTI_ROLE_STAGE_PATH]: makeMultiRoleContract(),
    },
    workflows: {
      "caller.yml": capabilityWorkflow({
        name: MULTI_ROLE_STAGE_NAME,
        permissions: MULTI_ROLE_STAGE_PERMS,
        ...caller,
      }),
    },
  });
  return audit(root);
}

const prefixOf = (role) => role.toUpperCase().replaceAll("-", "_");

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
    uses: melodic-software/ci-workflows/.github/workflows/${name}@v1
    permissions:
${permLines}
    with:
${inputLines}${secretBlock}
`;
}

async function auditLiveCaller(spec) {
  return auditRepository({ root: await consumer({ "caller.yml": capabilityWorkflow(spec) }) });
}

const SINGLE_ROLE_AI_CAPABILITIES = [
  {
    name: "explore.yml",
    role: "automations",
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
    permissions: {
      actions: "read",
      checks: "read",
      contents: "read",
      "id-token": "write",
      "pull-requests": "read",
    },
    inputs: {
      "pr-number": "99",
      "options-json": JSON.stringify({ "pipeline-outcome": "fail" }),
    },
    tightenedFromWrite: true,
  },
  {
    name: "simplify-code.yml",
    role: "automations",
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
    permissions: { contents: "read", "id-token": "write", issues: "write" },
    inputs: { "options-json": JSON.stringify({ partition: "0" }) },
    tightenedFromWrite: true,
  },
  {
    name: "run-mutation-tests.yml",
    role: "automations",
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
    permissions: {
      actions: "read",
      checks: "read",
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
    const prefix = prefixOf(spec.role);
    for (const secrets of [
      { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
      {
        AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}`,
        FALLBACK_AGENT_CREDENTIAL: `\${{ secrets.FALLBACK_AGENT_CREDENTIAL }}`,
      },
      oauthSecrets(prefix),
      meteredSecrets(prefix),
    ]) {
      assert.deepEqual(
        await auditLiveCaller({ ...spec, secrets }),
        [],
        `${spec.name} should accept ${Object.keys(secrets).join(",")}`,
      );
    }

    const wrongRole = spec.role === "reviews" ? "automations" : "reviews";
    for (const badCase of [
      { secrets: oauthSecrets(prefixOf(wrongRole)), label: "wrong-role secret" },
      {
        secrets: {
          CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.${prefix}_CLAUDE_CODE_OAUTH_TOKEN }}`,
        },
        label: "missing fallback",
      },
      {
        secrets: {
          ...oauthSecrets(prefix),
          OPENAI_API_KEY: `\${{ secrets.OPENAI_API_KEY }}`,
        },
        label: "key of another provider",
      },
      {
        secrets: oauthSecrets(prefix),
        inputs: { ...spec.inputs, role: wrongRole },
        label: "wrong role input",
      },
    ]) {
      const findings = await auditLiveCaller({ ...spec, ...badCase });
      assert.ok(
        findings.some(({ rule }) => rule === "runner-target-contract"),
        `${spec.name} must reject ${badCase.label}`,
      );
    }

    if (spec.tightenedFromWrite) {
      const staleWriteFindings = await auditLiveCaller({
        ...spec,
        permissions: {
          ...spec.permissions,
          contents: "write",
          issues: "write",
          "pull-requests": "write",
        },
        secrets: oauthSecrets(prefix),
      });
      assert.ok(
        staleWriteFindings.some(({ rule }) => rule === "runner-target-contract"),
        `${spec.name} must reject stale contents:write / issues:write / pull-requests:write permissions`,
      );
    }
  }

  for (const role of ["automations", "evals", "issue-lane", "reviews"]) {
    assert.deepEqual(
      await auditMultiRoleCaller({
        inputs: {
          stage: "implement",
          role,
          "options-json": JSON.stringify({
            "capability-tier": "balanced",
            harness: "codex-cli",
            effort: "high",
            "config-path": "automation.json",
          }),
        },
        secrets: oauthSecrets(prefixOf(role)),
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
        inputs: {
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

  assert.deepEqual(
    await auditLiveCaller({
      name: "verify-trigger.yml",
      permissions: { actions: "read", contents: "read", issues: "read" },
      inputs: { "run-when-disabled": false },
      secrets: {},
    }),
    [],
    "a caller may leave the lane switch test to verify-trigger.yml",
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
      inputs: {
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
  const explorePath = "melodic-software/ci-workflows/.github/workflows/explore.yml";
  const assertPolicyRejected = (mutate, expected) => {
    const policy = structuredClone(BASE_POLICY);
    mutate(policy.approvedReusableWorkflowContracts);
    assert.throws(() => validatePolicy(policy), expected);
  };
  const isMixedRolesError = (error) =>
    error instanceof ConfigurationError &&
    /must not mix secrets from multiple roles/u.test(error.message);

  assertPolicyRejected((contracts) => {
    contracts[explorePath].allowedSecretsUntil = "2026-12-31";
  }, /forbidden when allowedSecretsMode is "alternatives"/u);

  assertPolicyRejected((contracts) => {
    contracts[explorePath].allowedSecrets = [
      { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
    ];
  }, /requires allowedSecrets to list at least two maps/u);

  assertPolicyRejected((contracts) => {
    contracts[explorePath].allowedSecrets = { $preset: "nonexistent-preset" };
  }, /unknown secretPreset "nonexistent-preset"/u);

  assertPolicyRejected((contracts) => {
    contracts[MULTI_ROLE_STAGE_PATH] = { ...makeMultiRoleContract(), role: "automations" };
  }, /must not declare both role and roles/u);

  assertPolicyRejected((contracts) => {
    contracts[MULTI_ROLE_STAGE_PATH] = { ...makeMultiRoleContract(), allowedInputs: [] };
  }, /allowedInputs must include role when roles is declared$/u);

  assertPolicyRejected((contracts) => {
    const { roles: _roles, ...withoutRoles } = makeMultiRoleContract();
    contracts[MULTI_ROLE_STAGE_PATH] = { ...withoutRoles, roleDefault: true };
  }, /roleDefault requires role to be declared$/u);

  const mixedSecretsContract = makeMultiRoleContract();
  mixedSecretsContract.allowedSecrets[1] = {
    CLAUDE_API_KEY: `\${{ secrets.REVIEWS_CLAUDE_API_KEY }}`,
    ...oauthSecrets("AUTOMATIONS"),
  };
  assertPolicyRejected((contracts) => {
    contracts[MULTI_ROLE_STAGE_PATH] = mixedSecretsContract;
  }, isMixedRolesError);

  assertPolicyRejected((contracts) => {
    contracts[MULTI_ROLE_STAGE_PATH] = {
      ...makeMultiRoleContract(),
      allowedCallerPermissions: { contents: "read" },
    };
  }, /allowedCallerPermissions must include at least one write permission$/u);

  assertPolicyRejected((contracts) => {
    contracts[explorePath].allowedUntil = "2026-02-30";
  }, /allowedUntil must be a real calendar date/u);

  const bridged = structuredClone(BASE_POLICY);
  bridged.approvedReusableWorkflowContracts[explorePath].allowedUntil = "2027-02-28";
  assert.deepEqual(
    validatePolicy(bridged).approvedReusableWorkflowContracts.get(explorePath).switchovers.at(-1),
    {
      field: "allowedUntil",
      dateField: "allowedUntil",
      date: "2027-02-28",
      day: Date.parse("2027-02-28") / 86_400_000,
    },
  );

  assertPolicyRejected((contracts) => {
    contracts[explorePath.replace(/[^/]+$/u, (name) => `_${name}`)] = contracts[explorePath];
  }, /\/_[^/]+ must match pattern/u);

  const policyRoot = await repository();
  assert.deepEqual(
    await auditRepository({
      root: policyRoot,
      today: "2027-01-01",
    }),
    [],
  );

  const { allowedCallerPermissions: _, ...withoutCallerPermissions } = mixedSecretsContract;
  assertPolicyRejected((contracts) => {
    contracts[MULTI_ROLE_STAGE_PATH] = {
      ...withoutCallerPermissions,
      minimumCallerPermissions: { contents: "read" },
    };
  }, isMixedRolesError);

  const repoRoot = path.resolve(import.meta.dirname, "../..");
  const policyText = await readFile(
    path.join(repoRoot, "components/runner-policy/policy.json"),
    "utf8",
  );
  const policyLines = policyText.trimEnd().split("\n").length;
  assert.ok(
    policyLines <= 1000,
    `policy.json line count (${policyLines}) must stay within the 1000-line ceiling`,
  );
});

test("review-pull-request.yml callers can no longer pass the removed block-outside-reads input", async () => {
  const review = SINGLE_ROLE_AI_CAPABILITIES.find(({ name }) => name === "review-pull-request.yml");
  assert.ok(review, "SINGLE_ROLE_AI_CAPABILITIES has no review-pull-request.yml entry");
  const caller = {
    name: review.name,
    permissions: review.permissions,
    secrets: oauthSecrets(prefixOf(review.role)),
  };
  const inputs = {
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
