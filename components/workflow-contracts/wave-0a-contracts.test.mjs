import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { ConfigurationError } from "./policy-input.mjs";
import { validatePolicy } from "./slices/policy-validation.mjs";
import { BASE_POLICY, createTestHarness } from "./test-helpers.mjs";
import { auditRepository } from "./workflow-contracts.mjs";

const HERE = import.meta.dirname;
const SCHEMA = JSON.parse(readFileSync(path.join(HERE, "policy.schema.json"), "utf8"));
const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
const validateSchema = ajv.compile(SCHEMA);
const { consumer } = createTestHarness(test);

const CAPABILITY_WORKFLOWS = [
  "analyze-telemetry.yml",
  "explore.yml",
  "implement-work-item.yml",
  "merge-pull-request.yml",
  "recover-red-main.yml",
  "research.yml",
  "review-pull-request.yml",
  "run-checks.yml",
  "simplify-code.yml",
  "tidy-code.yml",
  "triage-work-item.yml",
  "unblock-pull-request.yml",
  "verify-trigger.yml",
];

async function auditCapabilityCaller({ name, permissions, inputs, secrets = {} }) {
  const inputLines = Object.entries(inputs)
    .map(([key, value]) => `      ${key}: ${JSON.stringify(value)}`)
    .join("\n");
  const secretLines = Object.entries(secrets)
    .map(([key, value]) => `      ${key}: ${value}`)
    .join("\n");
  const permLines = Object.entries(permissions)
    .map(([scope, access]) => `      ${scope}: ${access}`)
    .join("\n");
  const workflow = `name: On Pull Request
on: pull_request
permissions: {}
jobs:
  call-capability:
    name: Call Capability
    uses: melodic-software/ci-workflows/.github/workflows/${name}@v1
    permissions:
${permLines}
${inputLines ? `    with:\n${inputLines}\n` : ""}${secretLines ? `    secrets:\n${secretLines}\n` : ""}`;
  return auditRepository({ root: await consumer({ "on-pull-request.yml": workflow }) });
}

test("approvedReusableWorkflowContracts rejects all private _-prefixed workflows", () => {
  for (const privatePath of [
    "melodic-software/ci-workflows/.github/workflows/_execute-agent.yml",
    "melodic-software/ci-workflows/.github/workflows/_partitioned-agent-stage.yml",
    "melodic-software/ci-workflows/.github/workflows/_commit-investigation.yml",
    "melodic-software/other-repo/.github/workflows/_internal-helper.yml",
  ]) {
    const mutated = structuredClone(BASE_POLICY);
    mutated.approvedReusableWorkflowContracts[privatePath] = {
      allowedInputs: [],
      allowedSecrets: {},
      minimumCallerPermissions: { contents: "read" },
    };
    assert.equal(validateSchema(mutated), false, `schema must reject ${privatePath}`);
    assert.throws(
      () => validatePolicy(mutated),
      ConfigurationError,
      `validatePolicy must reject ${privatePath}`,
    );
  }
});

test("all capability contracts, policy metadata, sorted keys, and run-checks inputs are valid", () => {
  assert.equal(BASE_POLICY.$schema, "./policy.schema.json");
  assert.equal(BASE_POLICY.schemaVersion, 7);
  assert.equal(validateSchema(BASE_POLICY), true, ajv.errorsText(validateSchema.errors));

  const stems = Object.keys(BASE_POLICY.approvedReusableWorkflowContracts).map((reference) =>
    reference.slice(reference.lastIndexOf("/") + 1).replace(/\.ya?ml$/u, ""),
  );
  const sortedStems = [...stems].sort((left, right) => left.localeCompare(right, "en"));
  assert.deepEqual(
    stems,
    sortedStems,
    "approvedReusableWorkflowContracts keys must be alphabetical",
  );

  const runChecksInputs = new Set(
    BASE_POLICY.approvedReusableWorkflowContracts[
      "melodic-software/ci-workflows/.github/workflows/run-checks.yml"
    ].allowedInputs,
  );
  assert.deepEqual(
    [...runChecksInputs],
    ["runner-role", "filters", "detect-changes", "options-json", "run-managed-files-guard"],
  );

  for (const file of CAPABILITY_WORKFLOWS) {
    const contract =
      BASE_POLICY.approvedReusableWorkflowContracts[
        `melodic-software/ci-workflows/.github/workflows/${file}`
      ];
    assert.ok(contract, `missing contract for ${file}`);
    if (contract.role || contract.roles) {
      assert.ok(contract.allowedInputs.includes("role"), `${file} must allow role`);
    }
    if (file === "analyze-telemetry.yml") {
      assert.ok(contract.allowedInputs.includes("config-path"), `${file} must allow config-path`);
    } else {
      assert.ok(contract.allowedInputs.includes("options-json"), `${file} must allow options-json`);
    }
  }
  assert.equal(
    Object.hasOwn(
      BASE_POLICY.approvedReusableWorkflowContracts,
      "melodic-software/ci-workflows/.github/workflows/run-agent-stage.yml",
    ),
    false,
    "retired run-agent-stage.yml contract must stay absent from policy.json",
  );
});

