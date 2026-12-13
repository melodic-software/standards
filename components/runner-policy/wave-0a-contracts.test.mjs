import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { ConfigurationError } from "./policy-input.mjs";
import { auditRepository } from "./runner-policy.mjs";
import { validatePolicy } from "./slices/policy-validation.mjs";
import { BASE_POLICY } from "./test-helpers.mjs";

const HERE = import.meta.dirname;
const SCHEMA = JSON.parse(readFileSync(path.join(HERE, "policy.schema.json"), "utf8"));
const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
const validateSchema = ajv.compile(SCHEMA);
const temporaryRoots = [];

test.after(async () => {
  await Promise.all(temporaryRoots.map((root) => rm(root, { force: true, recursive: true })));
});

const CAPABILITY_WORKFLOWS = [
  "admit-work-items.yml",
  "analyze-telemetry.yml",
  "explore.yml",
  "implement-work-item.yml",
  "merge-pull-request.yml",
  "research.yml",
  "review-pull-request.yml",
  "run-agent-stage.yml",
  "run-checks.yml",
  "run-mutation-tests.yml",
  "scan-architecture.yml",
  "simplify-code.yml",
  "tidy-code.yml",
  "triage-work-item.yml",
  "unblock-pull-request.yml",
  "verify-trigger.yml",
];

async function auditCapabilityCaller({
  name,
  permissions,
  inputs,
  secrets = {},
  visibility = "private",
  selfHostedCi = true,
}) {
  const root = await mkdtemp(path.join(tmpdir(), "wave0a-runner-policy-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility,
        selfHostedCi,
        exceptions: {},
      },
      null,
      2,
    )}\n`,
  );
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
    uses: melodic-software/ci-workflows/.github/workflows/${name}@main
    permissions:
${permLines}
    with:
${inputLines}
${secretLines ? `    secrets:\n${secretLines}\n` : ""}`;
  await writeFile(path.join(root, ".github", "workflows", "on-pull-request.yml"), workflow);
  return auditRepository({
    root,
    githubRepository: "melodic-software/standards",
    repositoryVisibility: visibility,
  });
}

test("approvedReusableWorkflowContracts rejects private _-prefixed workflows except _factory-gate.yml bridge", () => {
  for (const privatePath of [
    "melodic-software/ci-workflows/.github/workflows/_agent-leg.yml",
    "melodic-software/ci-workflows/.github/workflows/_partitioned-agent-stage.yml",
    "melodic-software/ci-workflows/.github/workflows/_dossier-commit.yml",
    "melodic-software/other-repo/.github/workflows/_factory-gate.yml",
  ]) {
    const mutated = structuredClone(BASE_POLICY);
    mutated.approvedReusableWorkflowContracts[privatePath] = {
      routing: "runner-input",
      runnerInput: "runner",
      allowedInputs: ["runner"],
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
  assert.ok(
    Object.hasOwn(
      BASE_POLICY.approvedReusableWorkflowContracts,
      "melodic-software/ci-workflows/.github/workflows/_factory-gate.yml",
    ),
  );
});

test("all 16 capability contracts and Codex/Gemini local runner labels are registered and schema-valid", () => {
  assert.equal(validateSchema(BASE_POLICY), true, ajv.errorsText(validateSchema.errors));
  for (const file of CAPABILITY_WORKFLOWS) {
    assert.ok(
      Object.hasOwn(
        BASE_POLICY.approvedReusableWorkflowContracts,
        `melodic-software/ci-workflows/.github/workflows/${file}`,
      ),
      `missing contract for ${file}`,
    );
  }
  for (const label of [
    "melodic-ubuntu-24.04-x64",
    "melodic-review-ubuntu-24.04-x64",
    "melodic-codex-ubuntu-24.04-x64",
    "melodic-gemini-ubuntu-24.04-x64",
  ]) {
    assert.ok(BASE_POLICY.approvedManagedRunnerLabels.includes(label), `missing label ${label}`);
  }
});

test("capability contracts govern split agent-runner/control-runner, AGENT_CREDENTIAL, sandbox inputs, and traceparent", async () => {
  assert.deepEqual(
    await auditCapabilityCaller({
      name: "run-agent-stage.yml",
      permissions: {
        actions: "read",
        checks: "read",
        contents: "write",
        "id-token": "write",
        issues: "write",
        "pull-requests": "write",
      },
      inputs: {
        "agent-runner": "melodic-codex-ubuntu-24.04-x64",
        "control-runner": "melodic-ubuntu-24.04-x64",
        stage: "review",
        tier: "standard",
        workload: "code-review",
        preamble: "Review diff strictly.",
        "plugin-dirs": '["plugins/review"]',
        "block-outside-reads": true,
        traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      },
      secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
    }),
    [],
  );

  assert.deepEqual(
    await auditCapabilityCaller({
      name: "review-pull-request.yml",
      permissions: {
        contents: "read",
        "id-token": "write",
        issues: "write",
        "pull-requests": "write",
      },
      inputs: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        "pr-number": "42",
      },
      secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
      visibility: "public",
      selfHostedCi: false,
    }),
    [],
  );

  const hostedControlOnPrivate = await auditCapabilityCaller({
    name: "review-pull-request.yml",
    permissions: {
      contents: "read",
      "id-token": "write",
      issues: "write",
      "pull-requests": "write",
    },
    inputs: {
      "agent-runner": "melodic-codex-ubuntu-24.04-x64",
      "control-runner": "ubuntu-24.04",
      "pr-number": "42",
    },
    secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
  });
  assert.ok(hostedControlOnPrivate.some(({ rule }) => rule === "hosted-exception-required"));

  const expressionLeakControl = await auditCapabilityCaller({
    name: "review-pull-request.yml",
    permissions: {
      contents: "read",
      "id-token": "write",
      issues: "write",
      "pull-requests": "write",
    },
    inputs: {
      "agent-runner": "ubuntu-24.04",
      "control-runner": `\${{ inputs.runner }}`,
      "pr-number": "42",
    },
    secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
    visibility: "public",
    selfHostedCi: false,
  });
  assert.ok(expressionLeakControl.some(({ rule }) => rule === "runner-target-contract"));

  assert.deepEqual(
    await auditCapabilityCaller({
      name: "merge-pull-request.yml",
      permissions: { contents: "read", "id-token": "write" },
      inputs: {
        runner: "melodic-ubuntu-24.04-x64",
        "pr-number": "42",
        "head-sha": "a".repeat(40),
        "pipeline-outcome": "pass",
        traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      },
    }),
    [],
  );

  const badControl = await auditCapabilityCaller({
    name: "review-pull-request.yml",
    permissions: {
      contents: "read",
      "id-token": "write",
      issues: "write",
      "pull-requests": "write",
    },
    inputs: {
      "agent-runner": "melodic-gemini-ubuntu-24.04-x64",
      "control-runner": "ubuntu-latest",
      "pr-number": "42",
    },
    secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
  });
  assert.ok(badControl.some(({ rule }) => rule === "explicit-hosted-runner"));

  const leakedSecret = await auditCapabilityCaller({
    name: "verify-trigger.yml",
    permissions: { actions: "read", contents: "read", issues: "read" },
    inputs: { runner: "ubuntu-24.04" },
    secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
    visibility: "public",
    selfHostedCi: false,
  });
  assert.ok(leakedSecret.some(({ rule }) => rule === "runner-target-contract"));
});
