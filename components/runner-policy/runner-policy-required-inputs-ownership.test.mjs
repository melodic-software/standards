import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { ConfigurationError } from "./runner-policy.mjs";
import {
  BASE_POLICY,
  createTestHarness,
  FLEET_CLAUDE_REVIEW_REFERENCE,
  FLEET_LABEL,
  FLEET_REVIEW_LABEL,
  FLEET_WORKFLOW,
  pathOf,
  REUSABLE_REFERENCE,
} from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

test("GITHUB_REPOSITORY owner evidence must match reviewed inventory", async () => {
  const workflow = FLEET_WORKFLOW;
  const root = await repository({
    repositoryOwner: "melodic-software",
    workflows: { "ci.yml": workflow },
  });
  await writeFile(
    path.join(root, "runner-policy-policy.json"),
    `${JSON.stringify(BASE_POLICY, null, 2)}\n`,
  );
  assert.deepEqual(await audit(root, { githubRepository: "melodic-software/standards" }), []);
  await assert.rejects(
    () => audit(root, { githubRepository: "kyle-sexton/standards" }),
    /GITHUB_REPOSITORY owner evidence is kyle-sexton.*declares melodic-software/,
  );
});

test("malformed repository ownership evidence fails closed", async () => {
  for (const repositoryOwner of [
    "Melodic-Software",
    "melodic/software",
    " melodic-software",
    "owner-",
    "owner--name",
  ]) {
    const root = await repository({ repositoryOwner });
    await assert.rejects(
      () => audit(root),
      /repository config\.repositoryOwner must match pattern/,
    );
  }
  const root = await repository({ repositoryOwner: "melodic-software" });
  for (const githubRepository of [
    "not-a-repository",
    "owner-/repository",
    "owner--name/repository",
  ]) {
    await assert.rejects(
      () => audit(root, { githubRepository }),
      /GITHUB_REPOSITORY evidence must be an owner\/repository name/,
    );
  }
});

test("hosted matrix expression policy remains required, unique, and structurally exact", async () => {
  const omittedRoot = await repository({
    policyOverrides: { hostedMatrixExpressions: undefined },
  });
  await assert.rejects(
    () => audit(omittedRoot),
    (error) =>
      error instanceof ConfigurationError &&
      error.message === "policy must have required property 'hostedMatrixExpressions'",
  );

  for (const hostedMatrixExpressions of [
    [`\${{ matrix.os }}`, `\${{ matrix.os }}`],
    [`\${{ matrix.os || 'ubuntu-24.04' }}`],
  ]) {
    const root = await repository({ policyOverrides: { hostedMatrixExpressions } });
    await assert.rejects(
      () => audit(root),
      (error) =>
        error instanceof ConfigurationError &&
        error.message.startsWith("policy.hostedMatrixExpressions"),
    );
  }
});