test("capability contracts govern AGENT_CREDENTIAL and options-json for callers that name no runner", async () => {
  assert.deepEqual(
    await auditCapabilityCaller({
      name: "explore.yml",
      permissions: { contents: "read", "id-token": "write", issues: "write" },
      inputs: {
        "issue-number": "42",
        "options-json": JSON.stringify({
          "capability-tier": "balanced",
          harness: "codex-cli",
          effort: "high",
          "work-item-id": "wi-42",
          traceparent: "00-0123456789abcdef0123456789abcdef-1111222233334444-01",
        }),
      },
      secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
    }),
    [],
  );

  const retiredStageFindings = await auditCapabilityCaller({
    name: "run-agent-stage.yml",
    permissions: {
      actions: "read",
      checks: "read",
      contents: "write",
      "id-token": "write",
      issues: "write",
      "pull-requests": "write",
    },
    inputs: { stage: "review" },
    secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
  });
  assert.ok(
    retiredStageFindings.some(({ rule }) => rule === "reusable-workflow-contract"),
    "retired run-agent-stage.yml must fail closed for callers",
  );

  assert.deepEqual(
    await auditCapabilityCaller({
      name: "review-pull-request.yml",
      permissions: {
        actions: "read",
        checks: "read",
        contents: "read",
        "id-token": "write",
        issues: "write",
        "pull-requests": "write",
        statuses: "read",
      },
      inputs: { "pr-number": "42" },
      secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
    }),
    [],
  );

  assert.deepEqual(
    await auditCapabilityCaller({
      name: "merge-pull-request.yml",
      permissions: { contents: "read", "id-token": "write" },
      inputs: {
        "pr-number": "42",
        "head-sha": "a".repeat(40),
        "pipeline-outcome": "pass",
        "options-json": JSON.stringify({
          traceparent: "00-0123456789abcdef0123456789abcdef-1111222233334444-01",
        }),
      },
    }),
    [],
  );

  const leakedSecret = await auditCapabilityCaller({
    name: "verify-trigger.yml",
    permissions: { actions: "read", contents: "read", issues: "read" },
    inputs: {},
    secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
  });
  assert.ok(leakedSecret.some(({ rule }) => rule === "reusable-workflow-contract"));
});

