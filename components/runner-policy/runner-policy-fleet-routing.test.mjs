import assert from "node:assert/strict";
import test from "node:test";

import { ConfigurationError } from "./runner-policy.mjs";
import {
  BASE_POLICY,
  createTestHarness,
  FLEET_CLAUDE_REVIEW_REFERENCE,
  FLEET_LABEL,
  FLEET_REVIEW_LABEL,
  FLEET_WORKFLOW,
  HISTORICAL_CONTRACTS,
  HOSTED_WORKFLOW,
  pathOf,
  REUSABLE_REFERENCE,
} from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

const FLEET_LANE_CONTRACT = {
  routing: "runner-input",
  runnerInput: "runner",
  allowedInputs: ["runner", "pr-number", "timeout-minutes"],
  allowedSecrets: {
    CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
  },
  allowedCallerPermissions: {
    contents: "read",
    "pull-requests": "write",
    "id-token": "write",
  },
};

test("an enrolled private repository may name the governed fleet label directly", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("an enrolled internal repository routes to the governed fleet label and enforces hosted exceptions", async () => {
  const fleetRoot = await repository({
    visibility: "internal",
    selfHostedCi: true,
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  assert.deepEqual(await audit(fleetRoot, { repositoryVisibility: "internal" }), []);

  const hostedWithoutException = await repository({
    visibility: "internal",
    selfHostedCi: true,
    workflows: {
      "ci.yml": HOSTED_WORKFLOW,
    },
  });
  const findings = await audit(hostedWithoutException, { repositoryVisibility: "internal" });
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-required"],
  );
  assert.match(findings[0].message, /eligible internal job/u);

  const hostedDisabled = await repository({
    visibility: "internal",
    selfHostedCi: false,
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  const disabledRules = (await audit(hostedDisabled, { repositoryVisibility: "internal" })).map(
    ({ rule }) => rule,
  );
  assert.ok(disabledRules.includes("self-hosted-routing-disabled"));

  const hostedOnlyInternal = await repository({
    visibility: "internal",
    selfHostedCi: false,
    workflows: {
      "ci.yml": HOSTED_WORKFLOW,
    },
  });
  assert.deepEqual(await audit(hostedOnlyInternal, { repositoryVisibility: "internal" }), []);
});

test("an unreviewed near-miss of the fleet label is not admitted on an enrolled repository", async () => {
  for (const target of [
    "melodic-totally-unreviewed-ubuntu-24.04-x64",
    "melodic-review-ubuntu-24.04-x64-shadow",
    "kyle-ubuntu-24.04-x64",
    "bogus/melodic-review-ubuntu-24.04-x64",
    "melodic-review-ubuntu-24.04-x64!",
    ` ${FLEET_LABEL}`,
    `${FLEET_LABEL} `,
  ]) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all\njobs:\n  test:\n    runs-on: ${JSON.stringify(target)}\n    steps: []\n`,
      },
    });
    const rules = (await audit(root)).map(({ rule }) => rule);
    assert.deepEqual(rules, ["hosted-exception-required", "raw-self-hosted-label"], target);
  }
});

const FLEET_EXPRESSIONS = [
  `\${{ vars.PRIVATE_CI_RUNNER || '${FLEET_LABEL}' }}`,
  `\${{ vars.PRIVATE_CI_CONTROL_RUNNER || '${FLEET_LABEL}' }}`,
  `\${{ vars.PRIVATE_CI_REVIEW_RUNNER || '${FLEET_REVIEW_LABEL}' }}`,
];

function expressionWorkflows(target) {
  const runner = JSON.stringify(target);
  return {
    "ci.yml": `permissions: read-all
jobs:
  direct:
    runs-on: ${runner}
    steps: []
  external:
    uses: ${REUSABLE_REFERENCE}
    with:
      runner: ${runner}
  local:
    uses: ./.github/workflows/local.yml
    with:
      runner: ${runner}
`,
    "local.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        required: true
permissions: read-all
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
  };
}

test("only the three approved runner expressions stand in for a fleet label", async () => {
  assert.deepEqual(BASE_POLICY.approvedManagedRunnerExpressions, FLEET_EXPRESSIONS);
  for (const expression of FLEET_EXPRESSIONS) {
    for (const visibility of ["private", "internal"]) {
      const root = await repository({ visibility, workflows: expressionWorkflows(expression) });
      assert.deepEqual(await audit(root), [], `${visibility} ${expression}`);
    }
  }
});

test("a near-miss of an approved runner expression is refused on every route", async () => {
  for (const target of [
    `\${{ vars.PRIVATE_CI_RUNNER || '${FLEET_REVIEW_LABEL}' }}`,
    `\${{ vars.PRIVATE_CI_REVIEW_RUNNER || '${FLEET_LABEL}' }}`,
    `\${{ vars.PRIVATE_CI_OTHER_RUNNER || '${FLEET_LABEL}' }}`,
    `\${{ vars.private_ci_runner || '${FLEET_LABEL}' }}`,
    `\${{ env.PRIVATE_CI_RUNNER || '${FLEET_LABEL}' }}`,
    `\${{ vars.PRIVATE_CI_RUNNER || 'ubuntu-24.04' }}`,
    `\${{ vars.PRIVATE_CI_RUNNER || vars.PRIVATE_CI_CONTROL_RUNNER || '${FLEET_LABEL}' }}`,
    `\${{ vars.PRIVATE_CI_RUNNER && '${FLEET_LABEL}' }}`,
    `\${{ vars.PRIVATE_CI_RUNNER }}`,
    `\${{vars.PRIVATE_CI_RUNNER || '${FLEET_LABEL}'}}`,
    `\${{ vars.PRIVATE_CI_RUNNER  || '${FLEET_LABEL}' }}`,
    ` ${FLEET_EXPRESSIONS[0]}`,
    `${FLEET_EXPRESSIONS[0]} `,
    `${FLEET_EXPRESSIONS[0]}-x`,
  ]) {
    const root = await repository({ workflows: expressionWorkflows(target) });
    const refused = new Set((await audit(root)).map(({ job }) => job));
    for (const job of ["direct", "external", "local"]) {
      assert.ok(refused.has(job), `${job} ${target}`);
    }
  }
});

test("an approved runner expression keeps every fleet-label restriction", async () => {
  for (const expression of FLEET_EXPRESSIONS) {
    for (const [visibility, rule] of [
      ["public", "public-self-hosted-routing"],
      ["private", "self-hosted-routing-disabled"],
    ]) {
      const root = await repository({
        visibility,
        selfHostedCi: false,
        workflows: expressionWorkflows(expression),
      });
      const findings = await audit(root);
      for (const job of ["direct", "external", "local"]) {
        for (const expected of [rule, "raw-self-hosted-label"]) {
          assert.ok(
            findings.some((item) => item.job === job && item.rule === expected),
            `${visibility} ${job} ${expected} ${expression}`,
          );
        }
      }
    }

    for (const [shape, rule] of [
      ["    permissions:\n      issues: write\n", "privileged-hosted-only"],
      ["    container: node:24\n", "structural-hosted-only"],
    ]) {
      const root = await repository({
        workflows: {
          "ci.yml": `permissions: read-all\njobs:\n  test:\n    runs-on: ${JSON.stringify(expression)}\n${shape}    steps: []\n`,
        },
      });
      assert.ok(
        (await audit(root)).some((item) => item.rule === rule),
        `${rule} ${expression}`,
      );
    }
  }
});

test("approvedManagedRunnerExpressions must fall back to an approved fleet label", async () => {
  for (const [expression, pattern] of [
    [`\${{ vars.PRIVATE_CI_RUNNER || 'ubuntu-24.04' }}`, /must fall back to a label/],
    [`\${{ vars.PRIVATE_CI_RUNNER || '${FLEET_LABEL}-shadow' }}`, /must fall back to a label/],
    [`\${{ vars.PRIVATE_CI_RUNNER }}`, /must match pattern/],
  ]) {
    const root = await repository({
      policyOverrides: { approvedManagedRunnerExpressions: [expression] },
    });
    await assert.rejects(
      () => audit(root),
      (error) => error instanceof ConfigurationError && pattern.test(error.message),
      expression,
    );
  }
});

test("a structural requirement on the fleet label never reads as grantable", async () => {
  for (const [shape, description] of [
    ["    container: node:24\n", "job container"],
    ["    services:\n      db:\n        image: postgres:18\n", "services"],
  ]) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all\njobs:\n  test:\n    runs-on: ${FLEET_LABEL}\n${shape}    steps: []\n`,
      },
    });
    const findings = await audit(root);
    const structural = findings.find(({ rule }) => rule === "structural-hosted-only");
    assert.ok(structural, description);
    assert.equal(structural.message, `${description} cannot use fleet-label routing`, description);
    assert.ok(
      !findings.some(({ rule }) => rule === "privileged-hosted-only"),
      `${description} is structural, not privileged`,
    );
  }
});