test("a claude-review caller routes to the review tier without findings", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
          routing: "runner-input",
          runnerInput: "runner",
          allowedInputs: ["runner", "skip-actors"],
          allowedSecrets: {
            CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
          },
          allowedCallerPermissions: {
            contents: "read",
            "pull-requests": "write",
            "id-token": "write",
          },
        },
      },
    },
    workflows: {
      "claude-review.yml": `jobs:\n  review:\n    permissions:\n      contents: read\n      pull-requests: write\n      id-token: write\n    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}\n    with:\n      runner: ${FLEET_REVIEW_LABEL}\n      skip-actors: "dependabot[bot]"\n    secrets:\n      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}\n`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("repository-required reusable inputs fail when a configured input is absent", async () => {
  const contract = {
    routing: "runner-input",
    runnerInput: "runner",
    allowedInputs: ["runner", "skip-actors"],
    allowedSecrets: {
      CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
    },
    allowedCallerPermissions: {
      contents: "read",
      "pull-requests": "write",
      "id-token": "write",
    },
  };
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
    },
    requiredReusableCallInputs: {
      ".github/workflows/claude-review.yml#review": {
        requiredInputs: ["skip-actors"],
        justification:
          "The security lane must keep an explicit skip-actors list so a re-pin cannot silently widen the exception.",
      },
    },
    workflows: {
      "claude-review.yml": `permissions: read-all
jobs:
  review:
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  const findings = await audit(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "required-reusable-call-input");
  assert.match(
    findings[0].message,
    /omits repository-required inputs: skip-actors \(configured at \.github\/workflows\/claude-review\.yml#review\)/,
  );
});

test("repository-required reusable inputs are presence-only", async () => {
  const contract = {
    routing: "runner-input",
    runnerInput: "runner",
    allowedInputs: ["runner", "skip-actors"],
    allowedSecrets: {
      CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
    },
    allowedCallerPermissions: {
      contents: "read",
      "pull-requests": "write",
      "id-token": "write",
    },
  };
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
    },
    requiredReusableCallInputs: {
      ".github/workflows/claude-review.yml#review": {
        requiredInputs: ["skip-actors"],
        justification:
          "Presence makes a widening edit visible even when the widened value is spelled out explicitly.",
      },
    },
    workflows: {
      "claude-review.yml": `permissions: read-all
jobs:
  review:
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
      skip-actors: dependabot[bot],claude[bot],melodic-ai[bot],melodic-standards-sync[bot]
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("repository-required reusable inputs pass when every configured input is present", async () => {
  const contract = {
    routing: "runner-input",
    runnerInput: "runner",
    allowedInputs: ["runner", "skip-actors"],
    allowedSecrets: {
      CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
    },
    allowedCallerPermissions: {
      contents: "read",
      "pull-requests": "write",
      "id-token": "write",
    },
  };
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
    },
    requiredReusableCallInputs: {
      ".github/workflows/claude-review.yml#review": {
        requiredInputs: ["skip-actors"],
        justification:
          "The security lane must keep an explicit skip-actors list so a re-pin cannot silently widen the exception.",
      },
    },
    workflows: {
      "claude-review.yml": `permissions: read-all
jobs:
  review:
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
      skip-actors: dependabot[bot],melodic-standards-sync[bot]
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("required reusable call input inventory drift fails", async () => {
  const root = await repository({
    requiredReusableCallInputs: {
      ".github/workflows/ci.yml#review": {
        requiredInputs: ["skip-actors"],
        justification: "This intentionally exercises required input inventory drift.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    uses: ${REUSABLE_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["required-reusable-call-input-drift"],
  );
});

test("required reusable call inputs must name inputs admitted by the reviewed contract", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
          routing: "runner-input",
          runnerInput: "runner",
          allowedInputs: ["runner"],
          allowedSecrets: {},
        },
      },
    },
    requiredReusableCallInputs: {
      ".github/workflows/claude-review.yml#review": {
        requiredInputs: ["skip-actors"],
        justification: "This intentionally exercises contract admission.",
      },
    },
    workflows: {
      "claude-review.yml": `permissions: read-all
jobs:
  review:
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
      skip-actors: dependabot[bot]
`,
    },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message.includes(
        "requiredReusableCallInputs .github/workflows/claude-review.yml#review names input skip-actors, which is not in the reviewed contract",
      ),
  );
});

test("repository-required reusable inputs ignore repository-local wrapper calls", async () => {
  const contract = {
    routing: "runner-input",
    runnerInput: "runner",
    allowedInputs: ["runner", "skip-actors"],
    allowedSecrets: {
      CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
    },
    allowedCallerPermissions: {
      contents: "read",
      "pull-requests": "write",
      "id-token": "write",
    },
  };
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
    },
    requiredReusableCallInputs: {
      ".github/workflows/claude-review.yml#review": {
        requiredInputs: ["skip-actors"],
        justification:
          "The security lane must keep an explicit skip-actors list on the cross-repository contract call.",
      },
    },
    workflows: {
      "review-wrapper.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
      skip-actors:
        type: string
        default: dependabot[bot]
jobs:
  wrapped:
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: \${{ inputs.runner }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
      "claude-review.yml": `permissions: read-all
jobs:
  review:
    uses: ./.github/workflows/review-wrapper.yml
    with:
      runner: ${FLEET_LABEL}
      skip-actors: dependabot[bot],melodic-standards-sync[bot]
`,
    },
  });
  const findings = await audit(root);
  assert.ok(
    findings.some(({ rule }) => rule === "required-reusable-call-input-drift"),
    "a local wrapper must not consume a cross-repository required-input entry",
  );
  assert.match(
    findings.find(({ rule }) => rule === "required-reusable-call-input-drift").message,
    /configured requiredReusableCallInputs entry \.github\/workflows\/claude-review\.yml#review is unused/,
  );
});

test("reusable workflow caller passes the approved runner input", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all\njobs:\n  test:\n    uses: ${REUSABLE_REFERENCE}\n    with:\n      runner: ${FLEET_LABEL}\n`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("reviewed runner-input workflow may receive one exact local permission boundary", async () => {
  const localPermissions = {
    contents: "read",
    "pull-requests": "write",
    "id-token": "write",
  };
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
          routing: "runner-input",
          runnerInput: "runner",
          allowedInputs: ["runner", "skip-actors"],
          allowedSecrets: {
            CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
          },
          allowedCallerPermissions: localPermissions,
        },
      },
    },
    workflows: {
      "claude-review.yml": `permissions: read-all
jobs:
  review:
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
      skip-actors: dependabot[bot]
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("the reviewed caller permission waiver applies only to fleet-routed calls", async () => {
  const contract = {
    routing: "runner-input",
    runnerInput: "runner",
    allowedInputs: ["runner", "skip-actors"],
    allowedSecrets: {
      CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
    },
    allowedCallerPermissions: {
      contents: "read",
      "pull-requests": "write",
      "id-token": "write",
    },
  };
  const permissions = `    permissions:
      contents: read
      pull-requests: write
      id-token: write
`;

  const fleetRouted = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
    },
    workflows: {
      "claude-review.yml": `permissions: read-all
jobs:
  review:
${permissions}    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
      skip-actors: dependabot[bot]
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  assert.deepEqual(await audit(fleetRouted), [], "fleet-routed call must still waive cleanly");

  const fixedHostedNoException = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
    },
    workflows: {
      "claude-review.yml": `permissions: read-all
jobs:
  review:
${permissions}    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ubuntu-24.04
      skip-actors: dependabot[bot]
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  assert.ok(
    (await audit(fixedHostedNoException)).some(
      ({ rule, message }) =>
        rule === "hosted-exception-required" && message.includes("privileged-control-plane"),
    ),
    "fixed-hosted caller with write and id-token permissions must still demand a privileged-control-plane exception",
  );

  const fixedHostedWrongCategory = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
    },
    exceptions: {
      ".github/workflows/claude-review.yml#review": {
        reason: "docker-socket",
        justification: "This intentionally exercises privilege-category validation.",
      },
    },
    workflows: {
      "claude-review.yml": `permissions: read-all
jobs:
  review:
${permissions}    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ubuntu-24.04
      skip-actors: dependabot[bot]
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  assert.deepEqual(
    (await audit(fixedHostedWrongCategory)).map(({ rule }) => rule),
    ["hosted-exception-category"],
    "a fixed-hosted write/id-token caller must not be satisfied by the weaker docker-socket category",
  );

  const fixedHostedCorrectCategory = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
    },
    exceptions: {
      ".github/workflows/claude-review.yml#review": {
        reason: "privileged-control-plane",
        justification: "Fixed hosted claude-review caller retains write and id-token scopes.",
      },
    },
    workflows: {
      "claude-review.yml": `permissions: read-all
jobs:
  review:
${permissions}    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ubuntu-24.04
      skip-actors: dependabot[bot]
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  assert.deepEqual(
    await audit(fixedHostedCorrectCategory),
    [],
    "the exact privileged-control-plane category must clear the finding",
  );
});

test("runner-input local permission boundary rejects every caller permission drift", async () => {
  for (const permissions of [
    "contents: read\n      pull-requests: write",
    "contents: read\n      pull-requests: write\n      id-token: write\n      issues: write",
    "contents: write\n      pull-requests: write\n      id-token: write",
  ]) {
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
            routing: "runner-input",
            runnerInput: "runner",
            allowedInputs: ["runner"],
            allowedSecrets: {
              CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
            },
            allowedCallerPermissions: {
              contents: "read",
              "pull-requests": "write",
              "id-token": "write",
            },
          },
        },
      },
      workflows: {
        "claude-review.yml": `permissions: read-all
jobs:
  review:
    permissions:
      ${permissions}
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
      },
    });
    assert.ok(
      (await audit(root)).some(({ rule }) => rule === "runner-target-contract"),
      permissions,
    );
  }
});