test("analyze-telemetry.yml is strictly zero-LLM deterministic and rejects AGENT_CREDENTIAL or LLM secrets", async () => {
  const telemetryContract =
    BASE_POLICY.approvedReusableWorkflowContracts[
      "melodic-software/ci-workflows/.github/workflows/analyze-telemetry.yml"
    ];
  assert.deepEqual(telemetryContract.allowedSecrets, {});
  assert.deepEqual(telemetryContract.allowedInputs, [
    "lookback-days",
    "broker-url",
    "broker-audience",
    "traceparent",
    "config-path",
    "verify-proceed",
  ]);

  assert.deepEqual(
    await auditCapabilityCaller({
      name: "analyze-telemetry.yml",
      permissions: { actions: "read", contents: "read", "id-token": "write", issues: "write" },
      inputs: { "lookback-days": "14", "config-path": "automation.json" },
    }),
    [],
  );

  for (const secrets of [
    { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
    {
      CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
    },
    { GEMINI_API_KEY: `\${{ secrets.GEMINI_API_KEY }}` },
    { OPENAI_API_KEY: `\${{ secrets.OPENAI_API_KEY }}` },
  ]) {
    const findings = await auditCapabilityCaller({
      name: "analyze-telemetry.yml",
      permissions: { actions: "read", contents: "read", "id-token": "write", issues: "write" },
      inputs: {},
      secrets,
    });
    assert.ok(
      findings.some(({ rule }) => rule === "reusable-workflow-contract"),
      `analyze-telemetry.yml must reject secrets ${JSON.stringify(secrets)}`,
    );
  }
});

test("recover-red-main.yml is strictly zero-LLM deterministic and enforces exact permissions", async () => {
  const valid = await auditCapabilityCaller({
    name: "recover-red-main.yml",
    permissions: {
      actions: "read",
      checks: "read",
      contents: "read",
      "id-token": "write",
      issues: "write",
      "pull-requests": "write",
    },
    inputs: {
      "run-id": "12345",
      "head-sha": "a".repeat(40),
      "workflow-name": "PR Require Checks",
      "close-cleared": false,
      "options-json": JSON.stringify({ "config-path": "automation.json" }),
    },
  });
  assert.deepEqual(valid, []);

  const withSecret = await auditCapabilityCaller({
    name: "recover-red-main.yml",
    permissions: {
      actions: "read",
      checks: "read",
      contents: "read",
      "id-token": "write",
      issues: "write",
      "pull-requests": "write",
    },
    inputs: {},
    secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
  });
  assert.ok(
    withSecret.some(({ rule }) => rule === "reusable-workflow-contract"),
    "recover-red-main.yml must reject LLM secrets",
  );
});

test("only explicit context staging omits model secrets and refuses credentials", async () => {
  const call = {
    name: "ad-hoc-agent.yml",
    permissions: {
      actions: "read",
      contents: "read",
      "id-token": "write",
      issues: "write",
      "pull-requests": "read",
    },
  };
  const credential = { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` };
  for (const [mode, secrets, valid] of [
    ["context-only", {}, true],
    ["context-only", credential, false],
    ["readonly", {}, false],
    ["readonly", credential, true],
    [undefined, {}, false],
    [undefined, credential, true],
    [`\${{ inputs.mode }}`, {}, false],
    [`\${{ inputs.mode }}`, credential, true],
  ]) {
    const inputs = mode === undefined ? {} : { mode };
    const findings = await auditCapabilityCaller({ ...call, inputs, secrets });
    assert.equal(
      findings.some(({ rule }) => rule === "reusable-workflow-contract"),
      !valid,
      JSON.stringify({ mode, secrets, findings }),
    );
  }
});

test("ad-hoc-agent.yml admits optional non-Claude provider secrets alongside automations OAuth and rejects mismatched mappings", async () => {
  const permissions = {
    actions: "read",
    contents: "read",
    "id-token": "write",
    issues: "write",
    "pull-requests": "read",
  };
  const valid = await auditCapabilityCaller({
    name: "ad-hoc-agent.yml",
    permissions,
    inputs: { capability: "custom", mode: "readonly" },
    secrets: {
      CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
      CODEX_AUTH_JSON: `\${{ secrets.CODEX_AUTH_JSON }}`,
      OPENAI_API_KEY: `\${{ secrets.OPENAI_API_KEY }}`,
      GEMINI_API_KEY: `\${{ secrets.GEMINI_API_KEY }}`,
    },
  });
  assert.deepEqual(valid, []);

  const wrongMapping = await auditCapabilityCaller({
    name: "ad-hoc-agent.yml",
    permissions,
    inputs: { capability: "custom", mode: "readonly" },
    secrets: {
      CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
      CODEX_AUTH_JSON: `\${{ secrets.REVIEWS_CODEX_AUTH_JSON }}`,
      OPENAI_API_KEY: `\${{ secrets.OPENAI_API_KEY }}`,
      GEMINI_API_KEY: `\${{ secrets.GEMINI_API_KEY }}`,
    },
  });
  assert.ok(
    wrongMapping.some(({ rule }) => rule === "reusable-workflow-contract"),
    "ad-hoc-agent.yml must reject mismatched secret expressions",
  );
});