test("approvedManagedRunnerLabels cannot admit an arbitrary or hosted target", async () => {
  for (const [label, pattern] of [
    ["ubuntu-24.04", /is a GitHub-hosted runner label/],
    ["definitely-not-a-fleet-label", /must match a managed label pattern/],
    [` ${FLEET_LABEL}`, /must not carry surrounding whitespace/],
  ]) {
    const root = await repository({
      policyOverrides: {
        approvedManagedRunnerLabels: [...BASE_POLICY.approvedManagedRunnerLabels, label],
      },
      workflows: { "ci.yml": "permissions: read-all\njobs:\n  test:\n    steps: []\n" },
    });
    await assert.rejects(
      () => audit(root),
      (error) => error instanceof ConfigurationError && pattern.test(error.message),
      label,
    );
  }
});

test("a fleet literal on a public repository is refused as public-self-hosted-routing", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  const rules = (await audit(root)).map(({ rule }) => rule);
  assert.ok(rules.includes("public-self-hosted-routing"));
  assert.ok(rules.includes("raw-self-hosted-label"));
});

test("a fleet literal without local-routing enrollment is refused as self-hosted-routing-disabled", async () => {
  const root = await repository({
    visibility: "private",
    selfHostedCi: false,
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  const rules = (await audit(root)).map(({ rule }) => rule);
  assert.ok(rules.includes("self-hosted-routing-disabled"));
});

test("a fleet literal cannot be reached by a config that claims private under public evidence", async () => {
  const root = await repository({
    visibility: "private",
    selfHostedCi: true,
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  await assert.rejects(
    () => audit(root, { repositoryVisibility: "public" }),
    (error) =>
      error instanceof ConfigurationError && /visibility evidence is public/.test(error.message),
  );
});

test("a hosted literal keeps its exception rules alongside the fleet literal", async () => {
  const workflows = {
    "ci.yml": HOSTED_WORKFLOW,
  };
  const enrolled = await repository({ workflows });
  assert.deepEqual(
    (await audit(enrolled)).map(({ rule }) => rule),
    ["hosted-exception-required"],
  );

  const excepted = await repository({
    workflows,
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "windows",
        justification: "This exercises the named-exception path for a hosted literal.",
      },
    },
  });
  assert.deepEqual(await audit(excepted), []);

  for (const inventory of [
    { visibility: "public", selfHostedCi: false },
    { visibility: "private", selfHostedCi: false },
  ]) {
    const hostedOnly = await repository({ ...inventory, workflows });
    assert.deepEqual(await audit(hostedOnly), [], JSON.stringify(inventory));
  }
});

test("a write-token job on the fleet label needs a reviewed local-routing grant", async () => {
  const job = `permissions: read-all
jobs:
  apply:
    permissions:
      contents: read
      issues: write
    runs-on: ${FLEET_LABEL}
    steps: []
`;
  const ungranted = await repository({ workflows: { "ci.yml": job } });
  const ungrantedFindings = await audit(ungranted);
  assert.deepEqual(
    ungrantedFindings.map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
  assert.match(
    ungrantedFindings.find(({ rule }) => rule === "privileged-hosted-only").message,
    /requires a reviewed localRoutingGrants entry or a hosted exception/,
  );

  const granted = await repository({
    localRoutingGrants: {
      ".github/workflows/ci.yml#apply": {
        permissions: { contents: "read", issues: "write" },
        justification:
          "The reviewed statement of what this job's token may do on a persistent host.",
      },
    },
    workflows: { "ci.yml": job },
  });
  assert.deepEqual(await audit(granted), []);

  const mismatched = await repository({
    localRoutingGrants: {
      ".github/workflows/ci.yml#apply": {
        permissions: { contents: "read", "pull-requests": "write" },
        justification: "A grant whose reviewed map does not match the job's effective map.",
      },
    },
    workflows: { "ci.yml": job },
  });
  const mismatchedFindings = await audit(mismatched);
  assert.match(
    mismatchedFindings.find(({ rule }) => rule === "privileged-hosted-only").message,
    /outside the reviewed local-routing grant/,
  );
});

test("a fleet-literal job with non-explicit permissions is still refused", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:\n  test:\n    runs-on: ${FLEET_LABEL}\n    steps: []\n`,
    },
  });
  const findings = await audit(root);
  assert.ok(findings.some(({ rule }) => rule === "privileged-hosted-only"));
  assert.match(
    findings.find(({ rule }) => rule === "privileged-hosted-only").message,
    /omitted GITHUB_TOKEN permissions/,
  );
});

test("a grant keyed to a fleet-literal reusable-call job is inventory drift, not a waiver", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: FLEET_LANE_CONTRACT,
      },
    },
    localRoutingGrants: {
      ".github/workflows/claude-review.yml#review": {
        permissions: { contents: "read", "pull-requests": "write", "id-token": "write" },
        justification: "A grant cannot waive anything for a job that calls an external workflow.",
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
      runner: ${FLEET_REVIEW_LABEL}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["local-routing-grant-drift"],
  );
});

test("a reusable call whose runner input is the fleet review label is admitted under its contract", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: FLEET_LANE_CONTRACT,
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
      runner: ${FLEET_REVIEW_LABEL}
      pr-number: \${{ inputs.pr-number }}
      timeout-minutes: 15
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

async function fixedHostedLaneRepository({
  visibility,
  selfHostedCi,
  exceptions,
  runner = FLEET_LABEL,
} = {}) {
  return repository({
    visibility,
    selfHostedCi,
    exceptions,
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
          ...FLEET_LANE_CONTRACT,
          fixedRunsOn: ["ubuntu-24.04"],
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
      runner: ${runner}
      pr-number: \${{ inputs.pr-number }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
}

test("a fleet-routed call to a reusable with fixed hosted jobs needs a hosted exception", async () => {
  const findings = await audit(await fixedHostedLaneRepository());
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-required"],
  );
  assert.match(findings[0].message, /GitHub-hosted ubuntu-24\.04 whatever runner it is given/u);
});

test("a hosted exception admits a fleet-routed call to a reusable with fixed hosted jobs", async () => {
  const root = await fixedHostedLaneRepository({
    exceptions: {
      ".github/workflows/claude-review.yml#review": {
        reason: "privileged-control-plane",
        justification: "The reusable's write job runs on a fixed GitHub-hosted runner.",
      },
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a fleet-routed write caller of a reusable with fixed hosted jobs needs the privileged category", async () => {
  const findings = await audit(
    await fixedHostedLaneRepository({
      exceptions: {
        ".github/workflows/claude-review.yml#review": {
          reason: "windows",
          justification: "The reusable's write job runs on a fixed GitHub-hosted runner.",
        },
      },
    }),
  );
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
  assert.match(
    findings[0].message,
    /requires exception reason privileged-control-plane, not windows/u,
  );
});

test("a public repository's hosted call to a reusable with fixed hosted jobs needs no exception", async () => {
  const root = await fixedHostedLaneRepository({
    visibility: "public",
    selfHostedCi: false,
    runner: "ubuntu-24.04",
  });
  assert.deepEqual(await audit(root, { repositoryVisibility: "public" }), []);
});

test("a runner-input contract's fixedRunsOn must name known GitHub-hosted labels", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
          ...FLEET_LANE_CONTRACT,
          fixedRunsOn: [FLEET_LABEL],
        },
      },
    },
  });
  await assert.rejects(
    audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message.includes("runner-input reusable workflow contract") &&
      error.message.includes(`unrecognized GitHub-hosted label ${FLEET_LABEL}`),
  );
});

const CHECKS_REFERENCE =
  "melodic-software/ci-workflows/.github/workflows/checks.yml@b260ba091ca89bb3292eb53abea07ca8f0a51bf1";
const CHECKS_CONTRACT = HISTORICAL_CONTRACTS[CHECKS_REFERENCE];
const CHECKS_POLICY_OVERRIDES = {
  approvedReusableWorkflowContracts: { [pathOf(CHECKS_REFERENCE)]: CHECKS_CONTRACT },
};

async function checksContractRefusal(root) {
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-required", "raw-self-hosted-label", "runner-target-contract"],
  );
  return findings.find(({ rule }) => rule === "runner-target-contract").message;
}

function checksCaller(inputs) {
  return `permissions: read-all
jobs:
  checks:
    permissions:
      contents: read
      pull-requests: read
    uses: ${CHECKS_REFERENCE}
    with:
${inputs.map((line) => `      ${line}`).join("\n")}
`;
}

test("a private fleet caller of the checks reusable at the approved SHA is admitted", async () => {
  const root = await repository({
    policyOverrides: CHECKS_POLICY_OVERRIDES,
    workflows: {
      "ci.yml": checksCaller([
        `runner: ${FLEET_LABEL}`,
        "timeout-minutes: 15",
        "check-jsonschema: true",
        "check-jsonschema-files: .github/dependabot.yml",
        "check-jsonschema-builtin-schema: vendor.dependabot",
        "filters: |",
        "  code:",
        "    - tools/**",
      ]),
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("the checks contract admits every input the reusable declares, not one caller's subset", async () => {
  const root = await repository({
    policyOverrides: CHECKS_POLICY_OVERRIDES,
    workflows: {
      "ci.yml": checksCaller(
        CHECKS_CONTRACT.allowedInputs.map((name) =>
          name === "runner" ? `runner: ${FLEET_LABEL}` : `${name}: "x"`,
        ),
      ),
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("the checks reusable at a tag is refused", async () => {
  const root = await repository({
    policyOverrides: CHECKS_POLICY_OVERRIDES,
    workflows: {
      "ci.yml": checksCaller([`runner: ${FLEET_LABEL}`]).replace(
        "checks.yml@b260ba091ca89bb3292eb53abea07ca8f0a51bf1",
        "checks.yml@v1.0.0",
      ),
    },
  });
  assert.match(await checksContractRefusal(root), /ref @v1\.0\.0 is not approved/u);
});

test("an input the checks reusable does not declare is refused by name", async () => {
  const root = await repository({
    policyOverrides: CHECKS_POLICY_OVERRIDES,
    workflows: {
      "ci.yml": checksCaller([`runner: ${FLEET_LABEL}`, "zizmor: true"]),
    },
  });
  assert.match(
    await checksContractRefusal(root),
    /inputs absent from its reviewed contract: zizmor/u,
  );
});

test("a checks caller that does not grant the contract's read floor is refused", async () => {
  const root = await repository({
    policyOverrides: CHECKS_POLICY_OVERRIDES,
    workflows: {
      "ci.yml": checksCaller([`runner: ${FLEET_LABEL}`]).replace("      pull-requests: read\n", ""),
    },
  });
  assert.match(await checksContractRefusal(root), /pull-requests/u);
});

const CHECKS_REFERENCE_WAVE_TAG =
  "melodic-software/ci-workflows/.github/workflows/checks.yml@906ae7ef379ea4d2b8497f64475dce1d3d8715c4";

test("a private fleet caller of the checks reusable at the wave tag is admitted", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(CHECKS_REFERENCE_WAVE_TAG)]: HISTORICAL_CONTRACTS[CHECKS_REFERENCE_WAVE_TAG],
      },
    },
    workflows: {
      "ci.yml": checksCaller([`runner: ${FLEET_LABEL}`, "timeout-minutes: 15"]).replace(
        CHECKS_REFERENCE,
        CHECKS_REFERENCE_WAVE_TAG,
      ),
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a repository-local call whose jobs run on the fleet label is audited, not silent", async () => {
  const workflows = {
    "gateway.yml": `permissions: read-all
jobs:
  worker:
    permissions:
      contents: read
      issues: write
    uses: ./.github/workflows/worker.yml
`,
    "worker.yml": `on:
  workflow_call:
jobs:
  build:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
  };
  const root = await repository({ workflows });
  const findings = await audit(root);
  assert.ok(
    findings.some(
      ({ rule, file, job }) =>
        rule === "local-reusable-permissions" &&
        file === ".github/workflows/worker.yml" &&
        job === "build",
    ),
    JSON.stringify(findings),
  );

  const narrowed = await repository({
    workflows: {
      ...workflows,
      "worker.yml": `on:
  workflow_call:
jobs:
  build:
    permissions:
      contents: read
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(narrowed)).filter(({ rule }) => rule === "local-reusable-permissions"),
    [],
  );
});

test("a Phase 3.2 ci-status grant admits the fleet-literal ci-status job unchanged", async () => {
  const grants = {
    ".github/workflows/ci.yml#ci-status": {
      permissions: { contents: "read", "pull-requests": "write", statuses: "write" },
      justification:
        "The pull-request contract steps comment on the pull request and write the ci-lanes status.",
    },
  };
  const jobBody = `    permissions:
      contents: read
      pull-requests: write
      statuses: write
`;
  const fleetLiteral = await repository({
    localRoutingGrants: grants,
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  ci-status:
${jobBody}    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(fleetLiteral), []);
});

test("a stale hosted exception on a purely fleet-routed job fails as exception-inventory-drift", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "docker-socket",
        justification: "Stale exception left behind after migrating this job to the local fleet.",
      },
    },
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["exception-inventory-drift"],
  );
});
