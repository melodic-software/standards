import assert from "node:assert/strict";
import test from "node:test";

import { ConfigurationError } from "./runner-policy.mjs";
import {
  createTestHarness,
  FLEET_CLAUDE_REVIEW_REFERENCE,
  FLEET_LABEL,
  pathOf,
  SHA,
} from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

test("a local-routing grant admits an exactly matching environment job to fleet routing", async () => {
  const root = await repository({
    localRoutingGrants: {
      ".github/workflows/deploy.yml#apply": {
        permissions: { contents: "read" },
        environment: "production",
        justification: "The protected deployment applies reviewed main from the managed fleet.",
      },
    },
    workflows: {
      "deploy.yml": `permissions: read-all
jobs:
  apply:
    permissions:
      contents: read
    runs-on: ${FLEET_LABEL}
    environment: production
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a local-routing grant admits an exactly declared write-token workload", async () => {
  const root = await repository({
    localRoutingGrants: {
      ".github/workflows/maintenance.yml#check": {
        permissions: { contents: "read", issues: "write" },
        justification:
          "The scheduled update surfacer writes its rolling tracking issue from the managed fleet.",
      },
    },
    workflows: {
      "maintenance.yml": `permissions: read-all
jobs:
  check:
    permissions:
      contents: read
      issues: write
    runs-on: ${FLEET_LABEL}
    env:
      GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
    steps:
      - run: ./check.sh
        env:
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a local-routing grant admits exact named secrets and credential-minting actions", async () => {
  for (const ref of [SHA, "v3"]) {
    const root = await repository({
      localRoutingGrants: {
        ".github/workflows/deploy.yml#apply": {
          permissions: { contents: "read", "id-token": "write" },
          environment: "github-iac-production",
          secrets: ["APP_PRIVATE_KEY"],
          credentialActions: [`actions/create-github-app-token@${ref}`],
          justification: "The protected governance apply mints its App token on the managed fleet.",
        },
      },
      workflows: {
        "deploy.yml": `permissions: read-all
jobs:
  apply:
    permissions:
      contents: read
      id-token: write
    runs-on: ${FLEET_LABEL}
    environment: github-iac-production
    steps:
      - id: app-token
        uses: actions/create-github-app-token@${ref}
        with:
          client-id: \${{ vars.APP_CLIENT_ID }}
          private-key: \${{ secrets.APP_PRIVATE_KEY }}
      - run: ./apply.sh
        env:
          GH_TOKEN: \${{ steps.app-token.outputs.token }}
`,
      },
    });
    assert.deepEqual(await audit(root), [], ref);
  }
});

test("a local-routing grant naming unexercised allowances is inventory drift", async () => {
  for (const scenario of [
    {
      label: "an unexercised named secret",
      secrets: ["APP_PRIVATE_KEY", "UNUSED_KEY"],
      steps: `    steps:
      - id: app-token
        uses: actions/create-github-app-token@${SHA}
        with:
          client-id: \${{ vars.APP_CLIENT_ID }}
          private-key: \${{ secrets.APP_PRIVATE_KEY }}
      - run: ./apply.sh
        env:
          GH_TOKEN: \${{ steps.app-token.outputs.token }}
`,
      pattern: /secret UNUSED_KEY/,
    },
    {
      label: "an unexercised credential-minting action",
      secrets: ["APP_PRIVATE_KEY"],
      steps: `    steps:
      - run: ./apply.sh
        env:
          KEY: \${{ secrets.APP_PRIVATE_KEY }}
`,
      pattern: /credential-minting action actions\/create-github-app-token/,
    },
  ]) {
    const root = await repository({
      localRoutingGrants: {
        ".github/workflows/deploy.yml#apply": {
          permissions: { contents: "read", "id-token": "write" },
          environment: "github-iac-production",
          secrets: scenario.secrets,
          credentialActions: [`actions/create-github-app-token@${SHA}`],
          justification: "This intentionally exercises per-allowance drift detection.",
        },
      },
      workflows: {
        "deploy.yml": `permissions: read-all
jobs:
  apply:
    permissions:
      contents: read
      id-token: write
    runs-on: ${FLEET_LABEL}
    environment: github-iac-production
${scenario.steps}`,
      },
    });
    const findings = await audit(root);
    assert.deepEqual(
      findings.map(({ rule }) => rule),
      ["local-routing-grant-drift"],
      scenario.label,
    );
    assert.match(findings[0].message, scenario.pattern, scenario.label);
  }
});

test("a local-routing grant rejects every privilege outside its exact reviewed terms", async () => {
  for (const scenario of [
    {
      label: "permission drift beyond the granted map",
      grant: { permissions: { contents: "read", issues: "write" } },
      job: `    permissions:
      contents: read
      issues: write
      packages: write
    steps: []
`,
    },
    {
      label: "permission shorthand instead of the granted explicit mapping",
      grant: { permissions: { contents: "read", issues: "write" } },
      job: `    permissions: read-all
    steps: []
`,
    },
    {
      label: "environment differing from the granted name",
      grant: { permissions: { contents: "read" }, environment: "production" },
      job: `    permissions:
      contents: read
    environment: staging
    steps: []
`,
    },
    {
      label: "environment the grant does not name",
      grant: { permissions: { contents: "read", issues: "write" } },
      job: `    permissions:
      contents: read
      issues: write
    environment: production
    steps: []
`,
    },
    {
      label: "secret outside the granted allowlist",
      grant: {
        permissions: { contents: "read", issues: "write" },
        secrets: ["APP_PRIVATE_KEY"],
      },
      job: `    permissions:
      contents: read
      issues: write
    steps:
      - run: ./check.sh
        env:
          TOKEN: \${{ secrets.OTHER_TOKEN }}
`,
    },
    {
      label: "transformed granted secret expression",
      grant: {
        permissions: { contents: "read", issues: "write" },
        secrets: ["APP_PRIVATE_KEY"],
      },
      job: `    permissions:
      contents: read
      issues: write
    steps:
      - run: ./check.sh
        env:
          TOKEN: \${{ secrets.APP_PRIVATE_KEY }}-suffix
`,
    },
    {
      label: "granted secret outside a narrow step env/with value",
      grant: {
        permissions: { contents: "read", issues: "write" },
        secrets: ["APP_PRIVATE_KEY"],
      },
      job: `    permissions:
      contents: read
      issues: write
    steps:
      - run: echo \${{ secrets.APP_PRIVATE_KEY }}
`,
    },
    {
      label: "credential-minting action the grant does not name",
      grant: {
        permissions: { contents: "read", issues: "write" },
        secrets: ["APP_PRIVATE_KEY"],
      },
      job: `    permissions:
      contents: read
      issues: write
    steps:
      - uses: actions/create-github-app-token@${SHA}
        with:
          private-key: \${{ secrets.APP_PRIVATE_KEY }}
`,
    },
    {
      label: "credential-minting action at a ref outside the granted pin",
      grant: {
        permissions: { contents: "read", issues: "write" },
        secrets: ["APP_PRIVATE_KEY"],
        credentialActions: [`actions/create-github-app-token@${SHA}`],
      },
      job: `    permissions:
      contents: read
      issues: write
    steps:
      - uses: actions/create-github-app-token@main
        with:
          private-key: \${{ secrets.APP_PRIVATE_KEY }}
`,
    },
  ]) {
    const root = await repository({
      localRoutingGrants: {
        ".github/workflows/ci.yml#workload": {
          ...scenario.grant,
          justification: "This intentionally exercises grant exactness validation.",
        },
      },
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  workload:
    runs-on: ${FLEET_LABEL}
${scenario.job}`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "local-routing-grant-drift", "privileged-hosted-only"],
      scenario.label,
    );
  }
});

test("a local-routing grant keeps workflow-level credential env privileged", async () => {
  const root = await repository({
    localRoutingGrants: {
      ".github/workflows/ci.yml#workload": {
        permissions: { contents: "read", issues: "write" },
        secrets: ["APP_PRIVATE_KEY"],
        justification: "This intentionally exercises the workflow-env boundary.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
env:
  TOKEN: \${{ secrets.APP_PRIVATE_KEY }}
jobs:
  workload:
    permissions:
      contents: read
      issues: write
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "local-routing-grant-drift", "privileged-hosted-only"],
  );
});

test("a local-routing grant never authorizes fixed hosted or structurally excluded targets", async () => {
  const fixedHosted = await repository({
    localRoutingGrants: {
      ".github/workflows/ci.yml#workload": {
        permissions: { contents: "read", issues: "write" },
        justification: "This intentionally exercises the fleet-routed-only scope.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  workload:
    permissions:
      contents: read
      issues: write
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(fixedHosted)).map(({ rule }) => rule),
    ["hosted-exception-required", "local-routing-grant-drift"],
    "a fixed hosted target must keep the ordinary privileged exception inventory",
  );

  const containerized = await repository({
    localRoutingGrants: {
      ".github/workflows/ci.yml#workload": {
        permissions: { contents: "read", issues: "write" },
        justification: "This intentionally exercises the structural exclusion boundary.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  workload:
    permissions:
      contents: read
      issues: write
    runs-on: ${FLEET_LABEL}
    container: ghcr.io/melodic-software/builder:1
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(containerized)).map(({ rule }) => rule),
    ["hosted-exception-required", "local-routing-grant-drift", "structural-hosted-only"],
    "a granted job with a container must remain structurally hosted",
  );
});

test("a local-routing grant never applies to a reusable-call job", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
          routing: "runner-input",
          runnerInput: "runner",
          allowedInputs: ["runner", "skip-actors"],
          allowedSecrets: {},
        },
      },
    },
    localRoutingGrants: {
      ".github/workflows/claude-review.yml#review": {
        permissions: { contents: "read", "pull-requests": "write", "id-token": "write" },
        justification: "This intentionally exercises the directly-declared-job scope.",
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
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "local-routing-grant-drift", "privileged-hosted-only"],
    "a caller's write permissions must stay behind allowedCallerPermissions, never a repository grant",
  );
});

test("an unused local-routing grant is inventory drift", async () => {
  const missingJob = await repository({
    localRoutingGrants: {
      ".github/workflows/ci.yml#retired": {
        permissions: { contents: "read", issues: "write" },
        justification: "This intentionally exercises grant inventory drift.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  build:
    permissions:
      contents: read
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(missingJob)).map(({ rule }) => rule),
    ["hosted-exception-required", "local-routing-grant-drift"],
    "a grant keyed to a missing job must fail as drift",
  );

  const routingDisabled = await repository({
    selfHostedCi: false,
    localRoutingGrants: {
      ".github/workflows/ci.yml#workload": {
        permissions: { contents: "read", issues: "write" },
        justification: "This intentionally exercises grant drift without local routing.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  workload:
    permissions:
      contents: read
      issues: write
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(routingDisabled)).map(({ rule }) => rule),
    ["local-routing-grant-drift"],
    "a grant in a repository without local routing must fail as drift",
  );
});

test("contradictory, empty, or unrecognized local-routing grants fail configuration", async () => {
  for (const [expectation, options] of [
    [
      /cannot declare both a hosted exception and a local-routing grant/,
      {
        exceptions: {
          ".github/workflows/ci.yml#workload": {
            reason: "privileged-control-plane",
            justification: "This intentionally contradicts the grant below.",
          },
        },
        localRoutingGrants: {
          ".github/workflows/ci.yml#workload": {
            permissions: { contents: "read", issues: "write" },
            justification: "This intentionally contradicts the exception above.",
          },
        },
      },
    ],
    [
      /admits nothing beyond the ordinary read-only local boundary/,
      {
        localRoutingGrants: {
          ".github/workflows/ci.yml#workload": {
            permissions: { contents: "read" },
            justification: "This intentionally grants no privilege at all.",
          },
        },
      },
    ],
    [
      /must not name GITHUB_TOKEN as a secret/,
      {
        localRoutingGrants: {
          ".github/workflows/ci.yml#workload": {
            permissions: { contents: "read", issues: "write" },
            secrets: ["GITHUB_TOKEN"],
            justification: "This intentionally misnames the provided token as a secret.",
          },
        },
      },
    ],
    [
      /is not in policy\.localCredentialActions/,
      {
        localRoutingGrants: {
          ".github/workflows/ci.yml#workload": {
            permissions: { contents: "read", issues: "write" },
            credentialActions: [`actions/unknown-minter@${SHA}`],
            justification: "This intentionally names an unrecognized credential action.",
          },
        },
      },
    ],
    [
      /must name one literal deployment environment/,
      {
        localRoutingGrants: {
          ".github/workflows/ci.yml#workload": {
            permissions: { contents: "read", issues: "write" },
            environment: `\${{ vars.DEPLOY_ENV }}`,
            justification: "This intentionally names an expression-valued environment.",
          },
        },
      },
    ],
  ]) {
    const root = await repository(options);
    await assert.rejects(() => audit(root), expectation);
  }
});

test("local-routing grant structure rejects malformed permission maps and fields", async () => {
  for (const grant of [
    { permissions: { "future-scope": "write" }, justification: "x" },
    { permissions: { "id-token": "read" }, justification: "x" },
    { permissions: { contents: "read", issues: "write" } },
    { justification: "x" },
    { permissions: { issues: "write" }, secrets: [], justification: "x" },
    { permissions: { issues: "write" }, routing: "local", justification: "x" },
    {
      permissions: { issues: "write" },
      credentialActions: ["actions/create-github-app-token"],
      justification: "x",
    },
    {
      permissions: { issues: "write" },
      credentialActions: ["actions/create-github-app-token@main"],
      justification: "x",
    },
    {
      permissions: { issues: "write" },
      credentialActions: ["actions/create-github-app-token@latest"],
      justification: "x",
    },
    {
      permissions: { issues: "write" },
      credentialActions: ["attacker/create-github-app-token@v3"],
      justification: "x",
    },
  ]) {
    const root = await repository({
      localRoutingGrants: { ".github/workflows/ci.yml#workload": grant },
    });
    await assert.rejects(
      () => audit(root),
      (error) =>
        error instanceof ConfigurationError && error.message.includes("localRoutingGrants"),
      JSON.stringify(grant),
    );
  }
});
