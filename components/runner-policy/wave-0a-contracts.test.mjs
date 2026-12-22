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
  "recover-red-main.yml",
  "research.yml",
  "review-pull-request.yml",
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

test("approvedReusableWorkflowContracts rejects all private _-prefixed workflows", () => {
  for (const privatePath of [
    "melodic-software/ci-workflows/.github/workflows/_execute-agent.yml",
    "melodic-software/ci-workflows/.github/workflows/_partitioned-agent-stage.yml",
    "melodic-software/ci-workflows/.github/workflows/_commit-investigation.yml",
    "melodic-software/other-repo/.github/workflows/_internal-helper.yml",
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

  const danglingControlDefault = structuredClone(BASE_POLICY);
  danglingControlDefault.approvedReusableWorkflowContracts[
    "melodic-software/ci-workflows/.github/workflows/merge-pull-request.yml"
  ].controlRunnerInputDefault = "ubuntu-24.04";
  assert.throws(() => validatePolicy(danglingControlDefault), /controlRunnerInputDefault/u);
});

test("all 16 capability contracts, policy metadata, sorted keys, run-checks inputs, and runner labels are valid", () => {
  assert.equal(BASE_POLICY.$schema, "./policy.schema.json");
  assert.equal(BASE_POLICY.schemaVersion, 6);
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
    [
      "runner",
      "filters",
      "detect-changes",
      "options-json",
      "run-managed-files-guard",
      "run-zizmor",
    ],
  );
  assert.ok(BASE_POLICY.approvedHostedRunnerLabels.includes("ubuntu-slim"));
  assert.ok(BASE_POLICY.approvedHostedRunnerLabels.includes("ubuntu-24.04-arm"));
  assert.ok(BASE_POLICY.fallbackLabelAllowlist.includes("ubuntu-slim"));
  assert.ok(BASE_POLICY.fallbackLabelAllowlist.includes("ubuntu-24.04-arm"));
  assert.equal(BASE_POLICY.governedReusableRunnerInput.default, "ubuntu-24.04");

  for (const file of CAPABILITY_WORKFLOWS) {
    const contract =
      BASE_POLICY.approvedReusableWorkflowContracts[
        `melodic-software/ci-workflows/.github/workflows/${file}`
      ];
    assert.ok(contract, `missing contract for ${file}`);
    assert.ok(
      contract.allowedInputs.includes(contract.runnerInput),
      `${file} must allow its runnerInput (${contract.runnerInput})`,
    );
    if (contract.controlRunnerInput) {
      assert.ok(
        contract.allowedInputs.includes(contract.controlRunnerInput),
        `${file} must allow its controlRunnerInput (${contract.controlRunnerInput})`,
      );
    }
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
  for (const label of [
    "melodic-ubuntu-24.04-x64",
    "melodic-review-ubuntu-24.04-x64",
    "melodic-codex-ubuntu-24.04-x64",
    "melodic-gemini-ubuntu-24.04-x64",
  ]) {
    assert.ok(BASE_POLICY.approvedManagedRunnerLabels.includes(label), `missing label ${label}`);
  }
});

test("capability contracts govern split agent-runner/control-runner, AGENT_CREDENTIAL, and options-json", async () => {
  assert.deepEqual(
    await auditCapabilityCaller({
      name: "explore.yml",
      permissions: {
        contents: "read",
        "id-token": "write",
        issues: "write",
      },
      inputs: {
        "agent-runner": "melodic-codex-ubuntu-24.04-x64",
        "control-runner": "melodic-ubuntu-24.04-x64",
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
    inputs: {
      "agent-runner": "melodic-codex-ubuntu-24.04-x64",
      "control-runner": "melodic-ubuntu-24.04-x64",
      stage: "review",
    },
    secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
  });
  assert.ok(
    retiredStageFindings.some(({ rule }) => rule === "runner-target-contract"),
    "retired run-agent-stage.yml must fail closed for callers",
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
        "options-json": JSON.stringify({
          traceparent: "00-0123456789abcdef0123456789abcdef-1111222233334444-01",
        }),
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

test("controlRunnerInput fails closed for all callers when omitted without a default, and routes secondary targets through privilegedHostedRequirement", async () => {
  for (const [visibility, selfHostedCi] of [
    ["public", false],
    ["private", true],
  ]) {
    const omittedControl = await auditCapabilityCaller({
      name: "review-pull-request.yml",
      permissions: {
        contents: "read",
        "id-token": "write",
        issues: "write",
        "pull-requests": "write",
      },
      inputs: {
        "agent-runner": "ubuntu-24.04",
        "pr-number": "42",
      },
      secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
      visibility,
      selfHostedCi,
    });
    assert.ok(
      omittedControl.some(
        ({ rule, message }) =>
          rule === "runner-target-contract" && message.includes("control-runner"),
      ),
      `expected omitted control-runner to fail closed for ${visibility}`,
    );
  }

  const root = await mkdtemp(path.join(tmpdir(), "wave0a-secondary-privileged-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility: "private",
        selfHostedCi: true,
        exceptions: {},
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(root, ".github", "workflows", "on-pull-request.yml"),
    `name: On Pull Request
on: pull_request
permissions: {}
jobs:
  split-hosted-agent-local-control:
    name: Split Hosted Agent Local Control
    uses: melodic-software/ci-workflows/.github/workflows/review-pull-request.yml@main
    permissions:
      contents: read
      id-token: write
      issues: write
      pull-requests: write
    with:
      agent-runner: ubuntu-24.04
      control-runner: melodic-ubuntu-24.04-x64
      pr-number: "42"
    secrets:
      AGENT_CREDENTIAL: \${{ secrets.AGENT_CREDENTIAL }}
`,
  );
  const splitFindings = await auditRepository({
    root,
    githubRepository: "melodic-software/standards",
    repositoryVisibility: "private",
  });
  assert.ok(
    splitFindings.some(({ rule }) => rule === "privileged-hosted-only"),
    `expected privileged-hosted-only on hosted agent + local control with write permissions, got ${JSON.stringify(splitFindings)}`,
  );

  const managedAgentHostedControlRoot = await mkdtemp(
    path.join(tmpdir(), "wave0a-managed-agent-hosted-control-"),
  );
  temporaryRoots.push(managedAgentHostedControlRoot);
  await mkdir(path.join(managedAgentHostedControlRoot, ".github", "workflows"), {
    recursive: true,
  });
  await writeFile(
    path.join(managedAgentHostedControlRoot, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility: "private",
        selfHostedCi: true,
        exceptions: {
          ".github/workflows/on-pull-request.yml#split-managed-agent-hosted-control": {
            reason: "privileged-control-plane",
            justification: "Hosted control plane coordinates split review run.",
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(managedAgentHostedControlRoot, ".github", "workflows", "on-pull-request.yml"),
    `name: On Pull Request
on: pull_request
permissions: {}
jobs:
  split-managed-agent-hosted-control:
    name: Split Managed Agent Hosted Control
    uses: melodic-software/ci-workflows/.github/workflows/review-pull-request.yml@main
    permissions:
      contents: read
      id-token: write
      issues: write
      pull-requests: write
    with:
      agent-runner: melodic-codex-ubuntu-24.04-x64
      control-runner: ubuntu-24.04
      pr-number: "42"
    secrets:
      AGENT_CREDENTIAL: \${{ secrets.AGENT_CREDENTIAL }}
`,
  );
  assert.deepEqual(
    await auditRepository({
      root: managedAgentHostedControlRoot,
      githubRepository: "melodic-software/standards",
      repositoryVisibility: "private",
    }),
    [],
  );
});

test("governed agent-runner and control-runner forwarding expressions pass when declared on workflow_call-exclusive wrappers", async () => {
  const publicRoot = await mkdtemp(path.join(tmpdir(), "wave0a-forwarding-public-"));
  temporaryRoots.push(publicRoot);
  await mkdir(path.join(publicRoot, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(publicRoot, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility: "public",
        selfHostedCi: false,
        exceptions: {},
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(publicRoot, ".github", "workflows", "pr-review-forwarder.yml"),
    `name: PR Review Forwarder
on:
  workflow_call:
    inputs:
      agent-runner:
        type: string
        required: true
      control-runner:
        type: string
        required: false
        default: ubuntu-24.04
      pr-number:
        type: string
        required: true
    secrets:
      AGENT_CREDENTIAL:
        required: true
permissions: {}
jobs:
  forward-review:
    name: Forward Review
    uses: melodic-software/ci-workflows/.github/workflows/review-pull-request.yml@main
    permissions:
      contents: read
      id-token: write
      issues: write
      pull-requests: write
    with:
      agent-runner: \${{ inputs.agent-runner }}
      control-runner: \${{ inputs.control-runner }}
      pr-number: \${{ inputs.pr-number }}
    secrets:
      AGENT_CREDENTIAL: \${{ secrets.AGENT_CREDENTIAL }}
`,
  );
  const cleanPublicFindings = await auditRepository({
    root: publicRoot,
    githubRepository: "melodic-software/standards",
    repositoryVisibility: "public",
  });
  assert.deepEqual(cleanPublicFindings, []);

  const root = await mkdtemp(path.join(tmpdir(), "wave0a-forwarding-private-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility: "private",
        selfHostedCi: true,
        exceptions: {},
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(root, ".github", "workflows", "pr-local-runners.yml"),
    `name: PR Local Runners
on:
  workflow_call:
    inputs:
      agent-runner:
        type: string
        required: true
      control-runner:
        type: string
        required: false
        default: ubuntu-24.04
permissions: {}
jobs:
  agent-step:
    name: Agent Step
    permissions:
      contents: read
    runs-on: \${{ inputs.agent-runner }}
    steps: []
  control-step:
    name: Control Step
    permissions:
      contents: read
    runs-on: \${{ inputs.control-runner }}
    steps: []
`,
  );
  const cleanPrivateFindings = await auditRepository({
    root,
    githubRepository: "melodic-software/standards",
    repositoryVisibility: "private",
  });
  assert.deepEqual(cleanPrivateFindings, []);

  await writeFile(
    path.join(root, ".github", "workflows", "pr-local-runners.yml"),
    `name: PR Local Runners
on:
  workflow_call:
    inputs:
      agent-runner:
        type: string
        required: false
        default: melodic-codex-ubuntu-24.04-x64
      control-runner:
        type: string
        required: true
permissions: {}
jobs:
  agent-step:
    name: Agent Step
    permissions:
      contents: read
    runs-on: \${{ inputs.agent-runner }}
    steps: []
`,
  );
  const unsafeDefaultFindings = await auditRepository({
    root,
    githubRepository: "melodic-software/standards",
    repositoryVisibility: "private",
  });
  assert.ok(
    unsafeDefaultFindings.some(({ rule }) => rule === "runner-target-contract"),
    "expected managed default on agent-runner forwarding input to fail closed",
  );

  const localEdgeRoot = await mkdtemp(path.join(tmpdir(), "wave0a-local-edge-"));
  temporaryRoots.push(localEdgeRoot);
  await mkdir(path.join(localEdgeRoot, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(localEdgeRoot, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility: "private",
        selfHostedCi: true,
        exceptions: {},
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(localEdgeRoot, ".github", "workflows", "helper.yml"),
    `name: Helper
on:
  workflow_call:
    inputs:
      agent-runner:
        type: string
        required: false
        default: ubuntu-24.04
permissions: {}
jobs:
  agent:
    name: Agent
    permissions:
      contents: read
    runs-on: \${{ inputs.agent-runner }}
    steps: []
`,
  );
  await writeFile(
    path.join(localEdgeRoot, ".github", "workflows", "on-push.yml"),
    `name: On Push
on: push
permissions: {}
jobs:
  call-without-with:
    name: Call Without With
    uses: ./.github/workflows/helper.yml
`,
  );
  const privateNoWith = await auditRepository({
    root: localEdgeRoot,
    githubRepository: "melodic-software/standards",
    repositoryVisibility: "private",
  });
  assert.deepEqual(
    privateNoWith.map(({ rule }) => rule),
    ["hosted-exception-required"],
    "defaulting to hosted ubuntu-24.04 on private repo requires a hosted exception cleanly without crashing",
  );
  await writeFile(
    path.join(localEdgeRoot, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility: "public",
        selfHostedCi: false,
        exceptions: {},
      },
      null,
      2,
    )}\n`,
  );
  assert.deepEqual(
    await auditRepository({
      root: localEdgeRoot,
      githubRepository: "melodic-software/standards",
      repositoryVisibility: "public",
    }),
    [],
  );
  await writeFile(
    path.join(localEdgeRoot, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility: "private",
        selfHostedCi: true,
        exceptions: {},
      },
      null,
      2,
    )}\n`,
  );

  await writeFile(
    path.join(localEdgeRoot, ".github", "workflows", "helper.yml"),
    `name: Helper
on:
  workflow_call:
    inputs:
      runner:
        type: string
        required: true
      control-runner:
        type: string
        required: true
permissions: {}
jobs:
  agent:
    name: Agent
    permissions:
      contents: read
    runs-on: \${{ inputs.runner }}
    steps: []
  control:
    name: Control
    permissions:
      contents: read
    runs-on: \${{ inputs.control-runner }}
    steps: []
`,
  );
  await writeFile(
    path.join(localEdgeRoot, ".github", "workflows", "on-push.yml"),
    `name: On Push
on: push
permissions: {}
jobs:
  mixed-local:
    name: Mixed Local
    uses: ./.github/workflows/helper.yml
    with:
      runner: ubuntu-24.04
      control-runner: \${{ inputs.unapproved }}
`,
  );
  const mixedFindings = await auditRepository({
    root: localEdgeRoot,
    githubRepository: "melodic-software/standards",
    repositoryVisibility: "private",
  });
  assert.ok(
    mixedFindings.some(({ rule }) => rule === "runner-target-contract"),
    `expected runner alongside control-runner to audit secondary input, got ${JSON.stringify(mixedFindings)}`,
  );
});

test("analyze-telemetry.yml is strictly zero-LLM deterministic and rejects AGENT_CREDENTIAL or LLM secrets", async () => {
  const telemetryContract =
    BASE_POLICY.approvedReusableWorkflowContracts[
      "melodic-software/ci-workflows/.github/workflows/analyze-telemetry.yml"
    ];
  assert.equal(telemetryContract.runnerInput, "runner");
  assert.equal(Object.hasOwn(telemetryContract, "controlRunnerInput"), false);
  assert.deepEqual(telemetryContract.allowedSecrets, {});
  assert.deepEqual(telemetryContract.allowedInputs, [
    "runner",
    "lookback-days",
    "broker-url",
    "broker-audience",
    "traceparent",
    "config-path",
  ]);

  assert.deepEqual(
    await auditCapabilityCaller({
      name: "analyze-telemetry.yml",
      permissions: { actions: "read", contents: "read", "id-token": "write", issues: "write" },
      inputs: {
        runner: "melodic-ubuntu-24.04-x64",
        "lookback-days": "14",
        "config-path": "automation.json",
      },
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
      inputs: { runner: "melodic-ubuntu-24.04-x64" },
      secrets,
    });
    assert.ok(
      findings.some(({ rule }) => rule === "runner-target-contract"),
      `analyze-telemetry.yml must reject secrets ${JSON.stringify(secrets)}`,
    );
  }
});

test("ubuntu-slim clears control-runner with privileged-control-plane and stays gated without it", async () => {
  const withoutException = await auditCapabilityCaller({
    name: "review-pull-request.yml",
    permissions: {
      contents: "read",
      "id-token": "write",
      issues: "write",
      "pull-requests": "write",
    },
    inputs: {
      "agent-runner": "melodic-codex-ubuntu-24.04-x64",
      "control-runner": "ubuntu-slim",
      "pr-number": "42",
    },
    secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
  });
  assert.ok(withoutException.some(({ rule }) => rule === "hosted-exception-required"));

  const root = await mkdtemp(path.join(tmpdir(), "wave0a-ubuntu-slim-control-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility: "private",
        selfHostedCi: true,
        exceptions: {
          ".github/workflows/on-pull-request.yml#slim-control": {
            reason: "privileged-control-plane",
            justification: "Short control plane coordination runs on ubuntu-slim.",
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(root, ".github", "workflows", "on-pull-request.yml"),
    `name: On Pull Request
on: pull_request
permissions: {}
jobs:
  slim-control:
    name: Slim Control
    uses: melodic-software/ci-workflows/.github/workflows/review-pull-request.yml@main
    permissions:
      contents: read
      id-token: write
      issues: write
      pull-requests: write
    with:
      agent-runner: melodic-codex-ubuntu-24.04-x64
      control-runner: ubuntu-slim
      pr-number: "42"
    secrets:
      AGENT_CREDENTIAL: \${{ secrets.AGENT_CREDENTIAL }}
`,
  );
  assert.deepEqual(
    await auditRepository({
      root,
      githubRepository: "melodic-software/standards",
      repositoryVisibility: "private",
    }),
    [],
  );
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
      runner: "melodic-ubuntu-24.04-x64",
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
    inputs: {
      runner: "melodic-ubuntu-24.04-x64",
    },
    secrets: { AGENT_CREDENTIAL: `\${{ secrets.AGENT_CREDENTIAL }}` },
  });
  assert.ok(
    withSecret.some(({ rule }) => rule === "runner-target-contract"),
    "recover-red-main.yml must reject LLM secrets",
  );
});
