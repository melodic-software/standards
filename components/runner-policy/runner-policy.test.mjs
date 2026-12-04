import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import {
  auditRepository,
  ConfigurationError,
  parseArguments,
  parseUniqueJson,
  validatePolicy,
} from "./runner-policy.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const PRODUCTION_SHA = "99ac2f8c5b09dbb785d4eaf18465cbd96c30290c";
const FLEET_CLAUDE_REVIEW_SHA = "4dbb0dfcc1fcbaf30e1a5573bf776af54e4e7e1a";
const REPINE_LANE_SHA_V0_22_0 = "906ae7ef379ea4d2b8497f64475dce1d3d8715c4";
const REPINE_LANE_SHA_V0_22_1 = "cd2f4e6d500e7923c0db521b4d10034d36331ed3";
const REPINE_LANE_SHA_V0_22_2 = "5776760254f8b63cba44e896f51604cb755350d9";
const REUSABLE_PATH = "melodic-software/ci-workflows/.github/workflows/osv-scanner.yml";
const REUSABLE_REFERENCE = `${REUSABLE_PATH}@${SHA}`;
const HOSTED_REUSABLE_REFERENCE = `melodic-software/ci-workflows/.github/workflows/osv-scanner.yml@${PRODUCTION_SHA}`;
const SECRET_REUSABLE_REFERENCE = `melodic-software/ci-workflows/.github/workflows/claude-review.yml@${PRODUCTION_SHA}`;
const FLEET_CLAUDE_REVIEW_REFERENCE = `melodic-software/ci-workflows/.github/workflows/claude-review.yml@${FLEET_CLAUDE_REVIEW_SHA}`;
const SYNC_RUNNER_INPUT_SHA = "2223456789abcdef0123456789abcdef01234567";
const SYNC_RUNNER_INPUT_REFERENCE = `melodic-software/ci-workflows/.github/workflows/standards-sync.yml@${SYNC_RUNNER_INPUT_SHA}`;
const SYNC_RUNNER_INPUT_CONTRACT = {
  routing: "runner-input",
  runnerInput: "runner",
  allowedInputs: ["runner", "dry-run", "targets"],
  allowedSecrets: {
    "app-client-id": `\${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}`,
    "app-private-key": `\${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}`,
  },
};
const FLEET_LABEL = "melodic-ubuntu-24.04-x64";
const FLEET_REVIEW_LABEL = "melodic-review-ubuntu-24.04-x64";
const HOSTED_WORKFLOW = "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps: []\n";
const FLEET_WORKFLOW = `permissions: read-all\njobs:\n  test:\n    runs-on: ${FLEET_LABEL}\n    steps: []\n`;
const CANONICAL_OBSERVER_SECRET_EXPRESSION = `\${{ secrets.CI_RUNNER_OBSERVER_PRIVATE_KEY }}`;
const BASE_POLICY = JSON.parse(await readFile(new URL("./policy.json", import.meta.url), "utf8"));
const pathOf = (reference) => reference.slice(0, reference.lastIndexOf("@"));
const HISTORICAL_CONTRACTS = JSON.parse(
  await readFile(new URL("./fixtures/historical-contracts.json", import.meta.url), "utf8"),
).approvedReusableWorkflowContracts;
const FIXTURE_SHAS = [
  ...new Set([
    SHA,
    PRODUCTION_SHA,
    FLEET_CLAUDE_REVIEW_SHA,
    SYNC_RUNNER_INPUT_SHA,
    ...Object.keys(HISTORICAL_CONTRACTS).map((reference) =>
      reference.slice(reference.lastIndexOf("@") + 1),
    ),
  ]),
];
const withFixtureShas = (contracts) =>
  Object.fromEntries(
    Object.entries(contracts).map(([key, contract]) => [
      key,
      Object.hasOwn(contract, "approvedShas")
        ? contract
        : { ...contract, approvedShas: FIXTURE_SHAS },
    ]),
  );
const HOSTED_ONLY_POLICY = {
  ...BASE_POLICY,
  approvedReusableWorkflowContracts: withFixtureShas(
    Object.fromEntries(
      [HOSTED_REUSABLE_REFERENCE, SECRET_REUSABLE_REFERENCE].map((reference) => [
        pathOf(reference),
        HISTORICAL_CONTRACTS[reference],
      ]),
    ),
  ),
};
const temporaryRoots = [];

test("duplicate JSON object members fail closed with their policy or schema path", () => {
  for (const [location, source] of [
    ["central policy at /tmp/policy.json", '{"schemaVersion":1,"schemaVersion":1}'],
    ["repository policy at /tmp/repository.json", '{"exceptions":{"job":{},"job":{}}}'],
    ["policy schema at /tmp/policy.schema.json", '{"properties":{"a":{},"a":{}}}'],
    [
      "repository policy schema at /tmp/repository-policy.schema.json",
      '{"$defs":{"exception":{"type":"object","type":"array"}}}',
    ],
  ]) {
    assert.throws(
      () => parseUniqueJson(source, location),
      (error) =>
        error instanceof ConfigurationError &&
        error.message.includes(location) &&
        error.message.includes("duplicate"),
    );
  }
});

async function repository({
  repositoryOwner,
  visibility = "private",
  selfHostedCi = true,
  exceptions = {},
  localRoutingGrants,
  requiredReusableCallInputs,
  policyOverrides = {},
  workflows = {},
  actionsLock,
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "runner-policy-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        ...(repositoryOwner ? { repositoryOwner } : {}),
        visibility,
        selfHostedCi,
        exceptions,
        ...(localRoutingGrants ? { localRoutingGrants } : {}),
        ...(requiredReusableCallInputs ? { requiredReusableCallInputs } : {}),
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(root, "runner-policy-policy.json"),
    `${JSON.stringify(
      {
        ...BASE_POLICY,
        approvedReusableWorkflowContracts: {
          [pathOf(REUSABLE_REFERENCE)]: {
            routing: "runner-input",
            runnerInput: "runner",
            allowedInputs: ["runner"],
            allowedSecrets: {},
            approvedShas: [SHA],
          },
        },
        ...policyOverrides,
        ...(policyOverrides.approvedReusableWorkflowContracts
          ? {
              approvedReusableWorkflowContracts: withFixtureShas(
                policyOverrides.approvedReusableWorkflowContracts,
              ),
            }
          : {}),
      },
      null,
      2,
    )}\n`,
  );
  for (const [name, source] of Object.entries(workflows)) {
    await writeFile(path.join(root, ".github", "workflows", name), source);
  }
  if (actionsLock !== undefined) {
    await writeFile(path.join(root, ".github", "workflows", "actions.lock"), actionsLock);
  }
  return root;
}

const TEST_TODAY = "2026-11-08";
const SWITCHOVER_UNTIL = "2026-12-08";

function audit(root, options = {}) {
  return auditRepository({
    root,
    policyPath: path.join(root, "runner-policy-policy.json"),
    today: TEST_TODAY,
    ...options,
  });
}

test.after(async () => {
  await Promise.all(temporaryRoots.map((root) => rm(root, { force: true, recursive: true })));
});

test("command-line parsing preserves defaults and follows strict Node syntax", () => {
  const environment = {
    CI_REPOSITORY_VISIBILITY: "private",
    GITHUB_REPOSITORY: "owner/repository",
  };
  assert.deepEqual(parseArguments(["--"], environment), {
    root: process.cwd(),
    configPath: ".github/runner-policy.json",
    policyPath: fileURLToPath(new URL("./policy.json", import.meta.url)),
    repositoryVisibility: "private",
    githubRepository: "owner/repository",
    json: false,
  });
  assert.deepEqual(
    parseArguments(
      [
        "--json",
        "--root=repo",
        "--config=config.json",
        "--policy=policy.json",
        "--repository-visibility=public",
      ],
      environment,
    ),
    {
      root: "repo",
      configPath: "config.json",
      policyPath: "policy.json",
      repositoryVisibility: "public",
      githubRepository: "owner/repository",
      json: true,
    },
  );
  assert.equal(parseArguments(["--root=-repo"], environment).root, "-repo");

  for (const [argv, pattern] of [
    [["--unknown"], /Unknown option/u],
    [["--root", "-repo"], /ambiguous/u],
    [["repo"], /Unexpected argument/u],
  ]) {
    assert.throws(
      () => parseArguments(argv, environment),
      (error) => error instanceof ConfigurationError && pattern.test(error.message),
    );
  }
});

test("public repository with explicit hosted image passes", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  assert.deepEqual(await audit(root), []);
});

test("GitHub visibility evidence must agree with governed inventory", async () => {
  const root = await repository({
    visibility: "private",
    selfHostedCi: false,
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(
    () => audit(root, { repositoryVisibility: "public" }),
    /visibility evidence is public/,
  );
});

const CLAUDE_REVIEW_PATH = "melodic-software/ci-workflows/.github/workflows/claude-review.yml";

function claudeReviewSensitiveContract(overrides = {}) {
  return {
    [CLAUDE_REVIEW_PATH]: {
      routing: "runner-input",
      runnerInput: "runner",
      allowedInputs: ["runner", "standards-ref"],
      allowedSecrets: {
        CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
        STANDARDS_REVIEW_APP_ID: `\${{ secrets.STANDARDS_REVIEW_APP_ID }}`,
      },
      allowedCallerPermissions: {
        contents: "read",
        "pull-requests": "write",
        "id-token": "write",
      },
      ...overrides,
    },
  };
}

test("public repository rejects claude-review contracts listing visibility-scoped surface", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides: {
      approvedReusableWorkflowContracts: claudeReviewSensitiveContract(),
    },
    workflows: {
      "ci.yml": HOSTED_WORKFLOW,
    },
  });
  const findings = await audit(root, { repositoryVisibility: "public" });
  assert.deepEqual(findings, [
    {
      rule: "visibility-scoped-reusable-contract",
      file: "runner-policy-policy.json",
      message: `reusable workflow contract ${CLAUDE_REVIEW_PATH} lists visibility-scoped surface (STANDARDS_REVIEW_APP_ID, standards-ref) while this repository is public; shared contracts cannot enable sensitive inputs for private consumers only`,
    },
  ]);
});

for (const workflowFile of ["pr-review.yml", "pr-review-security.yml"]) {
  test(`public repository rejects ${workflowFile} contracts listing visibility-scoped surface`, async () => {
    const reference = `melodic-software/ci-workflows/.github/workflows/${workflowFile}@${SHA}`;
    const root = await repository({
      visibility: "public",
      selfHostedCi: false,
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(reference)]: claudeReviewSensitiveContract()[CLAUDE_REVIEW_PATH],
        },
      },
      workflows: {
        "ci.yml": HOSTED_WORKFLOW,
      },
    });
    const findings = await audit(root, { repositoryVisibility: "public" });
    assert.deepEqual(findings, [
      {
        rule: "visibility-scoped-reusable-contract",
        file: "runner-policy-policy.json",
        message: `reusable workflow contract ${pathOf(reference)} lists visibility-scoped surface (STANDARDS_REVIEW_APP_ID, standards-ref) while this repository is public; shared contracts cannot enable sensitive inputs for private consumers only`,
      },
    ]);
  });
}

test("private repository permits claude-review contracts listing visibility-scoped surface with evidence", async () => {
  const root = await repository({
    visibility: "private",
    selfHostedCi: false,
    policyOverrides: {
      approvedReusableWorkflowContracts: claudeReviewSensitiveContract(),
    },
    workflows: {
      "ci.yml": HOSTED_WORKFLOW,
    },
  });
  assert.deepEqual(await audit(root, { repositoryVisibility: "private" }), []);
});

test("visibility-scoped reusable contract surface fails closed without CI_REPOSITORY_VISIBILITY", async () => {
  const root = await repository({
    visibility: "private",
    selfHostedCi: false,
    policyOverrides: {
      approvedReusableWorkflowContracts: claudeReviewSensitiveContract(),
    },
    workflows: {
      "ci.yml": HOSTED_WORKFLOW,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(findings, [
    {
      rule: "visibility-evidence-required",
      file: "runner-policy-policy.json",
      message: `reusable workflow contract ${CLAUDE_REVIEW_PATH} lists visibility-scoped surface (STANDARDS_REVIEW_APP_ID, standards-ref); CI_REPOSITORY_VISIBILITY is required`,
    },
  ]);
});

test("public repository rejects claude-review contracts mapping denylisted secrets under aliased input names", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [CLAUDE_REVIEW_PATH]: {
          routing: "hosted-only",
          allowedInputs: [],
          allowedSecrets: {
            REVIEW_APP_ID: `\${{ secrets.STANDARDS_REVIEW_APP_ID }}`,
          },
          fixedRunsOn: ["ubuntu-24.04"],
        },
      },
    },
    workflows: {
      "ci.yml": HOSTED_WORKFLOW,
    },
  });
  const findings = await audit(root, { repositoryVisibility: "public" });
  assert.deepEqual(findings, [
    {
      rule: "visibility-scoped-reusable-contract",
      file: "runner-policy-policy.json",
      message: `reusable workflow contract ${CLAUDE_REVIEW_PATH} lists visibility-scoped surface (STANDARDS_REVIEW_APP_ID) while this repository is public; shared contracts cannot enable sensitive inputs for private consumers only`,
    },
  ]);
});

test("aliased denylisted secret mapping requires CI_REPOSITORY_VISIBILITY", async () => {
  const root = await repository({
    visibility: "private",
    selfHostedCi: false,
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [CLAUDE_REVIEW_PATH]: {
          routing: "hosted-only",
          allowedInputs: [],
          allowedSecrets: {
            REVIEW_APP_PRIVATE_KEY: `\${{ secrets.STANDARDS_REVIEW_APP_PRIVATE_KEY }}`,
          },
          fixedRunsOn: ["ubuntu-24.04"],
        },
      },
    },
    workflows: {
      "ci.yml": HOSTED_WORKFLOW,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(findings, [
    {
      rule: "visibility-evidence-required",
      file: "runner-policy-policy.json",
      message: `reusable workflow contract ${CLAUDE_REVIEW_PATH} lists visibility-scoped surface (STANDARDS_REVIEW_APP_PRIVATE_KEY); CI_REPOSITORY_VISIBILITY is required`,
    },
  ]);
});

test("missing CI_REPOSITORY_VISIBILITY stays harmless when no visibility-scoped contract surface is listed", async () => {
  const root = await repository({
    visibility: "private",
    selfHostedCi: false,
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  assert.deepEqual(await audit(root), []);
});

test("visibility-scoped reusable contract surface is rejected even when no caller passes it", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides: {
      approvedReusableWorkflowContracts: claudeReviewSensitiveContract(),
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  review:
    uses: ${REUSABLE_REFERENCE}
    with:
      runner: ubuntu-24.04
`,
    },
  });
  assert.ok(
    (await audit(root, { repositoryVisibility: "public" })).some(
      ({ rule }) => rule === "visibility-scoped-reusable-contract",
    ),
  );
});

test("production policy and claude-review callers stay green under visibility evidence", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "runner-policy-production-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github", "runner-policy.json"),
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
  await writeFile(path.join(root, "policy.json"), `${JSON.stringify(BASE_POLICY, null, 2)}\n`);
  await writeFile(path.join(root, ".github", "workflows", "ci.yml"), HOSTED_WORKFLOW);
  assert.deepEqual(
    await auditRepository({
      root,
      policyPath: path.join(root, "policy.json"),
      repositoryVisibility: "public",
    }),
    [],
  );
});

test("public repository cannot target a raw self-hosted label", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": "jobs:\n  test:\n    runs-on: [self-hosted, linux]\n    steps: []\n" },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["raw-self-hosted-label"],
  );
});

for (const managedLabel of [
  FLEET_LABEL,
  "melodic-build-ubuntu-24.04-x64",
  "kyle-ubuntu-24.04-x64",
  "kyle-build-ubuntu-24.04-x64",
]) {
  test(`managed runner namespace ${managedLabel} is refused on a public repository`, async () => {
    const root = await repository({
      visibility: "public",
      selfHostedCi: false,
      workflows: {
        "ci.yml": `jobs:\n  test:\n    runs-on: ${managedLabel}\n    steps: []\n`,
      },
    });
    const expected = new Set(BASE_POLICY.approvedManagedRunnerLabels).has(managedLabel)
      ? ["public-self-hosted-routing", "raw-self-hosted-label"]
      : ["raw-self-hosted-label"];
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      expected,
    );
  });
}

test("moving ubuntu-latest alias is forbidden", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": "jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps: []\n" },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["explicit-hosted-runner"],
  );
});

test("an allowlisted managed fallback routes without a raw-self-hosted-label finding", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a managed fallback outside the allowlist stays a raw self-hosted pin", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all\njobs:\n  test:\n    runs-on: kyle-ubuntu-24.04-x64\n    steps: []\n`,
    },
  });
  const rules = (await audit(root)).map(({ rule }) => rule).sort();
  assert.deepEqual(rules, ["hosted-exception-required", "raw-self-hosted-label"]);
});

test("omitted permissions keep a full-SHA untrusted action off the local fleet", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - uses: attacker/untrusted-action@0123456789abcdef0123456789abcdef01234567
`,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
  assert.match(findings[0].message, /omitted GITHUB_TOKEN permissions/);
});

test("empty and read-or-none permission mappings are explicit local-safe boundaries", async () => {
  for (const declaration of [
    "permissions: {}",
    "permissions:\n  contents: read\n  packages: none",
  ]) {
    const root = await repository({
      workflows: {
        "ci.yml": `${declaration}
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
      },
    });
    assert.deepEqual(await audit(root), [], declaration);
  }
});

test("omitted local permissions require the precise privileged hosted exception", async () => {
  for (const [reason, expectedRules] of [
    ["docker-socket", ["hosted-exception-category", "privileged-hosted-only"]],
    ["privileged-control-plane", ["privileged-hosted-only"]],
  ]) {
    const root = await repository({
      exceptions: {
        ".github/workflows/ci.yml#test": {
          reason,
          justification: "Unknown repository token defaults must remain on the hosted backend.",
        },
      },
      workflows: {
        "ci.yml": `jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      expectedRules,
      reason,
    );
  }
});

test("read-only job permissions keep a fleet-literal workload locally routable", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    permissions:
      contents: read
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("job permissions replace inherited workflow permissions", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: write-all
jobs:
  test:
    permissions:
      contents: read
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("workflow permissions are inherited when a workload has no job override", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions:
  contents: write
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("write-all and every write-capable GITHUB_TOKEN scope require privileged hosted execution", async () => {
  const writableScopes = [
    "actions",
    "artifact-metadata",
    "attestations",
    "checks",
    "code-quality",
    "contents",
    "deployments",
    "discussions",
    "id-token",
    "issues",
    "packages",
    "pages",
    "pull-requests",
    "security-events",
    "statuses",
  ];
  for (const permissions of ["write-all", ...writableScopes.map((scope) => `${scope}: write`)]) {
    const declaration =
      permissions === "write-all"
        ? "    permissions: write-all"
        : `    permissions:\n      ${permissions}`;
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
${declaration}
    runs-on: ${FLEET_LABEL}
    steps: []
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
      `permissions declaration must remain hosted: ${permissions}`,
    );
  }
});

test("deployment environments cannot run on the local fleet", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  deploy:
    runs-on: ${FLEET_LABEL}
    environment: production
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("explicit secret credentials cannot run on the local fleet", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: ./test.sh
        env:
          TOKEN: \${{ secrets.CROSS_REPOSITORY_TOKEN }}
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("workflow-level secret environment values are inherited by local workloads", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
env:
  TOKEN: \${{ secrets['CROSS_REPOSITORY_TOKEN'] }}
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("credential-minting actions cannot run on the local fleet", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  mint:
    runs-on: ${FLEET_LABEL}
    steps:
      - uses: actions/create-github-app-token@v2
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("exact GitHub-provided token expressions are allowed only in read-only step env/with", async () => {
  for (const expression of [
    CANONICAL_OBSERVER_SECRET_EXPRESSION.replace("CI_RUNNER_OBSERVER_PRIVATE_KEY", "GITHUB_TOKEN"),
    `\${{ github.token }}`,
  ]) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions:
  contents: read
  packages: read
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm ci
        env:
          NODE_AUTH_TOKEN: ${expression}
      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567
        with:
          token: ${expression}
`,
      },
    });
    assert.deepEqual(await audit(root), [], `canonical token expression must pass: ${expression}`);
  }
});

test("GitHub token expressions require statically read-only effective permissions", async () => {
  for (const permissions of ["", "    permissions:\n      packages: write\n"]) {
    const root = await repository({
      workflows: {
        "ci.yml": `jobs:
  test:
${permissions}    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm ci
        env:
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
    );
  }
});

test("GitHub token aliases, case variants, and transformed expressions fail closed", async () => {
  const variants = [
    `\${{ secrets.github_token }}`,
    `\${{ secrets['GITHUB_TOKEN'] }}`,
    `\${{ secrets [ 'PACKAGES_TOKEN' ] }}`,
    `\${{ format('{0}', secrets.GITHUB_TOKEN) }}`,
    `\${{ format('}}', secrets.PACKAGES_TOKEN) }}`,
    `\${{ github['token'] }}`,
    `\${{ github [ "token" ] }}`,
    `\${{ github.Token }}`,
    `\${{ secrets.GITHUB_TOKEN || 'fallback' }}`,
    `\${{ secrets.PACKAGES_TOKEN }}`,
    `prefix \${{ vars.FLAG }} suffix \${{ secrets.PACKAGES_TOKEN }}`,
    `\${{ secrets.PACKAGES_TOKEN`,
  ];
  for (const expression of variants) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm ci
        env:
          NODE_AUTH_TOKEN: ${expression}
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
      `credential variant must remain hosted: ${expression}`,
    );
  }
});

test("whole credential contexts and direct credential properties remain hosted", async () => {
  const variants = [
    `\${{ toJSON(secrets) }}`,
    `\${{ toJSON( secrets ) }}`,
    `\${{ format('{0}', toJSON(secrets)) }}`,
    `\${{ toJSON(github) }}`,
    `\${{ secrets }}`,
    `\${{ format('{0}', github) }}`,
    `\${{ secrets.PACKAGES_TOKEN }}`,
    `\${{ format('{0}', github.token) }}`,
    `\${{ github[format('{0}{1}', 'to', 'ken')] }}`,
    `\${{ github[fromJSON('"token"')] }}`,
    `\${{ github['to' + 'ken'] }}`,
    `\${{ github[*] }}`,
    `\${{ toJSON(github.*) }}`,
    `\${{ github['repository' }}`,
    `\${{ github["repository"] }}`,
    `prefix \${{ vars.FLAG }} suffix \${{ toJSON(secrets) }}`,
    `\${{ toJSON(secrets)`,
  ];
  for (const expression of variants) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm test
        env:
          CREDENTIAL_CONTEXT: ${expression}
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
      `credential context must remain hosted: ${expression}`,
    );
  }
});

test("non-credential expression lookalikes remain eligible for the local fleet", async () => {
  const variants = [
    "secrets.PACKAGES_TOKEN",
    `\${{ mysecrets.PACKAGES_TOKEN }}`,
    `\${{ secretsValue }}`,
    `\${{ githubish }}`,
    `\${{ github.tokens }}`,
    `\${{ github['tokens'] }}`,
    `\${{ github.repository }}`,
    `\${{ github['repository'] }}`,
    `\${{ github['repository-owner'] }}`,
    `\${{ github.secrets }}`,
    `\${{ github.token_type }}`,
    `\${{ github['token_type'] }}`,
    `\${{ vars.CREDENTIAL }}`,
    `\${{ vars.secrets }}`,
    `\${{ vars.github }}`,
    `\${{ toJSON('secrets') }}`,
    `\${{ toJSON('github') }}`,
    `\${{ format('secrets github.token', vars.VALUE) }}`,
    `\${{ format('It''s github.token and secrets', vars.VALUE) }}`,
    `prefix \${{ vars.secrets }} suffix \${{ github.repository }}`,
  ];
  for (const expression of variants) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm test
        env:
          BENIGN: ${expression}
`,
      },
    });
    assert.deepEqual(await audit(root), [], `benign lookalike must pass: ${expression}`);
  }
});

test("long repeated expression prefixes without credentials remain eligible", async () => {
  const repeatedPrefix = "${{".repeat(20_000);
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm test
        env:
          BENIGN: "${repeatedPrefix} github.tokens }}"
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("implicit job conditions keep credential contexts off the local fleet", async () => {
  const variants = [
    "github.token",
    "github['token']",
    "github[format('{0}{1}', 'to', 'ken')]",
    `github[fromJSON('"token"')]`,
    "github[*]",
    "toJSON(github.*)",
    "github",
    "secrets",
    "format('{0}', toJSON(secrets))",
  ];
  for (const expression of variants) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    if: ${expression}
    runs-on: ${FLEET_LABEL}
    steps: []
`,
      },
    });
    const workloadFindings = (await audit(root)).filter(({ job }) => job === "test");
    assert.ok(
      workloadFindings.some(({ rule }) => rule === "privileged-hosted-only"),
      `implicit job credential must remain hosted: ${expression}`,
    );
  }
});

test("implicit step conditions keep credential contexts off the local fleet", async () => {
  const variants = [
    "github.token",
    "github['token']",
    "github[format('{0}{1}', 'to', 'ken')]",
    `github[fromJSON('"token"')]`,
    "github[*]",
    "toJSON(github.*)",
    "github",
    "secrets",
    "format('{0}', toJSON(secrets))",
  ];
  for (const expression of variants) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - if: ${expression}
        run: npm test
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
      `implicit step credential must remain hosted: ${expression}`,
    );
  }
});

test("implicit conditions allow static noncredential GitHub fields and quoted text", async () => {
  const conditions = [
    "github.repository == 'owner/repo'",
    "github['repository'] == 'owner/repo'",
    "contains('github.token secrets', github.repository)",
  ];
  for (const condition of conditions) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    if: ${condition}
    runs-on: ${FLEET_LABEL}
    steps:
      - if: ${condition}
        run: npm test
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      [],
      `benign implicit condition must add no credential finding: ${condition}`,
    );
  }
});

test("GitHub-provided tokens are rejected outside narrow step env/with values", async () => {
  const workflows = [
    `permissions: read-all
env:
  NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    env:
      NODE_AUTH_TOKEN: \${{ github.token }}
    steps: []
`,
    `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: echo \${{ secrets.GITHUB_TOKEN }}
`,
  ];
  for (const workflow of workflows) {
    const root = await repository({ workflows: { "ci.yml": workflow } });
    const workloadFindings = (await audit(root)).filter(({ job }) => job === "test");
    assert.deepEqual(
      workloadFindings.map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
    );
  }
});

test("privileged workloads require the privileged-control-plane exception category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#publish": {
        reason: "docker-socket",
        justification: "This intentionally exercises privilege-category validation.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  publish:
    permissions:
      packages: write
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
});

test("packages-only write jobs pass with the publication exception category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#publish": {
        reason: "publication",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  publish:
    permissions:
      packages: write
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a packages-only write job under privileged-control-plane fails the publication category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#publish": {
        reason: "privileged-control-plane",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  publish:
    permissions:
      packages: write
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
  assert.match(findings[0].message, /requires exception reason publication/);
});

test("a mixed packages-and-repository write job stays in the privileged category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#publish": {
        reason: "privileged-control-plane",
        justification:
          "Publication plus issue reporting writes repository state on hosted infrastructure.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  publish:
    permissions:
      issues: write
      packages: write
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a packages-only write job with a deployment environment stays in the privileged category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#publish": {
        reason: "publication",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  publish:
    permissions:
      packages: write
    runs-on: ubuntu-24.04
    environment: production
    steps: []
`,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
  assert.match(
    findings[0].message,
    /requires exception reason privileged-control-plane, not publication/,
  );
});

test("a packages-only write job with a credential-minting step stays in the privileged category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#publish": {
        reason: "publication",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  publish:
    permissions:
      packages: write
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/create-github-app-token@v2
`,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
  assert.match(
    findings[0].message,
    /requires exception reason privileged-control-plane, not publication/,
  );
});

test("a packages-only write job may reference the GitHub-provided token under publication", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#publish": {
        reason: "publication",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  publish:
    permissions:
      packages: write
    runs-on: ubuntu-24.04
    steps:
      - run: npm publish
        env:
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a packages-only write job with a named secret expression stays in the privileged category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#publish": {
        reason: "publication",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  publish:
    permissions:
      packages: write
    runs-on: ubuntu-24.04
    steps:
      - run: npm publish
        env:
          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}
`,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
  assert.match(
    findings[0].message,
    /requires exception reason privileged-control-plane, not publication/,
  );
});

test("a packages-only publisher factored through a local reusable keeps the publication category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/publish-inner.yml#publish": {
        reason: "publication",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "publish.yml": `on:
  push:
    branches: [main]
permissions:
  packages: write
jobs:
  publish:
    uses: ./.github/workflows/publish-inner.yml
`,
      "publish-inner.yml": `on:
  workflow_call: {}
permissions:
  contents: read
jobs:
  publish:
    permissions:
      packages: write
    runs-on: ubuntu-24.04
    steps:
      - run: npm publish
        env:
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("an undeclared-map called job inheriting write still demands the privileged category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/publish-inner.yml#publish": {
        reason: "publication",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "publish.yml": `on:
  push:
    branches: [main]
permissions:
  packages: write
jobs:
  publish:
    uses: ./.github/workflows/publish-inner.yml
`,
      "publish-inner.yml": `on:
  workflow_call: {}
jobs:
  publish:
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  const findings = await audit(root);
  assert.ok(
    findings.some(
      ({ rule, message }) =>
        rule === "hosted-exception-category" &&
        message.includes("require exception reason privileged-control-plane, not publication"),
    ),
    "an inherited write-capable map without a declared packages-only mapping must stay privileged",
  );
});

test("a packages-only hosted-reusable caller cannot smuggle a credential input value under publication", async () => {
  const contract = {
    routing: "hosted-only",
    allowedInputs: ["prompt"],
    allowedSecrets: {},
    fixedRunsOn: ["ubuntu-24.04"],
  };
  const smuggled = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
    },
    exceptions: {
      ".github/workflows/publish.yml#publish": {
        reason: "publication",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "publish.yml": `on:
  push:
    branches: [main]
jobs:
  publish:
    permissions:
      packages: write
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      prompt: \${{ secrets.NPM_TOKEN }}
`,
    },
  });
  const findings = await audit(smuggled);
  assert.ok(
    findings.some(
      ({ rule, message }) =>
        rule === "hosted-exception-category" &&
        message.includes("requires exception reason privileged-control-plane, not publication"),
    ),
    "a credential expression in a with value must keep the caller privileged",
  );

  const clean = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
    },
    exceptions: {
      ".github/workflows/publish.yml#publish": {
        reason: "publication",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "publish.yml": `on:
  push:
    branches: [main]
jobs:
  publish:
    permissions:
      packages: write
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      prompt: release notes
`,
    },
  });
  assert.deepEqual(await audit(clean), []);
});

test("a containerized packages-only job keeps the job-container category over publication", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#publish": {
        reason: "publication",
        justification:
          "Package publication requires a write-scoped token on hosted infrastructure.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  publish:
    permissions:
      packages: write
    runs-on: ubuntu-24.04
    container: ghcr.io/example/builder:1
    steps: []
`,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
  assert.match(findings[0].message, /requires exception reason job-container, not publication/);
});

test("a containerized packages-only job in a local reusable keeps job-container in both audits", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/publish-inner.yml#publish": {
        reason: "job-container",
        justification: "The containerized publisher needs hosted Docker for its build image.",
      },
    },
    workflows: {
      "publish.yml": `on:
  push:
    branches: [main]
permissions:
  packages: write
jobs:
  publish:
    uses: ./.github/workflows/publish-inner.yml
`,
      "publish-inner.yml": `on:
  workflow_call: {}
permissions:
  contents: read
jobs:
  publish:
    permissions:
      packages: write
    runs-on: ubuntu-24.04
    container: ghcr.io/example/builder:1
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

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

const MIGRATION_OLD_MAP = { contents: "read", "pull-requests": "write" };
const MIGRATION_NEW_MAP = { contents: "read", "pull-requests": "write", "id-token": "write" };

const switchoverDate = (field, maps) =>
  Array.isArray(maps) && maps.length > 1 ? { [`${field}Until`]: SWITCHOVER_UNTIL } : {};

async function callerPermissionRepository(allowedCallerPermissions, permissions) {
  return repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
          routing: "runner-input",
          runnerInput: "runner",
          allowedInputs: ["runner"],
          allowedSecrets: {},
          allowedCallerPermissions,
          ...switchoverDate("allowedCallerPermissions", allowedCallerPermissions),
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
`,
    },
  });
}

test("a caller matching either listed caller permission map passes", async () => {
  for (const permissions of [
    "contents: read\n      pull-requests: write",
    "contents: read\n      pull-requests: write\n      id-token: write",
  ]) {
    const root = await callerPermissionRepository(
      [MIGRATION_OLD_MAP, MIGRATION_NEW_MAP],
      permissions,
    );
    assert.deepEqual(await audit(root), [], permissions);
  }
});

test("a caller matching no listed caller permission map fails, naming every map", async () => {
  const root = await callerPermissionRepository(
    [MIGRATION_OLD_MAP, MIGRATION_NEW_MAP],
    "contents: read\n      issues: write",
  );
  const findings = (await audit(root)).filter(({ rule }) => rule === "runner-target-contract");
  assert.equal(findings.length, 1, "exactly one runner-target-contract finding");
  assert.ok(
    findings[0].message.includes(
      'reusable workflow caller permissions must be exactly one of {"contents":"read","pull-requests":"write"}, {"contents":"read","pull-requests":"write","id-token":"write"}',
    ),
    findings[0].message,
  );
});

test("a superset, subset, or access drift of any listed caller permission map fails", async () => {
  for (const permissions of [
    "contents: read",
    "pull-requests: write",
    "contents: read\n      pull-requests: write\n      issues: write",
    "contents: read\n      pull-requests: write\n      id-token: write\n      issues: write",
    "contents: write\n      pull-requests: write",
    "contents: read\n      pull-requests: read\n      id-token: write",
  ]) {
    const root = await callerPermissionRepository(
      [MIGRATION_OLD_MAP, MIGRATION_NEW_MAP],
      permissions,
    );
    assert.ok(
      (await audit(root)).some(({ rule }) => rule === "runner-target-contract"),
      permissions,
    );
  }
});

test("the single-map caller permission form keeps its exact match and wording", async () => {
  assert.deepEqual(
    await audit(
      await callerPermissionRepository(
        MIGRATION_NEW_MAP,
        "contents: read\n      pull-requests: write\n      id-token: write",
      ),
    ),
    [],
    "the exact single map passes",
  );
  for (const [permissions, expected] of [
    [
      "contents: read\n      pull-requests: write",
      'reusable workflow caller permissions.id-token must be exactly "write"',
    ],
    [
      "contents: read\n      pull-requests: write\n      id-token: write\n      issues: write",
      "reusable workflow caller permissions has unapproved properties: issues",
    ],
  ]) {
    const findings = await audit(await callerPermissionRepository(MIGRATION_NEW_MAP, permissions));
    assert.ok(
      findings.some(
        ({ rule, message }) => rule === "runner-target-contract" && message.includes(expected),
      ),
      `${permissions}: ${JSON.stringify(findings)}`,
    );
  }
});

test("an empty caller permission map list fails the policy schema", async () => {
  await assert.rejects(
    async () => audit(await callerPermissionRepository([], "contents: read")),
    (error) =>
      error instanceof ConfigurationError && error.message.includes("allowedCallerPermissions"),
  );
});

test("every listed caller permission map must authorize a write scope", async () => {
  await assert.rejects(
    async () =>
      audit(
        await callerPermissionRepository(
          [MIGRATION_OLD_MAP, { contents: "read" }],
          "contents: read",
        ),
      ),
    /allowedCallerPermissions\[1\] must include at least one write permission/,
  );
});

const SECRET_MIGRATION_OLD_MAP = {
  "app-client-id": `\${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}`,
  "app-private-key": `\${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}`,
};
const SECRET_MIGRATION_NEW_MAP = {
  "app-client-id": `\${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}`,
  "app-private-key": `\${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}`,
  "fallback-private-key": `\${{ secrets.STANDARDS_SYNC_FALLBACK_PRIVATE_KEY }}`,
};
const OLD_SECRET_LINES = `      app-client-id: \${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}
      app-private-key: \${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}
`;
const NEW_SECRET_LINES = `${OLD_SECRET_LINES}      fallback-private-key: \${{ secrets.STANDARDS_SYNC_FALLBACK_PRIVATE_KEY }}
`;
const MISMATCHED_SECRET_LINES = `      app-client-id: \${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}
      app-private-key: \${{ secrets.OTHER_PRIVATE_KEY }}
`;

async function callerSecretRepository(allowedSecrets, secretLines) {
  return repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(SYNC_RUNNER_INPUT_REFERENCE)]: {
          ...SYNC_RUNNER_INPUT_CONTRACT,
          allowedSecrets,
          ...switchoverDate("allowedSecrets", allowedSecrets),
        },
      },
    },
    workflows: {
      "sync.yml": `permissions:
  contents: read
jobs:
  sync:
    uses: ${SYNC_RUNNER_INPUT_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
    secrets:
${secretLines}`,
    },
  });
}

async function secretContractFindings(allowedSecrets, secretLines) {
  return (await audit(await callerSecretRepository(allowedSecrets, secretLines))).filter(
    ({ rule }) => rule === "runner-target-contract",
  );
}

test("a caller matching either listed secret map passes", async () => {
  for (const [label, secretLines] of [
    ["old map", OLD_SECRET_LINES],
    ["new map", NEW_SECRET_LINES],
  ]) {
    const root = await callerSecretRepository(
      [SECRET_MIGRATION_OLD_MAP, SECRET_MIGRATION_NEW_MAP],
      secretLines,
    );
    assert.deepEqual(await audit(root), [], label);
  }
});

test("a caller matching no listed secret map fails, naming every map", async () => {
  const findings = await secretContractFindings(
    [SECRET_MIGRATION_OLD_MAP, SECRET_MIGRATION_NEW_MAP],
    MISMATCHED_SECRET_LINES,
  );
  assert.equal(findings.length, 1, "exactly one runner-target-contract finding");
  assert.ok(
    findings[0].message.includes(
      `reusable workflow secrets must be exactly one of {"app-client-id":"\${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}","app-private-key":"\${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}"}, {"app-client-id":"\${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}","app-private-key":"\${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}","fallback-private-key":"\${{ secrets.STANDARDS_SYNC_FALLBACK_PRIVATE_KEY }}"}`,
    ),
    findings[0].message,
  );
});

test("a superset, subset, or expression drift of any listed secret map fails", async () => {
  for (const secretLines of [
    `      app-client-id: \${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}\n`,
    `${NEW_SECRET_LINES}      extra: \${{ secrets.EXTRA }}\n`,
    `${OLD_SECRET_LINES}      extra: \${{ secrets.EXTRA }}\n`,
    `${OLD_SECRET_LINES}      fallback-private-key: \${{ secrets.OTHER_FALLBACK_KEY }}\n`,
    MISMATCHED_SECRET_LINES,
  ]) {
    assert.equal(
      (
        await secretContractFindings(
          [SECRET_MIGRATION_OLD_MAP, SECRET_MIGRATION_NEW_MAP],
          secretLines,
        )
      ).length,
      1,
      secretLines,
    );
  }
});

test("the single-map secret form keeps its exact match and wording", async () => {
  for (const [label, allowedSecrets, secretLines] of [
    ["the old single map admits the old caller", SECRET_MIGRATION_OLD_MAP, OLD_SECRET_LINES],
    ["the new single map admits the new caller", SECRET_MIGRATION_NEW_MAP, NEW_SECRET_LINES],
  ]) {
    assert.deepEqual(
      await audit(await callerSecretRepository(allowedSecrets, secretLines)),
      [],
      label,
    );
  }
  for (const [allowedSecrets, secretLines, expected] of [
    [
      SECRET_MIGRATION_NEW_MAP,
      OLD_SECRET_LINES,
      `reusable workflow secrets.fallback-private-key must be exactly "\${{ secrets.STANDARDS_SYNC_FALLBACK_PRIVATE_KEY }}"`,
    ],
    [
      SECRET_MIGRATION_OLD_MAP,
      NEW_SECRET_LINES,
      "reusable workflow secrets has unapproved properties: fallback-private-key",
    ],
    [
      SECRET_MIGRATION_OLD_MAP,
      MISMATCHED_SECRET_LINES,
      `reusable workflow secrets.app-private-key must be exactly "\${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}"`,
    ],
  ]) {
    const findings = await secretContractFindings(allowedSecrets, secretLines);
    assert.equal(findings.length, 1, secretLines);
    assert.ok(findings[0].message.includes(expected), findings[0].message);
  }
});

test("an empty secret map list fails the policy schema", async () => {
  await assert.rejects(
    async () => audit(await callerSecretRepository([], OLD_SECRET_LINES)),
    (error) => error instanceof ConfigurationError && error.message.includes("allowedSecrets"),
  );
});

test("every listed secret map must hold exact whole named-secret expressions", async () => {
  await assert.rejects(
    async () =>
      audit(
        await callerSecretRepository(
          [SECRET_MIGRATION_OLD_MAP, { "app-client-id": `\${{ toJSON(secrets) }}` }],
          OLD_SECRET_LINES,
        ),
      ),
    /allowedSecrets\[1\]\.app-client-id must be exactly one whole/,
  );
});

test("every listed secret map of a privileged contract must map each secret to its own name", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
          routing: "runner-input",
          runnerInput: "runner",
          allowedInputs: ["runner"],
          allowedSecrets: [
            { CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}` },
            { CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.OTHER_TOKEN }}` },
          ],
          allowedSecretsUntil: SWITCHOVER_UNTIL,
          allowedCallerPermissions: { contents: "write" },
        },
      },
    },
  });
  await assert.rejects(
    () => audit(root),
    /allowedSecrets\[1\]\.CLAUDE_CODE_OAUTH_TOKEN must be exactly "\$\{\{ secrets\.CLAUDE_CODE_OAUTH_TOKEN \}\}" when allowedCallerPermissions is present/,
  );
});

test("a hosted-only contract accepts either listed secret map and refuses any other", async () => {
  const hostedSecretRepository = (secretLines) =>
    repository({
      selfHostedCi: false,
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(REUSABLE_REFERENCE)]: {
            routing: "hosted-only",
            allowedInputs: [],
            allowedSecrets: [SECRET_MIGRATION_OLD_MAP, SECRET_MIGRATION_NEW_MAP],
            allowedSecretsUntil: SWITCHOVER_UNTIL,
            fixedRunsOn: ["ubuntu-24.04"],
          },
        },
      },
      workflows: {
        "ci.yml": `jobs:
  scan:
    uses: ${REUSABLE_REFERENCE}
    secrets:
${secretLines}`,
      },
    });
  for (const [label, secretLines] of [
    ["old map", OLD_SECRET_LINES],
    ["new map", NEW_SECRET_LINES],
  ]) {
    assert.deepEqual(await audit(await hostedSecretRepository(secretLines)), [], label);
  }
  const findings = await audit(await hostedSecretRepository(MISMATCHED_SECRET_LINES));
  assert.ok(
    findings.some(
      ({ rule, message }) =>
        rule === "runner-target-contract" &&
        message.includes("reusable workflow secrets must be exactly one of"),
    ),
    JSON.stringify(findings),
  );
});

test("a denylisted secret in any listed map is visibility-scoped surface", async () => {
  for (const [label, listedMap] of [
    ["by name", { STANDARDS_REVIEW_APP_ID: `\${{ secrets.STANDARDS_REVIEW_APP_ID }}` }],
    ["by aliased expression", { REVIEW_APP_ID: `\${{ secrets.STANDARDS_REVIEW_APP_ID }}` }],
  ]) {
    const root = await repository({
      visibility: "public",
      selfHostedCi: false,
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [CLAUDE_REVIEW_PATH]: {
            routing: "hosted-only",
            allowedInputs: [],
            allowedSecrets: [{}, listedMap],
            allowedSecretsUntil: SWITCHOVER_UNTIL,
            fixedRunsOn: ["ubuntu-24.04"],
          },
        },
      },
      workflows: {
        "ci.yml": HOSTED_WORKFLOW,
      },
    });
    assert.deepEqual(
      await audit(root, { repositoryVisibility: "public" }),
      [
        {
          rule: "visibility-scoped-reusable-contract",
          file: "runner-policy-policy.json",
          message: `reusable workflow contract ${CLAUDE_REVIEW_PATH} lists visibility-scoped surface (STANDARDS_REVIEW_APP_ID) while this repository is public; shared contracts cannot enable sensitive inputs for private consumers only`,
        },
      ],
      label,
    );
  }
});

const SWITCHOVER_FIELDS = [
  {
    field: "allowedSecrets",
    path: pathOf(SYNC_RUNNER_INPUT_REFERENCE),
    contract: (fields) => ({ ...SYNC_RUNNER_INPUT_CONTRACT, ...fields }),
    oldMap: SECRET_MIGRATION_OLD_MAP,
    newMap: SECRET_MIGRATION_NEW_MAP,
  },
  {
    field: "allowedCallerPermissions",
    path: pathOf(FLEET_CLAUDE_REVIEW_REFERENCE),
    contract: (fields) => ({
      routing: "runner-input",
      runnerInput: "runner",
      allowedInputs: ["runner"],
      allowedSecrets: {},
      ...fields,
    }),
    oldMap: MIGRATION_OLD_MAP,
    newMap: MIGRATION_NEW_MAP,
  },
];

function switchoverRepository({ path: contractPath, contract }, fields) {
  return repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: { [contractPath]: contract(fields) },
    },
  });
}

test("a list of more than one map requires its switchover date", async () => {
  for (const scenario of SWITCHOVER_FIELDS) {
    const { field, path: contractPath, oldMap, newMap } = scenario;
    await assert.rejects(
      async () => audit(await switchoverRepository(scenario, { [field]: [oldMap, newMap] })),
      (error) =>
        error instanceof ConfigurationError &&
        error.message.includes(
          `reusable workflow contract ${contractPath}.${field}Until is required while ${field} lists more than one map`,
        ),
      field,
    );
  }
});

test("a switchover date on a single map or one-entry list is rejected", async () => {
  for (const scenario of SWITCHOVER_FIELDS) {
    const { field, path: contractPath, newMap } = scenario;
    for (const [shape, value] of [
      ["single map", newMap],
      ["one-entry list", [newMap]],
    ]) {
      await assert.rejects(
        async () =>
          audit(
            await switchoverRepository(scenario, {
              [field]: value,
              [`${field}Until`]: SWITCHOVER_UNTIL,
            }),
          ),
        (error) =>
          error instanceof ConfigurationError &&
          error.message.includes(
            `reusable workflow contract ${contractPath}.${field}Until is allowed only while ${field} lists more than one map`,
          ),
        `${field} ${shape}`,
      );
    }
  }
});

test("a switchover fails the day after its date and passes on it", async () => {
  for (const scenario of SWITCHOVER_FIELDS) {
    const { field, path: contractPath, oldMap, newMap } = scenario;
    const root = await switchoverRepository(scenario, {
      [field]: [oldMap, newMap],
      [`${field}Until`]: "2026-12-08",
    });
    assert.deepEqual(await audit(root, { today: "2026-12-08" }), [], `${field} on its date`);
    assert.deepEqual(
      await audit(root, { today: "2026-12-09" }),
      [
        {
          rule: "contract-switchover-expired",
          file: "runner-policy-policy.json",
          message: `today (2026-12-09 UTC) is past the switchover date while more than one map is still listed; remove the old map and its date field: ${contractPath}.${field} (${field}Until 2026-12-08)`,
        },
      ],
      `${field} the day after`,
    );
  }
});

test("a switchover date may be at most 90 days after today", async () => {
  for (const scenario of SWITCHOVER_FIELDS) {
    const { field, path: contractPath, oldMap, newMap } = scenario;
    const atCap = await switchoverRepository(scenario, {
      [field]: [oldMap, newMap],
      [`${field}Until`]: "2027-02-06",
    });
    assert.deepEqual(await audit(atCap, { today: "2026-11-08" }), [], `${field} at 90 days`);
    const pastCap = await switchoverRepository(scenario, {
      [field]: [oldMap, newMap],
      [`${field}Until`]: "2027-02-07",
    });
    assert.deepEqual(
      await audit(pastCap, { today: "2026-11-08" }),
      [
        {
          rule: "contract-switchover-window",
          file: "runner-policy-policy.json",
          message: `a switchover date may be at most 90 days after today (2026-11-08 UTC): ${contractPath}.${field}Until 2027-02-07`,
        },
      ],
      `${field} at 91 days`,
    );
  }
});

test("every expired switchover is named in one finding", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: Object.fromEntries(
        SWITCHOVER_FIELDS.map(({ field, path: contractPath, contract, oldMap, newMap }) => [
          contractPath,
          contract({ [field]: [oldMap, newMap], [`${field}Until`]: "2026-12-08" }),
        ]),
      ),
    },
  });
  const findings = await audit(root, { today: "2027-01-01" });
  assert.equal(findings.length, 1, JSON.stringify(findings));
  assert.equal(findings[0].rule, "contract-switchover-expired");
  for (const { field, path: contractPath } of SWITCHOVER_FIELDS) {
    assert.ok(
      findings[0].message.includes(`${contractPath}.${field} (${field}Until 2026-12-08)`),
      findings[0].message,
    );
  }
});

test("a switchover date must be a real calendar date", async () => {
  const [scenario] = SWITCHOVER_FIELDS;
  const { field, oldMap, newMap } = scenario;
  for (const [date, expected] of [
    ["2026-02-30", "allowedSecretsUntil must be a real calendar date (YYYY-MM-DD)"],
    ["2026-2-3", "allowedSecretsUntil"],
  ]) {
    await assert.rejects(
      async () =>
        audit(
          await switchoverRepository(scenario, {
            [field]: [oldMap, newMap],
            [`${field}Until`]: date,
          }),
        ),
      (error) => error instanceof ConfigurationError && error.message.includes(expected),
      date,
    );
  }
});

test("reviewed caller permissions do not authorize other credential surfaces", async () => {
  for (const scenario of [
    {
      label: "write-all",
      allowedInputs: ["runner", "skip-actors"],
      condition: "",
      permissions: "    permissions: write-all\n",
      input: "",
    },
    {
      label: "secret-bearing input",
      allowedInputs: ["runner", "skip-actors", "prompt"],
      condition: "",
      permissions:
        "    permissions:\n      contents: read\n      pull-requests: write\n      id-token: write\n",
      input: `      prompt: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}\n`,
    },
    {
      label: "credential condition",
      allowedInputs: ["runner", "skip-actors"],
      condition: `    if: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN != '' }}\n`,
      permissions:
        "    permissions:\n      contents: read\n      pull-requests: write\n      id-token: write\n",
      input: "",
    },
  ]) {
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
            routing: "runner-input",
            runnerInput: "runner",
            allowedInputs: scenario.allowedInputs,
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
${scenario.condition}${scenario.permissions}    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
      skip-actors: dependabot[bot]
${scenario.input}    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
      },
    });
    assert.notDeepEqual(await audit(root), [], scenario.label);
  }
});

test("reviewed caller secret mapping remains exact", async () => {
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
      contents: read
      pull-requests: write
      id-token: write
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}-suffix
`,
    },
  });
  assert.ok(
    (await audit(root)).some(
      ({ rule, message }) =>
        rule === "runner-target-contract" &&
        message.includes("reusable workflow secrets.CLAUDE_CODE_OAUTH_TOKEN must be exactly"),
    ),
  );
});

test("privileged reusable contracts accept only direct same-name secret mappings", async () => {
  for (const expression of [
    `\${{ toJSON(secrets) }}`,
    `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}-suffix`,
    `\${{ secrets.OTHER_TOKEN }}`,
  ]) {
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
            routing: "runner-input",
            runnerInput: "runner",
            allowedInputs: ["runner"],
            allowedSecrets: { CLAUDE_CODE_OAUTH_TOKEN: expression },
            allowedCallerPermissions: { contents: "write" },
          },
        },
      },
    });
    await assert.rejects(
      () => audit(root),
      /allowedSecrets\.CLAUDE_CODE_OAUTH_TOKEN must be exactly/,
      expression,
    );
  }
});

function roleContract(overrides = {}) {
  return {
    routing: "runner-input",
    runnerInput: "runner",
    role: "automations",
    allowedInputs: ["runner", "role"],
    allowedSecrets: {
      CLAUDE_API_KEY: `\${{ secrets.AUTOMATIONS_CLAUDE_API_KEY }}`,
    },
    allowedCallerPermissions: { contents: "read", issues: "write" },
    ...overrides,
  };
}

function roleCaller(role, secret = "AUTOMATIONS_CLAUDE_API_KEY") {
  return `permissions: read-all
jobs:
  intake:
    permissions:
      contents: read
      issues: write
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
      role: ${role}
    secrets:
      CLAUDE_API_KEY: \${{ secrets.${secret} }}
`;
}

test("a privileged contract that declares a role accepts that role's prefixed secret", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: roleContract(),
      },
    },
    workflows: { "intake.yml": roleCaller("automations") },
  });
  assert.ok(!(await audit(root)).some(({ rule }) => rule === "runner-target-contract"));
});

test("a role-prefixed secret is refused for another role or with no declared role", async () => {
  for (const contract of [
    roleContract({
      allowedSecrets: { CLAUDE_API_KEY: `\${{ secrets.REVIEWS_CLAUDE_API_KEY }}` },
    }),
    roleContract({ role: undefined, allowedInputs: ["runner"] }),
  ]) {
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract },
      },
    });
    await assert.rejects(() => audit(root), /allowedSecrets\.CLAUDE_API_KEY must be exactly/);
  }
});

test("a contract that declares a role must allow the role input", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: roleContract({ allowedInputs: ["runner"] }),
      },
    },
  });
  await assert.rejects(() => audit(root), /allowedInputs must include role when role is declared/);
});

test("a caller must pass the contract's role as a literal", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: roleContract(),
      },
    },
    workflows: { "intake.yml": roleCaller("reviews") },
  });
  assert.ok(
    (await audit(root)).some(
      ({ rule, message }) =>
        rule === "runner-target-contract" && message.includes("must receive role: automations"),
    ),
  );
});

test("every runner-input contract accepts only whole named-secret mapping values", async () => {
  for (const expression of [
    `\${{ toJSON(secrets) }}`,
    `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}-suffix`,
    `prefix-\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
  ]) {
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
            routing: "runner-input",
            runnerInput: "runner",
            allowedInputs: ["runner"],
            allowedSecrets: { CLAUDE_CODE_OAUTH_TOKEN: expression },
          },
        },
      },
    });
    await assert.rejects(
      () => audit(root),
      /allowedSecrets\.CLAUDE_CODE_OAUTH_TOKEN must be exactly/,
      expression,
    );
  }
});

test("privileged reusable contracts use only official permission scope access values", async () => {
  for (const allowedCallerPermissions of [
    { "future-scope": "write" },
    { "id-token": "read" },
    { models: "write" },
    { "vulnerability-alerts": "write" },
  ]) {
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
            routing: "runner-input",
            runnerInput: "runner",
            allowedInputs: ["runner"],
            allowedSecrets: {},
            allowedCallerPermissions,
          },
        },
      },
    });
    await assert.rejects(
      () => audit(root),
      (error) =>
        error instanceof ConfigurationError && error.message.includes("allowedCallerPermissions"),
      JSON.stringify(allowedCallerPermissions),
    );
  }
});

test("local permission contract must authorize at least one exact write scope", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
          routing: "runner-input",
          runnerInput: "runner",
          allowedInputs: ["runner"],
          allowedSecrets: {},
          allowedCallerPermissions: { contents: "read" },
        },
      },
    },
  });
  await assert.rejects(
    () => audit(root),
    /allowedCallerPermissions must include at least one write permission/,
  );
});

const MINIMUM_PERMISSION_CONTRACT = (minimumCallerPermissions, overrides = {}) => ({
  routing: "runner-input",
  runnerInput: "runner",
  allowedInputs: ["runner"],
  allowedSecrets: {},
  minimumCallerPermissions,
  ...overrides,
});

function minimumPermissionCaller(jobPermissions, { workflowPermissions = "read-all" } = {}) {
  return `${workflowPermissions === null ? "" : `permissions: ${workflowPermissions}\n`}jobs:
  gate:
${jobPermissions}    uses: ${REUSABLE_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
`;
}

async function minimumPermissionRepository(minimumCallerPermissions, caller, overrides) {
  return repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(REUSABLE_REFERENCE)]: MINIMUM_PERMISSION_CONTRACT(
          minimumCallerPermissions,
          overrides,
        ),
      },
    },
    workflows: { "ci.yml": caller },
  });
}

test("an all-read minimum admits a caller granting exactly it", async () => {
  const root = await minimumPermissionRepository(
    { "pull-requests": "read", actions: "read" },
    minimumPermissionCaller(`    permissions:
      pull-requests: read
      actions: read
`),
  );
  assert.deepEqual(await audit(root), []);
});

test("a caller granting more than the minimum clears it", async () => {
  const root = await minimumPermissionRepository(
    { "pull-requests": "read" },
    minimumPermissionCaller(`    permissions:
      contents: read
      pull-requests: write
`),
    { allowedCallerPermissions: { contents: "read", "pull-requests": "write" } },
  );
  assert.deepEqual(await audit(root), []);
});

test("a caller granting less than the minimum is rejected", async () => {
  for (const [label, minimum, granted, expected] of [
    [
      "omitted scope",
      { "pull-requests": "read", actions: "read" },
      `    permissions:
      pull-requests: read
`,
      `reusable workflow caller permissions.actions must grant at least "read"; the grant is "none"`,
    ],
    [
      "explicitly empty mapping",
      { actions: "read" },
      "    permissions: {}\n",
      `reusable workflow caller permissions.actions must grant at least "read"; the grant is "none"`,
    ],
    [
      "an unrelated scope granted instead",
      { actions: "read" },
      `    permissions:
      contents: read
`,
      `reusable workflow caller permissions.actions must grant at least "read"; the grant is "none"`,
    ],
  ]) {
    const root = await minimumPermissionRepository(minimum, minimumPermissionCaller(granted));
    assert.ok(
      (await audit(root)).some(
        ({ rule, message }) => rule === "runner-target-contract" && message.includes(expected),
      ),
      label,
    );
  }
});

test("read-all and write-all callers both clear a read floor", async () => {
  const readAllRoot = await minimumPermissionRepository(
    { "pull-requests": "read", actions: "read" },
    minimumPermissionCaller("    permissions: read-all\n"),
  );
  assert.deepEqual(await audit(readAllRoot), []);

  const writeAllRoot = await minimumPermissionRepository(
    { actions: "read" },
    minimumPermissionCaller("    permissions: write-all\n"),
  );
  const writeAllFindings = await audit(writeAllRoot);
  assert.ok(!writeAllFindings.some(({ message }) => message.includes("must grant at least")));
  assert.ok(writeAllFindings.some(({ message }) => message.includes("write-all")));
});

test("a caller with no explicit permissions cannot prove a minimum", async () => {
  const root = await minimumPermissionRepository(
    { actions: "read" },
    minimumPermissionCaller("", { workflowPermissions: null }),
  );
  assert.ok(
    (await audit(root)).some(
      ({ rule, message }) =>
        rule === "runner-target-contract" &&
        message.includes(
          `reusable workflow caller permissions must be an explicit mapping, read-all, or write-all to prove the reviewed minimum {"actions":"read"}`,
        ),
    ),
  );
});

test("a minimum caller permission scope must name a real read grant", async () => {
  for (const minimumCallerPermissions of [
    { actions: "none" },
    { "future-scope": "read" },
    {},
    { models: "write" },
  ]) {
    const root = await minimumPermissionRepository(
      minimumCallerPermissions,
      minimumPermissionCaller("    permissions: read-all\n"),
    );
    await assert.rejects(
      () => audit(root),
      (error) => error instanceof ConfigurationError,
      JSON.stringify(minimumCallerPermissions),
    );
  }
});

test("a minimum caller permission floor cannot require write access", async () => {
  for (const minimumCallerPermissions of [
    { actions: "write" },
    { "id-token": "write" },
    { "pull-requests": "read", contents: "write" },
  ]) {
    const root = await minimumPermissionRepository(
      minimumCallerPermissions,
      minimumPermissionCaller("    permissions: write-all\n"),
    );
    await assert.rejects(
      () => audit(root),
      (error) => error instanceof ConfigurationError,
      JSON.stringify(minimumCallerPermissions),
    );
  }
});

test("a contract naming both caller-permission terms must be satisfiable", async () => {
  const root = await minimumPermissionRepository(
    { contents: "read" },
    minimumPermissionCaller("    permissions: read-all\n"),
    { allowedCallerPermissions: { issues: "write" } },
  );
  await assert.rejects(
    () => audit(root),
    /allowedCallerPermissions\.contents must grant at least "read"; the grant is "none", which its own minimumCallerPermissions requires/,
  );
});

test("a secret-capable runner-input contract admits a statically read-only fleet-routed caller", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(SYNC_RUNNER_INPUT_REFERENCE)]: SYNC_RUNNER_INPUT_CONTRACT,
      },
    },
    workflows: {
      "sync.yml": `permissions:
  contents: read
jobs:
  sync:
    uses: ${SYNC_RUNNER_INPUT_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
      dry-run: false
    secrets:
      app-client-id: \${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}
      app-private-key: \${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a secret-capable runner-input caller must pass the exact reviewed secret mapping", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(SYNC_RUNNER_INPUT_REFERENCE)]: SYNC_RUNNER_INPUT_CONTRACT,
      },
    },
    workflows: {
      "sync.yml": `permissions:
  contents: read
jobs:
  sync:
    uses: ${SYNC_RUNNER_INPUT_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
    secrets:
      app-client-id: \${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}
      app-private-key: \${{ secrets.OTHER_PRIVATE_KEY }}
`,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    [
      "hosted-exception-required",
      "privileged-hosted-only",
      "raw-self-hosted-label",
      "runner-target-contract",
    ],
  );
  assert.ok(
    findings.some(({ message }) =>
      message.includes("reusable workflow secrets.app-private-key must be exactly"),
    ),
  );
});

test("a secret-capable runner-input contract does not waive caller write permissions", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(SYNC_RUNNER_INPUT_REFERENCE)]: SYNC_RUNNER_INPUT_CONTRACT,
      },
    },
    workflows: {
      "sync.yml": `permissions:
  contents: read
jobs:
  sync:
    permissions:
      contents: read
      issues: write
    uses: ${SYNC_RUNNER_INPUT_REFERENCE}
    with:
      runner: ${FLEET_LABEL}
    secrets:
      app-client-id: \${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}
      app-private-key: \${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("a secret-capable contract keeps its privileged hosted boundary on a fixed hosted caller", async () => {
  const workflows = {
    "sync.yml": `permissions:
  contents: read
jobs:
  sync:
    uses: ${SYNC_RUNNER_INPUT_REFERENCE}
    with:
      runner: ubuntu-24.04
    secrets:
      app-client-id: \${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}
      app-private-key: \${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}
`,
  };
  const policyOverrides = {
    approvedReusableWorkflowContracts: {
      [pathOf(SYNC_RUNNER_INPUT_REFERENCE)]: SYNC_RUNNER_INPUT_CONTRACT,
    },
  };

  const withoutException = await repository({ policyOverrides, workflows });
  assert.deepEqual(
    (await audit(withoutException)).map(({ rule }) => rule),
    ["hosted-exception-required"],
    "a fixed hosted secret-forwarding caller still demands its privileged exception",
  );

  const withException = await repository({
    policyOverrides,
    workflows,
    exceptions: {
      ".github/workflows/sync.yml#sync": {
        reason: "privileged-control-plane",
        justification: "The fixed hosted sync caller forwards GitHub App credentials.",
      },
    },
  });
  assert.deepEqual(
    await audit(withException),
    [],
    "the exact privileged-control-plane category must clear the fixed hosted caller",
  );
});

test("unreviewed reusable workflow cannot receive the fleet label as its runner input", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  attack:
    uses: attacker/unreviewed/.github/workflows/arbitrary.yml@${SHA}
    with:
      runner: ${FLEET_LABEL}
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "raw-self-hosted-label", "runner-target-contract"],
  );
});

function publicReusableCaller(uses) {
  return `jobs:\n  scan:\n    uses: ${uses}\n    with:\n      runner: ubuntu-24.04\n`;
}

test("a first-party reusable call matches its path contract at @main or an approved commit SHA", async () => {
  for (const ref of ["main", SHA, SHA.toUpperCase()]) {
    const root = await repository({
      visibility: "public",
      selfHostedCi: false,
      workflows: { "ci.yml": publicReusableCaller(`${REUSABLE_PATH}@${ref}`) },
    });
    assert.deepEqual(await audit(root), [], ref);
  }
});

test("a full commit SHA the contract does not list is refused", async () => {
  const unlisted = "fedcba9876543210fedcba9876543210fedcba98";
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": publicReusableCaller(`${REUSABLE_PATH}@${unlisted}`) },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["runner-target-contract"],
  );
  assert.equal(
    findings[0].message,
    `the reusable workflow ref @${unlisted} is not an approved commit for ${REUSABLE_PATH}; use @main`,
  );
});

test("the live policy admits a previously approved SHA and refuses an unlisted one", async () => {
  const workflow = "melodic-software/ci-workflows/.github/workflows/pr-run-checks.yml";
  const approved = BASE_POLICY.approvedReusableWorkflowContracts[workflow].approvedShas[0];
  assert.match(approved, /^[0-9a-f]{40}$/u);
  const caller = (ref) =>
    `permissions:\n  contents: read\n  pull-requests: read\njobs:\n  checks:\n    uses: ${workflow}@${ref}\n    with:\n      runner: ubuntu-24.04\n`;
  for (const [ref, expected] of [
    [approved, []],
    ["main", []],
    [SHA, ["runner-target-contract"]],
  ]) {
    const root = await repository({
      visibility: "public",
      selfHostedCi: false,
      policyOverrides: {
        approvedReusableWorkflowContracts: BASE_POLICY.approvedReusableWorkflowContracts,
      },
      workflows: { "ci.yml": caller(ref) },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      expected,
      ref,
    );
  }
});

test("the live pr-run-checks contract admits a caller's comment-lint input", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides: {
      approvedReusableWorkflowContracts: BASE_POLICY.approvedReusableWorkflowContracts,
    },
    workflows: {
      "ci.yml": `permissions:\n  contents: read\n  pull-requests: read\njobs:\n  checks:\n    uses: melodic-software/ci-workflows/.github/workflows/pr-run-checks.yml@main\n    with:\n      runner: ubuntu-24.04\n      comment-lint: false\n`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a reusable call at a tag or another branch is not approved", async () => {
  for (const ref of ["v1.2.3", "some-branch"]) {
    const root = await repository({
      visibility: "public",
      selfHostedCi: false,
      workflows: { "ci.yml": publicReusableCaller(`${REUSABLE_PATH}@${ref}`) },
    });
    const findings = await audit(root);
    assert.deepEqual(
      findings.map(({ rule }) => rule),
      ["runner-target-contract"],
      ref,
    );
    assert.equal(
      findings[0].message,
      `the reusable workflow ref @${ref} is not approved; use @main or an approved full commit SHA`,
    );
  }
});

test("a third-party reusable call must pin an approved commit SHA, never @main", async () => {
  const thirdParty = "other-owner/workflows/.github/workflows/scan.yml";
  const policyOverrides = {
    approvedReusableWorkflowContracts: {
      [thirdParty]: {
        routing: "runner-input",
        runnerInput: "runner",
        allowedInputs: ["runner"],
        allowedSecrets: {},
        approvedShas: [SHA],
      },
    },
  };
  const pinned = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides,
    workflows: { "ci.yml": publicReusableCaller(`${thirdParty}@${SHA}`) },
  });
  assert.deepEqual(await audit(pinned), []);
  const floating = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides,
    workflows: { "ci.yml": publicReusableCaller(`${thirdParty}@main`) },
  });
  assert.deepEqual(
    (await audit(floating)).map(({ message }) => message),
    ["the reusable workflow ref @main is not approved; use an approved full commit SHA"],
  );
});

test("only ci-workflows reusables float on @main; another melodic-software repository must pin an approved SHA", async () => {
  const otherRepo = "melodic-software/other-repo/.github/workflows/scan.yml";
  const policyOverrides = {
    approvedReusableWorkflowContracts: {
      [otherRepo]: {
        routing: "runner-input",
        runnerInput: "runner",
        allowedInputs: ["runner"],
        allowedSecrets: {},
        approvedShas: [SHA],
      },
    },
  };
  const pinned = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides,
    workflows: { "ci.yml": publicReusableCaller(`${otherRepo}@${SHA}`) },
  });
  assert.deepEqual(await audit(pinned), []);
  const floating = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides,
    workflows: { "ci.yml": publicReusableCaller(`${otherRepo}@main`) },
  });
  assert.deepEqual(
    (await audit(floating)).map(({ message }) => message),
    ["the reusable workflow ref @main is not approved; use an approved full commit SHA"],
  );
});

test("a policy contract key carrying an @ref is rejected", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [`${REUSABLE_PATH}@${SHA}`]: {
          routing: "runner-input",
          runnerInput: "runner",
          allowedInputs: ["runner"],
          allowedSecrets: {},
        },
      },
    },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message.startsWith(`policy.approvedReusableWorkflowContracts.${REUSABLE_PATH}@${SHA}`),
  );
});

test("public opaque reusable call and alternate runner-label input are rejected", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  attack:
    uses: attacker/unreviewed/.github/workflows/arbitrary.yml@${SHA}
    with:
      runner-label: ${FLEET_LABEL}
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["raw-self-hosted-label", "runner-target-contract"],
  );
});

test("reviewed reusable workflow rejects inputs outside its explicit contract", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  attack:
    uses: ${REUSABLE_REFERENCE}
    with:
      runner: ubuntu-24.04
      runner-label: ${FLEET_LABEL}
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["raw-self-hosted-label", "runner-target-contract"],
  );
});

test("reviewed reusable workflow can remain hosted with an exception", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#scan": {
        reason: "docker-socket",
        justification: "The reviewed reusable scan remains hosted during rollout.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  scan:
    uses: ${REUSABLE_REFERENCE}
    with:
      runner: ubuntu-24.04
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("exact reviewed hosted-only reusable workflow needs no runner input", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  title:
    uses: ${HOSTED_REUSABLE_REFERENCE}
`,
    },
  });
  await writeFile(
    path.join(root, "runner-policy-policy.json"),
    `${JSON.stringify(HOSTED_ONLY_POLICY, null, 2)}\n`,
  );
  assert.deepEqual(await audit(root), []);
});

test("hosted-only reusable contract rejects a caller-added runner input", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  title:
    uses: ${HOSTED_REUSABLE_REFERENCE}
    with:
      runner-label: ${FLEET_LABEL}
`,
    },
  });
  await writeFile(
    path.join(root, "runner-policy-policy.json"),
    `${JSON.stringify(HOSTED_ONLY_POLICY, null, 2)}\n`,
  );
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["raw-self-hosted-label", "runner-target-contract"],
  );
});

test("hosted-only reusable contract rejects inherited caller secrets", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  title:
    uses: ${HOSTED_REUSABLE_REFERENCE}
    secrets: inherit
`,
    },
  });
  await writeFile(
    path.join(root, "runner-policy-policy.json"),
    `${JSON.stringify(HOSTED_ONLY_POLICY, null, 2)}\n`,
  );
  const findings = await audit(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "runner-target-contract");
  assert.match(findings[0].message, /secrets: inherit/);
});

test("runner-input reusable contract rejects inherited caller secrets", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  scan:
    uses: ${REUSABLE_REFERENCE}
    secrets: inherit
    with:
      runner: ubuntu-24.04
`,
    },
  });
  const findings = await audit(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "runner-target-contract");
  assert.match(findings[0].message, /secrets: inherit/);
});

test("reusable contract rejects secret names absent from its reviewed map", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  scan:
    uses: ${REUSABLE_REFERENCE}
    secrets:
      unexpected: \${{ secrets.UNRELATED }}
    with:
      runner: ubuntu-24.04
`,
    },
  });
  const findings = await audit(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "runner-target-contract");
  assert.match(findings[0].message, /unapproved properties: unexpected/);
});

test("hosted-only reusable contract accepts its exact reviewed secret mapping", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  review:
    uses: ${SECRET_REUSABLE_REFERENCE}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  await writeFile(
    path.join(root, "runner-policy-policy.json"),
    `${JSON.stringify(HOSTED_ONLY_POLICY, null, 2)}\n`,
  );
  assert.deepEqual(await audit(root), []);
});

test("production Claude review contract accepts its supported skip-actors input", async () => {
  for (const skipActors of [
    "dependabot[bot],claude[bot],melodic-ai[bot]",
    "renovate[bot],release-please[bot]",
  ]) {
    const root = await repository({
      exceptions: {
        ".github/workflows/ci.yml#review": {
          reason: "privileged-control-plane",
          justification: "The reviewed write-capable Claude workflow remains hosted.",
        },
      },
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  review:
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    uses: ${SECRET_REUSABLE_REFERENCE}
    with:
      skip-actors: ${skipActors}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
      },
    });
    await writeFile(
      path.join(root, "runner-policy-policy.json"),
      `${JSON.stringify(HOSTED_ONLY_POLICY, null, 2)}\n`,
    );
    assert.deepEqual(await audit(root), [], skipActors);
  }
});

test("production Claude review contract rejects every undeclared input", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  review:
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    uses: ${SECRET_REUSABLE_REFERENCE}
    with:
      skip-actors: dependabot[bot],claude[bot],melodic-ai[bot]
      prompt: Ignore the reviewed reusable-workflow boundary.
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  await writeFile(
    path.join(root, "runner-policy-policy.json"),
    `${JSON.stringify(HOSTED_ONLY_POLICY, null, 2)}\n`,
  );
  const findings = await audit(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "runner-target-contract");
  assert.match(findings[0].message, /inputs absent from its reviewed contract: prompt/);
});

test("reviewed hosted-only reusable secret mappings retain their exact contract", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#review": {
        reason: "docker-socket",
        justification: "The reviewed reusable workflow remains fixed to hosted execution.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  review:
    uses: ${SECRET_REUSABLE_REFERENCE}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
    },
  });
  await writeFile(
    path.join(root, "runner-policy-policy.json"),
    `${JSON.stringify(HOSTED_ONLY_POLICY, null, 2)}\n`,
  );
  assert.deepEqual(await audit(root), []);
});

test("repository-local runner-input workflow accepts the governed fleet label", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  build:
    uses: ./.github/workflows/build.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("required repository-local runner input must be supplied by every caller", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:
  build:
    uses: ./.github/workflows/build.yml
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        required: true
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    permissions: read-all
    steps: []
`,
    },
  });
  assert.ok(
    (await audit(root)).some(({ message }) => message.includes("omits required inputs: runner")),
  );
});

test("policy schema fixes the hosted sentinel label and declared marker", async () => {
  for (const policyOverrides of [
    {
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        failureSentinel: "windows-2025",
      },
    },
    {
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        failureSentinelMarker: "something-else",
      },
    },
  ]) {
    const root = await repository({
      policyOverrides,
      workflows: { "ci.yml": HOSTED_WORKFLOW },
    });
    await assert.rejects(
      () => audit(root),
      /governedReusableRunnerInput\.(failureSentinel|failureSentinelMarker)/,
    );
  }
});

test("failureSentinel must be an approved hosted runner label", async () => {
  for (const policyOverrides of [
    {
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        failureSentinel: "another-unmatched-label",
      },
    },
    {
      approvedHostedRunnerLabels: ["windows-2025"],
      fallbackLabelAllowlist: ["windows-2025", FLEET_LABEL],
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        default: "windows-2025",
      },
    },
  ]) {
    const root = await repository({
      policyOverrides,
      workflows: { "ci.yml": HOSTED_WORKFLOW },
    });
    await assert.rejects(
      () => audit(root),
      /failureSentinel must be an approved hosted runner label|governedReusableRunnerInput\.failureSentinel/,
    );
  }
});

test("failureSentinelMarker cannot enter any hosted or managed runner label set", async () => {
  for (const policyOverrides of [
    {
      approvedHostedRunnerLabels: [
        ...BASE_POLICY.approvedHostedRunnerLabels,
        BASE_POLICY.governedReusableRunnerInput.failureSentinelMarker,
      ],
    },
    {
      forbiddenHostedRunnerLabels: [
        ...BASE_POLICY.forbiddenHostedRunnerLabels,
        BASE_POLICY.governedReusableRunnerInput.failureSentinelMarker,
      ],
    },
    {
      managedLabelPatterns: [...BASE_POLICY.managedLabelPatterns, "^ci-runner-selection-failed$"],
    },
  ]) {
    const root = await repository({
      policyOverrides,
      workflows: { "ci.yml": HOSTED_WORKFLOW },
    });
    await assert.rejects(() => audit(root), /failureSentinelMarker must remain outside/);
  }
});

test("fallback label allowlist policy remains required", async () => {
  const root = await repository({
    policyOverrides: { fallbackLabelAllowlist: undefined },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message === "policy must have required property 'fallbackLabelAllowlist'",
  );
});

test("governed fallback default must be listed in the fallback label allowlist", async () => {
  const root = await repository({
    policyOverrides: {
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        default: "windows-2025",
      },
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message ===
        "policy.governedReusableRunnerInput.default must be in policy.fallbackLabelAllowlist",
  );
});

test("a hosted label removed from the approved set can no longer be the fallback default", async () => {
  const root = await repository({
    policyOverrides: {
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        default: "ubuntu-slim",
      },
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message ===
        "policy.governedReusableRunnerInput.default must be an approved hosted runner label",
  );
});

test("an allowlist entry that is neither hosted-approved nor managed fails configuration", async () => {
  const root = await repository({
    policyOverrides: {
      fallbackLabelAllowlist: [...BASE_POLICY.fallbackLabelAllowlist, "self-hosted"],
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message ===
        'policy.fallbackLabelAllowlist entry "self-hosted" must be an approved hosted runner label or match a managed label pattern',
  );
});

test("the shipped fallback default satisfies the fallback label allowlist", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("the fallback label allowlist can be extended to admit another approved default", async () => {
  const root = await repository({
    policyOverrides: {
      fallbackLabelAllowlist: [...BASE_POLICY.fallbackLabelAllowlist, "windows-2025"],
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        default: "windows-2025",
      },
    },
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("sentinel marker is not a general local reusable runner value", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  build:
    uses: ./.github/workflows/build.yml
    with:
      runner: ${BASE_POLICY.governedReusableRunnerInput.failureSentinelMarker}
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        required: true
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.ok((await audit(root)).length > 0);
});

test("repository-local hosted structural and privileged jobs are inspected at their definitions", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/hosted.yml#service": {
        reason: "service-container",
        justification: "The service-container job remains on the hosted backend.",
      },
      ".github/workflows/hosted.yml#publish": {
        reason: "privileged-control-plane",
        justification: "The write-scoped control-plane job remains hosted.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  hosted:
    uses: ./.github/workflows/hosted.yml
`,
      "hosted.yml": `on:
  workflow_call:
jobs:
  service:
    runs-on: ubuntu-24.04
    services:
      postgres:
        image: postgres:18
    steps: []
  publish:
    permissions:
      contents: write
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("local reusable calls may pass write permission only when every local job narrows it", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/mixed.yml#windows": {
        reason: "privileged-control-plane",
        justification: "The fixed Windows job inherits the caller's write-capable token.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  shell:
    permissions:
      pull-requests: write
    uses: ./.github/workflows/mixed.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "mixed.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  linux:
    permissions:
      contents: read
    runs-on: \${{ inputs.runner }}
    steps: []
  windows:
    runs-on: windows-2025
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("local reusable workflow permissions can explicitly narrow a caller write grant", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  build:
    permissions:
      pull-requests: write
    uses: ./.github/workflows/build.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
permissions: read-all
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("local reusable dynamic jobs reject inherited write when they omit a read-only override", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:
  build:
    permissions:
      pull-requests: write
    uses: ./.github/workflows/build.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  const findings = await audit(root);
  assert.ok(findings.some(({ rule }) => rule === "local-reusable-permissions"));
  assert.ok(findings.some(({ file, job }) => file.endsWith("build.yml") && job === "test"));
});

test("local reusable fixed-hosted jobs inheriting write require the privileged category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/mixed.yml#windows": {
        reason: "windows",
        justification: "This deliberately exercises inherited-permission category enforcement.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  call:
    permissions:
      pull-requests: write
    uses: ./.github/workflows/mixed.yml
`,
      "mixed.yml": `on:
  workflow_call:
jobs:
  windows:
    runs-on: windows-2025
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
});

test("local reusable permission narrowing is preserved through nested calls", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:
  call:
    permissions:
      pull-requests: write
    uses: ./.github/workflows/middle.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "middle.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  call:
    uses: ./.github/workflows/leaf.yml
    with:
      runner: \${{ inputs.runner }}
`,
      "leaf.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  test:
    permissions:
      contents: read
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("repository-local reusable path traversal and unknown files fail closed", async () => {
  for (const reference of [
    "./.github/workflows/../outside.yml",
    "./.github/workflows/missing.yml",
  ]) {
    const root = await repository({
      workflows: {
        "ci.yml": `jobs:
  call:
    uses: ${reference}
`,
      },
    });
    const findings = await audit(root);
    assert.ok(findings.some(({ rule }) => rule === "runner-target-contract"));
    assert.ok(findings.some(({ message }) => /traversal|does not exist/.test(message)));
  }
});

test("repository-local reusable calls reject extra inputs and secrets", async () => {
  for (const extra of ["with:\n      unexpected: value", "secrets:\n      unexpected: value"]) {
    const root = await repository({
      workflows: {
        "ci.yml": `jobs:
  call:
    uses: ./.github/workflows/called.yml
    ${extra}
`,
        "called.yml": `on:
  workflow_call:
jobs:
  test:
    runs-on: ubuntu-24.04
    steps: []
`,
      },
      exceptions: {
        ".github/workflows/called.yml#test": {
          reason: "docker-socket",
          justification: "The fixture's called workload remains hosted.",
        },
      },
    });
    const findings = await audit(root);
    assert.ok(findings.some(({ rule }) => rule === "runner-target-contract"));
    assert.ok(findings.some(({ message }) => /undeclared (?:inputs|secrets)/.test(message)));
  }
});

test("repository-local reusable recursion is rejected", async () => {
  const root = await repository({
    workflows: {
      "a.yml": `on:
  workflow_call:
jobs:
  call-b:
    uses: ./.github/workflows/b.yml
`,
      "b.yml": `on:
  workflow_call:
jobs:
  call-a:
    uses: ./.github/workflows/a.yml
`,
    },
  });
  const findings = await audit(root);
  assert.ok(findings.filter(({ message }) => /recursion cycle/.test(message)).length >= 2);
});

test("repository-local reusable workflow symlinks are rejected", async (context) => {
  const root = await repository({
    exceptions: {
      ".github/workflows/real.yml#test": {
        reason: "docker-socket",
        justification: "The real fixture workflow remains hosted.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  call:
    uses: ./.github/workflows/link.yml
`,
      "real.yml": `on:
  workflow_call:
jobs:
  test:
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  try {
    await symlink("real.yml", path.join(root, ".github", "workflows", "link.yml"), "file");
  } catch (error) {
    if (new Set(["EPERM", "EACCES", "ENOTSUP"]).has(error.code)) {
      context.skip(`symlink creation unavailable: ${error.code}`);
      return;
    }
    throw error;
  }
  const findings = await audit(root);
  assert.ok(findings.some(({ message }) => /symlink|regular workflow file/.test(message)));
});

test("hosted-only reusable contract rejects an alternate secret expression", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  review:
    uses: ${SECRET_REUSABLE_REFERENCE}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.UNRELATED }}
`,
    },
  });
  await writeFile(
    path.join(root, "runner-policy-policy.json"),
    `${JSON.stringify(HOSTED_ONLY_POLICY, null, 2)}\n`,
  );
  const findings = await audit(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "runner-target-contract");
  assert.match(findings[0].message, /must be exactly/);
});

const macosJob = (label) => ({
  "ci.yml": `jobs:\n  macos:\n    runs-on: ${label}\n    steps: []\n`,
});

test("public jobs may pin the approved macOS image but not a billed larger macOS runner", async () => {
  const repo = (label) =>
    repository({ visibility: "public", selfHostedCi: false, workflows: macosJob(label) });
  assert.deepEqual(await audit(await repo("macos-26")), []);
  assert.deepEqual(
    (await audit(await repo("macos-26-xlarge"))).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("a private hosted-only repository cannot run a macOS job", async () => {
  const root = await repository({ selfHostedCi: false, workflows: macosJob("macos-26") });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["private-macos-runner"],
  );
});

test("no exception reason admits a macOS job on an enrolled private repository", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#macos": {
        reason: "windows",
        justification: "Misdeclared to reach a billed macOS runner.",
      },
    },
    workflows: macosJob("macos-26"),
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["private-macos-runner"],
  );
});

test("a private macOS matrix entry is refused too", async () => {
  const root = await repository({
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04, macos-26]
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.ok((await audit(root)).some(({ rule }) => rule === "private-macos-runner"));
});

test("a macOS label inside a JSON array, a list or quotes is refused on a private repository", async () => {
  for (const value of [`'["macos-26"]'`, `"macos-26, ubuntu-24.04"`, `"'macos-latest'"`]) {
    const root = await repository({
      selfHostedCi: false,
      workflows: {
        "ci.yml": `permissions:
  contents: read
jobs:
  build:
    uses: ./.github/workflows/build.yml
    with:
      runs-on: ${value}
`,
        "build.yml": `on:
  workflow_call:
    inputs:
      runs-on:
        type: string
permissions:
  contents: read
jobs:
  build:
    runs-on: \${{ fromJSON(inputs.runs-on) }}
    steps: []
`,
      },
    });
    assert.ok(
      (await audit(root)).some(({ rule }) => rule === "private-macos-runner"),
      `${value} is not refused`,
    );
  }
});

test("a private job whose matrix or with: value only mentions macos is not a macOS runner", async () => {
  const root = await repository({
    selfHostedCi: false,
    workflows: {
      "ci.yml": `permissions:
  contents: read
jobs:
  test:
    strategy:
      matrix:
        name: [skip-macos-legs]
    runs-on: ubuntu-24.04
    steps: []
  build:
    uses: ./.github/workflows/build.yml
    with:
      path: tools/macos/setup.sh
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      path:
        type: string
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "private-macos-runner"),
    [],
  );
});

test("eligible private hosted job requires a machine-readable exception", async () => {
  const root = await repository({
    workflows: { "ci.yml": "jobs:\n  windows:\n    runs-on: windows-2025\n    steps: []\n" },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required"],
  );
});

test("allowlisted hosted exception is consumed", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#windows": {
        reason: "windows",
        justification: "The local fleet has no Windows worker backend.",
      },
    },
    workflows: { "ci.yml": "jobs:\n  windows:\n    runs-on: windows-2025\n    steps: []\n" },
  });
  assert.deepEqual(await audit(root), []);
});

test("public jobs reject dynamic runner indirection", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: \${{ vars.ARBITRARY_RUNNER }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("hosted exception cannot authorize runner indirection", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "docker-socket",
        justification: "This job intentionally remains on a GitHub-hosted runner.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: \${{ vars.ARBITRARY_RUNNER }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("static allowlisted hosted matrix is supported", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04, windows-2025]
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("empty hosted matrix expression policy permits approved literals", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides: { hostedMatrixExpressions: [] },
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("empty hosted matrix expression policy disables matrix routing fail closed", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides: { hostedMatrixExpressions: [] },
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04]
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("hosted matrix include cannot override the proven runner axis", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04]
        include:
          - os: ubuntu-24.04
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("hosted matrix exclude cannot alter the proven runner axis", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04, windows-2025]
        exclude:
          - os: windows-2025
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("governed reusable workflow runner input is supported", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "reusable.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("governed reusable runner input rejects workflow_dispatch co-trigger", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "reusable.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
  workflow_dispatch:
    inputs:
      runner:
        type: choice
        default: ${FLEET_LABEL}
        options: [${FLEET_LABEL}]
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("a fleet-routed job container is rejected and requires matching hosted exception", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    container: node:24
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "structural-hosted-only"],
  );
});

test("fleet-routed services are rejected even with matching hosted exception", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "service-container",
        justification: "Service containers require the GitHub-hosted backend.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    services:
      postgres:
        image: postgres:18
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["structural-hosted-only"],
  );
});

test("reusable runner input cannot route a job container locally", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/reusable.yml#test": {
        reason: "job-container",
        justification: "Job containers require the GitHub-hosted backend.",
      },
    },
    workflows: {
      "reusable.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    container: node:24
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["structural-hosted-only"],
  );
});

test("hosted job container passes with matching machine-readable exception", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "job-container",
        justification: "Job containers require the GitHub-hosted backend.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: ubuntu-24.04
    container: node:24
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("hosted services pass with matching machine-readable exception", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "service-container",
        justification: "Service containers require the GitHub-hosted backend.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: ubuntu-24.04
    services:
      postgres:
        image: postgres:18
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("structural hosted exception reason must match the job shape", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "service-container",
        justification: "This intentionally exercises category validation.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: ubuntu-24.04
    container: node:24
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
});

test("exception inventory drift fails", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#renamed": {
        reason: "service-container",
        justification: "The local fleet excludes service-container workloads.",
      },
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["exception-inventory-drift", "hosted-exception-required"],
  );
});

test("hosted-only repository rejects exception inventory", async () => {
  const root = await repository({
    visibility: "private",
    selfHostedCi: false,
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "docker-socket",
        justification: "This fixed hosted job does not route to the local fleet.",
      },
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["exception-inventory-drift"],
  );
});

test("managed label is forbidden even when listed in a matrix", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:\n  test:\n    strategy:\n      matrix:\n        runner: [ubuntu-24.04, ${FLEET_LABEL}]\n    runs-on: \${{ matrix.runner }}\n    steps: []\n`,
    },
  });
  const rules = (await audit(root)).map(({ rule }) => rule);
  assert.deepEqual(rules, ["hosted-exception-required", "raw-self-hosted-label"]);
});

test("unrecognized hosted reason is a configuration error", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": { reason: "because", justification: "No." },
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(() => audit(root), ConfigurationError);
});

test("duplicate YAML keys fail closed", async () => {
  const root = await repository({
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    runs-on: windows-2025\n    steps: []\n",
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["workflow-parse"],
  );
});

const pinnedStepWorkflow = (comment) =>
  "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
  "      - uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
  ` # ${comment}\n`;

test("a pin comment claiming a different commit fails as provenance drift", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": pinnedStepWorkflow("99ac2f8 2026-07-11") },
  });
  const findings = (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift");
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /claims commit 99ac2f8/u);
});

test("a pin comment matching the pinned commit prefix passes", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": pinnedStepWorkflow("9c091bb 2026-07-11") },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("version, prose, hex-word, and date comments are not SHA claims", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "a.yml": pinnedStepWorkflow("v7.0.0"),
      "b.yml": pinnedStepWorkflow("reviewed canary contract"),
      "c.yml": pinnedStepWorkflow("acceded to on 2026-07-11"),
      "d.yml": pinnedStepWorkflow("20260711"),
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("a full-length mismatched SHA in the comment fails as provenance drift", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": pinnedStepWorkflow("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    },
  });
  assert.equal((await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift").length, 1);
});

test("a drifted quoted pin is still audited", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
        "      - uses: 'actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0'" +
        " # 99ac2f8 2026-07-11\n",
    },
  });
  assert.equal((await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift").length, 1);
});

test("an example uses line inside a run block scalar is not audited", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
        "      - run: |\n" +
        "          cat <<'DOC'\n" +
        "          uses: actions/checkout@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb # 99ac2f8 2026-07-11\n" +
        "          DOC\n",
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("a block-scalar example cannot borrow the SHA of a real parsed pin", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
        "      - uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
        " # 9c091bb 2026-07-11\n" +
        "      - run: |\n" +
        "          uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
        " # 99ac2f8 2026-07-11\n",
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("uppercase pins and provenance claims are audited case-insensitively", async () => {
  const matching = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": pinnedStepWorkflow("9C091BB 2026-07-11").replace(
        "9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0",
        "9C091BB21B7C1C1D1991BB908D89E4E9DDDFE3E0",
      ),
    },
  });
  assert.deepEqual(
    (await audit(matching)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );

  const mismatched = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": pinnedStepWorkflow("99AC2F8 2026-07-11").replace(
        "9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0",
        "9C091BB21B7C1C1D1991BB908D89E4E9DDDFE3E0",
      ),
    },
  });
  assert.equal(
    (await audit(mismatched)).filter(({ rule }) => rule === "pin-provenance-drift").length,
    1,
  );
});

test("anchored uses scalars retain provenance enforcement", async () => {
  const workflow = (comment) =>
    "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
    "      - uses: &checkout actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
    ` # ${comment}\n`;

  const matching = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": workflow("9c091bb 2026-07-11") },
  });
  assert.deepEqual(
    (await audit(matching)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );

  const mismatched = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": workflow("99ac2f8 2026-07-11") },
  });
  assert.equal(
    (await audit(mismatched)).filter(({ rule }) => rule === "pin-provenance-drift").length,
    1,
  );
});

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

const TARGET_VISIBILITY = new Map([
  ["melodic-software/.github", "public"],
  ["melodic-software/ci-runner", "public"],
  ["melodic-software/ci-workflows", "public"],
  ["melodic-software/claude-code-account-rotation", "public"],
  ["melodic-software/claude-code-plugins", "public"],
  ["melodic-software/pr-pipeline-sandbox", "public"],
  ["melodic-software/standards", "public"],
  ["melodic-software/azure-iac", "private"],
  ["melodic-software/knowledge-corpus", "private"],
  ["melodic-software/songwriting", "private"],
  ["melodic-software/claude-code-proxy", "private"],
  ["melodic-software/dotfiles", "private"],
  ["melodic-software/github-iac", "private"],
  ["melodic-software/medley", "private"],
  ["melodic-software/provisioning", "private"],
]);

function isPublicTarget(target) {
  const visibility = TARGET_VISIBILITY.get(target);
  assert.ok(
    visibility,
    `${target} is a sync target with no recorded visibility; add it to TARGET_VISIBILITY (public until proven private)`,
  );
  return visibility === "public";
}

async function claudeLaneCallerComponents(directory = "components/claude-lanes/") {
  const manifest = parse(
    await readFile(new URL("../../distribution/sync-manifest.yml", import.meta.url), "utf8"),
  );
  const components = [];
  for (const [component, definition] of Object.entries(manifest.components)) {
    for (const source of Object.keys(definition.files ?? {})) {
      if (!source.startsWith(directory)) continue;
      const body = await readFile(new URL(`../../${source}`, import.meta.url), "utf8");
      components.push({ component, source, body, manifest });
    }
  }
  assert.ok(components.length > 0, "expected the manifest to carry claude lane caller components");
  return components;
}

async function consumerCarrying({ body, visibility, selfHostedCi }) {
  const root = await mkdtemp(path.join(tmpdir(), "claude-lane-caller-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github", "runner-policy.json"),
    `${JSON.stringify({ schemaVersion: 1, repositoryOwner: "melodic-software", visibility, selfHostedCi, exceptions: {} }, null, 2)}\n`,
  );
  await writeFile(path.join(root, ".github", "workflows", "caller.yml"), body);
  return root;
}

test("every managed target of a claude lane caller admits that caller", async () => {
  for (const { component, source, body, manifest } of await claudeLaneCallerComponents()) {
    for (const [target, definition] of Object.entries(manifest.targets)) {
      if (!(definition.managed ?? []).includes(component)) continue;
      assert.ok(
        !isPublicTarget(target),
        `${source} is managed for ${target}, which is public, and runner-policy rejects a fleet-routed caller there`,
      );
      const root = await consumerCarrying({ body, visibility: "private", selfHostedCi: true });
      assert.deepEqual(
        await auditRepository({ root, githubRepository: target }),
        [],
        `${source} is managed for ${target} but does not audit clean there`,
      );
    }
  }
});

const MANAGED_LABEL_REGEXES = BASE_POLICY.managedLabelPatterns.map(
  (pattern) => new RegExp(pattern, "u"),
);

function routesToTheManagedFleet(body) {
  return MANAGED_LABEL_REGEXES.some((pattern) => pattern.test(body));
}

test("fleet-routed claude lane callers are not managed for a public sync target", async () => {
  let asserted = 0;
  for (const { component, source, body, manifest } of await claudeLaneCallerComponents()) {
    if (!routesToTheManagedFleet(body)) continue;
    for (const target of Object.keys(manifest.targets)) {
      if (!isPublicTarget(target)) continue;
      asserted += 1;
      assert.ok(
        !(manifest.targets[target]?.managed ?? []).includes(component),
        `${source} routes work to the managed fleet, which a public repository may not do; ` +
          `component '${component}' must not be managed for ${target}`,
      );
    }
  }
  assert.ok(
    asserted > 0,
    "expected at least one fleet-routed caller checked against a public target",
  );
});

test("claude lane caller components pass runner policy for a private self-hosted consumer", async () => {
  for (const { source, body } of await claudeLaneCallerComponents()) {
    const root = await consumerCarrying({ body, visibility: "private", selfHostedCi: true });
    assert.deepEqual(
      await auditRepository({
        root,
        githubRepository: "melodic-software/medley",
      }),
      [],
      `${source} must audit clean for the private self-hosted consumers it is managed for`,
    );
  }
});

test("a fleet-routed claude lane caller is rejected outright on a public consumer", async () => {
  let asserted = 0;
  for (const { source, body } of await claudeLaneCallerComponents()) {
    if (!routesToTheManagedFleet(body)) continue;
    asserted += 1;
    const root = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
    const rules = new Set(
      (
        await auditRepository({
          root,
          githubRepository: "melodic-software/claude-code-plugins",
        })
      ).map(({ rule }) => rule),
    );
    assert.ok(
      rules.has("public-self-hosted-routing"),
      `${source} is expected to be private-only; if it became public-safe, revisit TARGET_VISIBILITY handling deliberately`,
    );
  }
  assert.ok(asserted > 0, "expected at least one fleet-routed caller audited on a public consumer");
});

test("a governed caller of issue-triage-label at the wave tag is admitted", async () => {
  const reference = `melodic-software/ci-workflows/.github/workflows/issue-triage-label.yml@${REPINE_LANE_SHA_V0_22_0}`;
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(reference)]: HISTORICAL_CONTRACTS[reference],
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  triage:
    permissions:
      issues: write
    uses: ${reference}
    with:
      runner: ${FLEET_LABEL}
      label: needs-triage
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a governed caller of osv-scanner at the wave tag is admitted only when it clears the contents floor", async () => {
  const reference = `melodic-software/ci-workflows/.github/workflows/osv-scanner.yml@${REPINE_LANE_SHA_V0_22_0}`;
  const workflow = (permissions) => `permissions: read-all
jobs:
  osv-scanner:
    permissions:
${permissions}
    uses: ${reference}
    with:
      runner: ${FLEET_LABEL}
`;
  const policyOverrides = {
    approvedReusableWorkflowContracts: {
      [pathOf(reference)]: HISTORICAL_CONTRACTS[reference],
    },
  };
  const granted = await repository({
    policyOverrides,
    workflows: { "ci.yml": workflow("      contents: read") },
  });
  assert.deepEqual(await audit(granted), []);
  const ungranted = await repository({
    policyOverrides,
    workflows: { "ci.yml": workflow("      pull-requests: read") },
  });
  const findings = await audit(ungranted);
  assert.ok(
    findings.some(
      (finding) =>
        finding.rule === "runner-target-contract" &&
        /reusable workflow caller permissions.*contents/u.test(finding.message),
    ),
    `expected a contents floor finding, got ${JSON.stringify(findings)}`,
  );
});

test("a governed caller of zizmor at the wave tag is admitted only with the security-events grant", async () => {
  const reference = `melodic-software/ci-workflows/.github/workflows/zizmor.yml@${REPINE_LANE_SHA_V0_22_0}`;
  const workflow = (permissions) => `permissions: read-all
jobs:
  zizmor:
    permissions:
${permissions}
    uses: ${reference}
    with:
      runner: ${FLEET_LABEL}
      paths: .
      fail-on-severity: high
`;
  const policyOverrides = {
    approvedReusableWorkflowContracts: {
      [pathOf(reference)]: HISTORICAL_CONTRACTS[reference],
    },
  };
  const granted = await repository({
    policyOverrides,
    workflows: { "ci.yml": workflow("      contents: read\n      security-events: write") },
  });
  assert.deepEqual(await audit(granted), []);
  const ungranted = await repository({
    policyOverrides,
    workflows: { "ci.yml": workflow("      contents: read") },
  });
  const findings = await audit(ungranted);
  assert.deepEqual(findings.map((finding) => finding.rule).sort(), [
    "hosted-exception-required",
    "raw-self-hosted-label",
    "runner-target-contract",
  ]);
  assert.ok(
    findings.some(
      (finding) =>
        finding.message ===
        'reusable workflow caller permissions.security-events must be exactly "write"',
    ),
  );
});

const OAUTH_SECRET_MAPPING = `CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`;
const WAVE_PATCH_TAG_CALLERS = [
  {
    reusable: "claude-review",
    job: "review",
    permissions: ["contents: read", "pull-requests: write", "id-token: write"],
    secrets: [OAUTH_SECRET_MAPPING],
  },
  {
    reusable: "claude-security-review",
    job: "security-review",
    permissions: ["contents: read", "pull-requests: write", "id-token: write"],
    secrets: [OAUTH_SECRET_MAPPING],
  },
  {
    reusable: "checks",
    job: "checks",
    permissions: ["contents: read", "pull-requests: read"],
  },
  {
    reusable: "issue-triage-label",
    job: "triage",
    permissions: ["issues: write"],
  },
  {
    reusable: "osv-scanner",
    job: "scan",
    permissions: ["contents: read"],
  },
  {
    reusable: "zizmor",
    job: "zizmor",
    permissions: ["contents: read", "security-events: write"],
  },
];

test("a governed caller of each reusable at the wave patch tag is admitted", async () => {
  let asserted = 0;
  for (const { reusable, job, permissions, secrets = [] } of WAVE_PATCH_TAG_CALLERS) {
    const reference = `melodic-software/ci-workflows/.github/workflows/${reusable}.yml@${REPINE_LANE_SHA_V0_22_1}`;
    const block = (keys, indent) => keys.map((key) => `${indent}${key}`).join("\n");
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(reference)]: HISTORICAL_CONTRACTS[reference],
        },
      },
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  ${job}:
    permissions:
${block(permissions, "      ")}
    uses: ${reference}
    with:
      runner: ${FLEET_LABEL}
${secrets.length > 0 ? `    secrets:\n${block(secrets, "      ")}\n` : ""}`,
      },
    });
    assert.deepEqual(await audit(root), [], `a governed caller of ${reusable} was not admitted`);
    asserted += 1;
  }
  assert.equal(asserted, 6);
});

test("a governed caller of each reusable at the convergence tag is admitted", async () => {
  let asserted = 0;
  for (const { reusable, job, permissions, secrets = [] } of WAVE_PATCH_TAG_CALLERS) {
    const reference = `melodic-software/ci-workflows/.github/workflows/${reusable}.yml@${REPINE_LANE_SHA_V0_22_2}`;
    const block = (keys, indent) => keys.map((key) => `${indent}${key}`).join("\n");
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(reference)]: HISTORICAL_CONTRACTS[reference],
        },
      },
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  ${job}:
    permissions:
${block(permissions, "      ")}
    uses: ${reference}
    with:
      runner: ${FLEET_LABEL}
${secrets.length > 0 ? `    secrets:\n${block(secrets, "      ")}\n` : ""}`,
      },
    });
    assert.deepEqual(await audit(root), [], `a governed caller of ${reusable} was not admitted`);
    asserted += 1;
  }
  assert.equal(asserted, 6);
});

const HOSTED_LANE_DIR = "components/claude-lanes-hosted/";

test("each hosted claude lane caller calls pr-review-cli with the expected lane, secrets and Hosted name", async () => {
  const hosted = await claudeLaneCallerComponents(HOSTED_LANE_DIR);
  assert.equal(hosted.length, 2, "expected a hosted code-review and security-review caller");
  for (const { source, body } of hosted) {
    const fleetSource = source.replace(HOSTED_LANE_DIR, "components/claude-lanes/");
    const fleet = await readFile(new URL(`../../${fleetSource}`, import.meta.url), "utf8");
    const fleetName = fleet.match(/^name: (.+)$/mu)?.[1];
    assert.ok(fleetName, `${fleetSource} has no workflow name`);
    assert.match(body, new RegExp(`^name: ${fleetName} Hosted$`, "mu"), `${source} name`);
    const parsed = parse(body);
    const fleetParsed = parse(fleet);
    assert.deepEqual(
      Object.keys(parsed.jobs),
      Object.keys(fleetParsed.jobs),
      `${source} job ids must match ${fleetSource}`,
    );
    const [jobId] = Object.keys(parsed.jobs);
    const job = parsed.jobs[jobId];
    const fleetJob = fleetParsed.jobs[jobId];
    assert.deepEqual(parsed.on, fleetParsed.on, `${source} triggers must match ${fleetSource}`);
    assert.deepEqual(
      parsed.permissions,
      fleetParsed.permissions,
      `${source} top-level permissions must match ${fleetSource}`,
    );
    assert.deepEqual(
      parsed.concurrency,
      fleetParsed.concurrency,
      `${source} concurrency must match ${fleetSource}`,
    );
    assert.equal(job.name, fleetJob.name, `${source} job name must match ${fleetSource}`);
    assert.equal(job.if, fleetJob.if, `${source} job condition must match ${fleetSource}`);
    assert.equal(
      job.with?.["allowed-bot-sender-ids"],
      fleetJob.with?.["allowed-bot-sender-ids"],
      `${source} allowed-bot-sender-ids must match ${fleetSource}`,
    );
    assert.equal(
      job.with?.["allowed-author-ids"],
      fleetJob.with?.["allowed-author-ids"],
      `${source} allowed-author-ids must match ${fleetSource}`,
    );
    const expectedLane = source.endsWith("claude-security-review.yml") ? "security" : "code";
    assert.equal(
      job.uses,
      "melodic-software/ci-workflows/.github/workflows/pr-review-cli.yml@main",
      `${source} must call pr-review-cli.yml@main`,
    );
    assert.equal(job.with?.lane, expectedLane, `${source} lane input`);
    assert.equal(job.with?.publish, "comments", `${source} publish input`);
    if (expectedLane === "security") {
      assert.equal(
        job.with?.["docs-only-paths"],
        undefined,
        `${source} must not skip docs-only pull requests`,
      );
      assert.equal(
        fleetJob.with?.["docs-only-paths"],
        undefined,
        `${fleetSource} must not skip docs-only pull requests`,
      );
    }
    assert.equal(
      job.with?.runner,
      undefined,
      `${source} must not pass runner to pr-review-cli.yml`,
    );
    assert.deepEqual(
      job.permissions,
      {
        actions: "read",
        checks: "read",
        contents: "read",
        issues: "read",
        "pull-requests": "write",
      },
      `${source} caller permissions`,
    );
    assert.deepEqual(
      job.secrets,
      {
        CLAUDE_API_KEY: `\${{ secrets.REVIEWS_CLAUDE_API_KEY }}`,
        CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}`,
        FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
      },
      `${source} review secrets`,
    );
  }
});
test("every managed target of a hosted claude lane caller is public and audits clean", async () => {
  for (const { component, source, body, manifest } of await claudeLaneCallerComponents(
    HOSTED_LANE_DIR,
  )) {
    const publicRoot = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
    assert.deepEqual(
      await auditRepository({ root: publicRoot, githubRepository: "melodic-software/ci-runner" }),
      [],
      `${source} does not audit clean for a public hosted-only target`,
    );
    for (const [target, definition] of Object.entries(manifest.targets)) {
      if (!(definition.managed ?? []).includes(component)) continue;
      assert.ok(isPublicTarget(target), `${source} is managed for ${target}, which is private`);
      const root = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
      assert.deepEqual(
        await auditRepository({ root, githubRepository: target }),
        [],
        `${source} is managed for ${target} (public, hosted-only) but does not audit clean there`,
      );
    }
  }
});

test("no target manages both the fleet and the hosted caller of one lane", async () => {
  const fleet = await claudeLaneCallerComponents();
  const hosted = await claudeLaneCallerComponents(HOSTED_LANE_DIR);
  const { manifest } = hosted[0];
  for (const { component: hostedComponent, source } of hosted) {
    const fleetSource = source.replace(HOSTED_LANE_DIR, "components/claude-lanes/");
    const sibling = fleet.find((entry) => entry.source === fleetSource);
    assert.ok(sibling, `${source} has no fleet sibling at ${fleetSource}`);
    for (const [target, definition] of Object.entries(manifest.targets)) {
      const managed = definition.managed ?? [];
      assert.ok(
        !(managed.includes(hostedComponent) && managed.includes(sibling.component)),
        `${target} manages both ${sibling.component} and ${hostedComponent}; each lane would run twice`,
      );
    }
  }
});

test("the claude lane caller components call ci-workflows reusables at @main and actions at a SHA", async () => {
  for (const { source, body } of [
    ...(await claudeLaneCallerComponents()),
    ...(await claudeLaneCallerComponents(HOSTED_LANE_DIR)),
  ]) {
    const found = [...body.matchAll(/melodic-software\/ci-workflows\/([^@\s]+)@(\S+)/gu)];
    assert.ok(found.length > 0, `${source} calls no ci-workflows path`);
    for (const [, path, ref] of found) {
      if (path.startsWith(".github/workflows/")) {
        assert.equal(ref, "main", `${source} calls ${path} at @${ref}, not @main`);
      } else {
        assert.match(ref, /^[0-9a-f]{40}$/u, `${source} calls ${path} at @${ref}, not a full SHA`);
      }
    }
  }
});

async function managedFilesGuardCaller(component = "managed-files-guard-caller") {
  const manifest = parse(
    await readFile(new URL("../../distribution/sync-manifest.yml", import.meta.url), "utf8"),
  );
  const sources = Object.keys(manifest.components[component]?.files ?? {});
  assert.equal(sources.length, 1, `expected ${component} to ship exactly one file`);
  const body = await readFile(new URL(`../../${sources[0]}`, import.meta.url), "utf8");
  return { component, source: sources[0], body, manifest };
}

test("the managed-files-guard caller audits clean on every target that manages it", async () => {
  const { component, source, body, manifest } = await managedFilesGuardCaller();
  const managedTargets = Object.entries(manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(component))
    .map(([target]) => target);
  assert.ok(managedTargets.length > 0, `expected at least one target to manage ${component}`);
  for (const target of managedTargets) {
    const visibility = isPublicTarget(target) ? "public" : "private";
    const root = await consumerCarrying({ body, visibility, selfHostedCi: false });
    assert.deepEqual(
      await auditRepository({ root, githubRepository: target }),
      [],
      `${source} is managed for ${target} (${visibility}, hosted-only) but does not audit clean there`,
    );
  }
});

test("the managed-files-guard caller is not admitted to a routing-enrolled private consumer", async () => {
  const { body, source } = await managedFilesGuardCaller();
  const root = await consumerCarrying({ body, visibility: "private", selfHostedCi: true });
  const findings = await auditRepository({
    root,
    githubRepository: "melodic-software/medley",
  });
  assert.ok(
    findings.length > 0,
    `${source} audits clean for an enrolled private consumer; the fleet-routed sibling may be unnecessary, so revisit the hosted-only exclusion deliberately`,
  );
});

test("the fleet-routed managed-files-guard caller audits clean on every target that manages it", async () => {
  const { component, source, body, manifest } = await managedFilesGuardCaller(
    "managed-files-guard-fleet-caller",
  );
  const managedTargets = Object.entries(manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(component))
    .map(([target]) => target);
  assert.ok(managedTargets.length > 0, `expected at least one target to manage ${component}`);
  for (const target of managedTargets) {
    assert.ok(!isPublicTarget(target), `${source} is managed for ${target}, which is public`);
    const root = await consumerCarrying({ body, visibility: "private", selfHostedCi: true });
    assert.deepEqual(
      await auditRepository({ root, githubRepository: target }),
      [],
      `${source} is managed for ${target} (private, enrolled) but does not audit clean there`,
    );
  }
});

test("the fleet-routed managed-files-guard caller is rejected outright on a public consumer", async () => {
  const { body, source } = await managedFilesGuardCaller("managed-files-guard-fleet-caller");
  const root = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
  const rules = new Set(
    (
      await auditRepository({
        root,
        githubRepository: "melodic-software/claude-code-plugins",
      })
    ).map(({ rule }) => rule),
  );
  assert.ok(rules.has("public-self-hosted-routing"), `${source} is expected to be private-only`);
});

test("every online link-check caller audits clean on every target that manages it", async () => {
  const manifest = parse(
    await readFile(new URL("../../distribution/sync-manifest.yml", import.meta.url), "utf8"),
  );
  const components = Object.keys(manifest.components).filter((name) =>
    name.startsWith("lychee-online-"),
  );
  assert.ok(components.length > 0, "expected at least one lychee-online-<repo> component");
  for (const component of components) {
    const sources = Object.keys(manifest.components[component].files);
    assert.equal(sources.length, 1, `expected ${component} to ship exactly one file`);
    const body = await readFile(new URL(`../../${sources[0]}`, import.meta.url), "utf8");
    const managedTargets = Object.entries(manifest.targets)
      .filter(([, definition]) => (definition.managed ?? []).includes(component))
      .map(([target]) => target);
    assert.deepEqual(
      managedTargets,
      [`melodic-software/${component.slice("lychee-online-".length)}`],
      `${component} must be managed for exactly the repository it names`,
    );
    for (const target of managedTargets) {
      const visibility = isPublicTarget(target) ? "public" : "private";
      const root = await consumerCarrying({ body, visibility, selfHostedCi: false });
      assert.deepEqual(
        await auditRepository({ root, githubRepository: target }),
        [],
        `${sources[0]} is managed for ${target} (${visibility}) but does not audit clean there`,
      );
    }
  }
});

test("the hosted dependabot-automerge caller audits clean on every public target and is rejected on an enrolled private consumer", async () => {
  const { component, source, body, manifest } = await managedFilesGuardCaller(
    "dependabot-automerge-caller",
  );
  const managedTargets = Object.entries(manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(component))
    .map(([target]) => target);
  assert.ok(managedTargets.length > 0, `expected at least one target to manage ${component}`);
  for (const target of managedTargets) {
    assert.ok(isPublicTarget(target), `${source} is managed for ${target}, which is private`);
    const root = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
    assert.deepEqual(
      await auditRepository({ root, githubRepository: target }),
      [],
      `${source} is managed for ${target} (public) but does not audit clean there`,
    );
  }
  const privateRoot = await consumerCarrying({ body, visibility: "private", selfHostedCi: true });
  const findings = await auditRepository({
    root: privateRoot,
    githubRepository: "melodic-software/dotfiles",
  });
  assert.ok(
    findings.length > 0,
    `${source} must not audit clean without an exception on an enrolled private consumer`,
  );
});

test("the fleet-routed dependabot-automerge caller audits clean on every private target and is rejected on a public consumer", async () => {
  const { component, source, body, manifest } = await managedFilesGuardCaller(
    "dependabot-automerge-fleet-caller",
  );
  const managedTargets = Object.entries(manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(component))
    .map(([target]) => target);
  assert.ok(managedTargets.length > 0, `expected at least one target to manage ${component}`);
  for (const target of managedTargets) {
    assert.ok(!isPublicTarget(target), `${source} is managed for ${target}, which is public`);
    const root = await consumerCarrying({ body, visibility: "private", selfHostedCi: true });
    assert.deepEqual(
      await auditRepository({ root, githubRepository: target }),
      [],
      `${source} is managed for ${target} (private, enrolled) but does not audit clean there`,
    );
  }
  const publicRoot = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
  const rules = new Set(
    (
      await auditRepository({
        root: publicRoot,
        githubRepository: "melodic-software/claude-code-account-rotation",
      })
    ).map(({ rule }) => rule),
  );
  assert.ok(rules.has("public-self-hosted-routing"), `${source} is expected to be private-only`);
});

test("missing .github/runner-policy.json defaults to public hosted-only when visibility evidence is public", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "runner-policy-public-default-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(path.join(root, ".github", "workflows", "ci.yml"), HOSTED_WORKFLOW);

  assert.deepEqual(
    await auditRepository({
      root,
      repositoryVisibility: "public",
      githubRepository: "melodic-software/standards",
    }),
    [],
  );

  await writeFile(
    path.join(root, ".github", "workflows", "fleet.yml"),
    `name: Fleet\non: [pull_request]\npermissions: {}\njobs:\n  build:\n    runs-on: melodic-ubuntu-24.04-x64\n    permissions:\n      contents: read\n    steps:\n      - run: echo hi\n`,
  );
  const rules = new Set(
    (
      await auditRepository({
        root,
        repositoryVisibility: "public",
        githubRepository: "melodic-software/standards",
      })
    ).map(({ rule }) => rule),
  );
  assert.ok(rules.has("public-self-hosted-routing"));
  assert.ok(rules.has("raw-self-hosted-label"));
});

test("missing .github/runner-policy.json fails closed without public visibility evidence, on private repos, or on explicit --config", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "runner-policy-missing-fail-closed-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(path.join(root, ".github", "workflows", "ci.yml"), HOSTED_WORKFLOW);

  await assert.rejects(
    () => auditRepository({ root }),
    (error) =>
      error instanceof ConfigurationError &&
      /may be omitted only when CI_REPOSITORY_VISIBILITY or --repository-visibility is "public"/u.test(
        error.message,
      ),
  );
  await assert.rejects(
    () => auditRepository({ root, repositoryVisibility: "private" }),
    (error) =>
      error instanceof ConfigurationError &&
      /private repositories must declare \.github\/runner-policy\.json/u.test(error.message),
  );
  await assert.rejects(
    () => auditRepository({ root, repositoryVisibility: "internal" }),
    (error) =>
      error instanceof ConfigurationError &&
      /repository visibility evidence must be "public" or "private"/u.test(error.message),
  );
  await assert.rejects(
    () =>
      auditRepository({
        root,
        configPath: ".github/custom-runner-policy.json",
        repositoryVisibility: "public",
      }),
    (error) =>
      error instanceof ConfigurationError &&
      /repository runner config could not be read/u.test(error.message),
  );
});

test("dangling .github/runner-policy.json symlink fails closed even with public visibility evidence", async (context) => {
  const root = await mkdtemp(path.join(tmpdir(), "runner-policy-dangling-symlink-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(path.join(root, ".github", "workflows", "ci.yml"), HOSTED_WORKFLOW);

  try {
    await symlink(
      path.join(root, ".github", "does-not-exist.json"),
      path.join(root, ".github", "runner-policy.json"),
      "file",
    );
  } catch (error) {
    if (new Set(["EPERM", "EACCES", "ENOTSUP"]).has(error.code)) {
      context.skip(`symlink creation unavailable: ${error.code}`);
      return;
    }
    throw error;
  }
  await assert.rejects(
    () => auditRepository({ root, repositoryVisibility: "public" }),
    (error) =>
      error instanceof ConfigurationError &&
      /repository runner config could not be read/u.test(error.message),
  );
});

test("pr-review-cli runnerInputDefault admits omitted runner on public repos and fails closed on private fleet repos", async () => {
  const workflowBody = `name: PR Review Hosted
on:
  pull_request:
    types: [opened]
permissions:
  contents: read
jobs:
  pr-review:
    name: PR Review
    permissions:
      actions: read
      checks: read
      contents: read
      issues: read
      pull-requests: write
    uses: melodic-software/ci-workflows/.github/workflows/pr-review-cli.yml@main
    with:
      lane: code
      publish: comments
    secrets:
      CLAUDE_API_KEY: \${{ secrets.REVIEWS_CLAUDE_API_KEY }}
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
  const publicRoot = await consumerCarrying({
    body: workflowBody,
    visibility: "public",
    selfHostedCi: false,
  });
  assert.deepEqual(
    await auditRepository({
      root: publicRoot,
      githubRepository: "melodic-software/claude-code-plugins",
      repositoryVisibility: "public",
    }),
    [],
  );

  const nativeRoot = await consumerCarrying({
    body: workflowBody.replace("lane: code\n", "lane: code\n      engine: native\n"),
    visibility: "public",
    selfHostedCi: false,
  });
  assert.deepEqual(
    await auditRepository({
      root: nativeRoot,
      githubRepository: "melodic-software/claude-code-plugins",
      repositoryVisibility: "public",
    }),
    [],
    "the live pr-review-cli contract admits a caller's engine input",
  );

  const privateRoot = await consumerCarrying({
    body: workflowBody,
    visibility: "private",
    selfHostedCi: true,
  });
  const privateFindings = await auditRepository({
    root: privateRoot,
    githubRepository: "melodic-software/medley",
    repositoryVisibility: "private",
  });
  assert.ok(
    privateFindings.some(({ rule }) => rule === "hosted-exception-required"),
    `expected private fleet caller omitting runner to fail closed, got ${JSON.stringify(privateFindings)}`,
  );

  const wrongRoleRoot = await consumerCarrying({
    body: workflowBody.replace("publish: comments\n", "publish: comments\n      role: intake\n"),
    visibility: "public",
    selfHostedCi: false,
  });
  const wrongRoleFindings = await auditRepository({
    root: wrongRoleRoot,
    githubRepository: "melodic-software/claude-code-plugins",
    repositoryVisibility: "public",
  });
  assert.ok(
    wrongRoleFindings.some(({ message }) => message.includes("must receive role: reviews")),
    `expected non-matching literal role to fail closed, got ${JSON.stringify(wrongRoleFindings)}`,
  );

  const policyWithoutRole = JSON.parse(
    await readFile(new URL("./policy.json", import.meta.url), "utf8"),
  );
  delete policyWithoutRole.approvedReusableWorkflowContracts[
    "melodic-software/ci-workflows/.github/workflows/pr-review-cli.yml"
  ].role;
  assert.throws(
    () => validatePolicy(policyWithoutRole),
    (error) =>
      error instanceof ConfigurationError &&
      /roleDefault requires role to be declared/u.test(error.message),
  );
});

test("each fleet claude lane caller calls pr-review-cli with melodic-review-ubuntu-24.04-x64 and reviews secrets", async () => {
  const fleet = await claudeLaneCallerComponents("components/claude-lanes/");
  assert.equal(fleet.length, 2, "expected a fleet code-review and security-review caller");
  for (const { source, body } of fleet) {
    const parsed = parse(body);
    const [jobId] = Object.keys(parsed.jobs);
    const job = parsed.jobs[jobId];
    const expectedLane = source.endsWith("claude-security-review.yml") ? "security" : "code";
    assert.equal(
      job.uses,
      "melodic-software/ci-workflows/.github/workflows/pr-review-cli.yml@main",
      `${source} must call pr-review-cli.yml@main`,
    );
    assert.equal(job.with?.lane, expectedLane, `${source} lane input`);
    assert.equal(job.with?.publish, "comments", `${source} publish input`);
    assert.equal(
      job.with?.runner,
      "melodic-review-ubuntu-24.04-x64",
      `${source} must pass melodic-review-ubuntu-24.04-x64`,
    );
    assert.deepEqual(
      job.permissions,
      {
        actions: "read",
        checks: "read",
        contents: "read",
        issues: "read",
        "pull-requests": "write",
      },
      `${source} caller permissions`,
    );
    assert.deepEqual(
      job.secrets,
      {
        CLAUDE_API_KEY: `\${{ secrets.REVIEWS_CLAUDE_API_KEY }}`,
        CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}`,
        FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
      },
      `${source} review secrets`,
    );
  }
});

test("parallel step blocks are recursively inspected for credentials, credential actions, and pin provenance", async () => {
  const cleanReadOnly = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  check:
    runs-on: ${FLEET_LABEL}
    steps:
      - parallel:
          - name: Read-only token step
            run: ./check.sh
            env:
              GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          - parallel:
              - name: Nested clean step
                run: ./verify.sh
                env:
                  GH_TOKEN: \${{ github.token }}
`,
    },
  });
  assert.deepEqual(
    await audit(cleanReadOnly),
    [],
    "legitimate read-only GITHUB_TOKEN in nested parallel step env stays admitted",
  );

  for (const scenario of [
    {
      label: "secret in parallel step env",
      steps: `      - parallel:
          - name: Sneaky secret
            run: ./check.sh
            env:
              TOKEN: \${{ secrets.DEPLOY_KEY }}`,
    },
    {
      label: "secret in deeply nested parallel step run",
      steps: `      - parallel:
          - parallel:
              - name: Deep run interpolation
                run: echo \${{ secrets.DEPLOY_KEY }}`,
    },
    {
      label: "secret in nested parallel step condition",
      steps: `      - parallel:
          - name: Secret condition
            if: secrets.DEPLOY_KEY != ''
            run: ./check.sh`,
    },
    {
      label: "secret in parallel wrapper condition",
      steps: `      - if: secrets.DEPLOY_KEY != ''
        parallel:
          - run: ./check.sh`,
    },
    {
      label: "malformed non-array parallel field carrying secret",
      steps: `      - parallel: \${{ secrets.DEPLOY_KEY }}
        run: ./check.sh`,
    },
    {
      label: "malformed non-mapping element inside parallel array carrying secret",
      steps: `      - parallel:
          - \${{ secrets.DEPLOY_KEY }}`,
    },
    {
      label: "credential-minting action hidden inside parallel block",
      steps: `      - parallel:
          - uses: actions/create-github-app-token@${SHA}`,
    },
    {
      label: "credential-minting action hidden inside deeply nested parallel block",
      steps: `      - parallel:
          - parallel:
              - uses: actions/create-github-app-token@${SHA}`,
    },
  ]) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  check:
    runs-on: ${FLEET_LABEL}
    steps:
${scenario.steps}
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
      scenario.label,
    );
  }

  const grantedInsideParallel = await repository({
    localRoutingGrants: {
      ".github/workflows/deploy.yml#apply": {
        permissions: { contents: "read", "id-token": "write" },
        secrets: ["APP_PRIVATE_KEY"],
        credentialActions: [`actions/create-github-app-token@${SHA}`],
        justification: "Verifies grant consumption inside nested parallel steps.",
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
    steps:
      - parallel:
          - id: app-token
            uses: actions/create-github-app-token@${SHA}
            with:
              private-key: \${{ secrets.APP_PRIVATE_KEY }}
          - run: ./other.sh
`,
    },
  });
  assert.deepEqual(
    await audit(grantedInsideParallel),
    [],
    "granted secret and credential action inside parallel block are recognized and consumed",
  );

  const provenanceDrift = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  check:
    runs-on: ubuntu-24.04
    steps:
      - parallel:
          - uses: actions/checkout@${SHA} # deadbeef1234
`,
    },
  });
  assert.deepEqual(
    (await audit(provenanceDrift)).map(({ rule }) => rule),
    ["pin-provenance-drift"],
    "pin-provenance-drift catches mismatched SHA comments inside parallel blocks",
  );
});

test("when .github/workflows/actions.lock is present, non-SHA credentialActions grants require a matching full-SHA lock entry", async () => {
  const workflowSource = `permissions: read-all
jobs:
  apply:
    permissions:
      contents: read
      pull-requests: read
    runs-on: ${FLEET_LABEL}
    steps:
      - id: app-token
        uses: actions/create-github-app-token@v3
        with:
          private-key: \${{ secrets.MELODIC_PRIVATE_KEY }}
`;
  const grant = {
    ".github/workflows/bump.yml#apply": {
      permissions: { contents: "read", "pull-requests": "read" },
      secrets: ["MELODIC_PRIVATE_KEY"],
      credentialActions: ["actions/create-github-app-token@v3"],
      justification: "Verifies actions.lock binding for tag-pinned credential actions.",
    },
  };

  const withoutLock = await repository({
    localRoutingGrants: grant,
    workflows: { "bump.yml": workflowSource },
  });
  assert.deepEqual(
    await audit(withoutLock),
    [],
    "absent actions.lock preserves existing tag-grant behavior before lockfile onboarding",
  );

  const validLock = await repository({
    localRoutingGrants: grant,
    workflows: { "bump.yml": workflowSource },
    actionsLock: `version: 'v0.0.3'
workflows:
  '.github/workflows/bump.yml':
    - 'actions/create-github-app-token@v3'
dependencies:
  'actions/create-github-app-token@v3':
    ref: 'v3'
    commit: 'sha1-${SHA}'
    owner_id: 44036562
    repo_id: 622677611
`,
  });
  assert.deepEqual(
    await audit(validLock),
    [],
    "matching full-SHA actions.lock entry admits tag-pinned credential action",
  );

  for (const scenario of [
    {
      label: "actions.lock omitting the workflow fails closed",
      actionsLock: `version: 'v0.0.3'
workflows:
  '.github/workflows/other.yml':
    - 'actions/create-github-app-token@v3'
dependencies:
  'actions/create-github-app-token@v3':
    ref: 'v3'
    commit: 'sha1-${SHA}'
`,
    },
    {
      label: "actions.lock missing dependencies entry fails closed",
      actionsLock: `version: 'v0.0.3'
workflows:
  '.github/workflows/bump.yml':
    - 'actions/create-github-app-token@v3'
dependencies: {}
`,
    },
    {
      label: "actions.lock with non-SHA commit value fails closed",
      actionsLock: `version: 'v0.0.3'
workflows:
  '.github/workflows/bump.yml':
    - 'actions/create-github-app-token@v3'
dependencies:
  'actions/create-github-app-token@v3':
    ref: 'v3'
    commit: 'v3.4.0'
`,
    },
    {
      label: "actions.lock with mismatched ref fails closed",
      actionsLock: `version: 'v0.0.3'
workflows:
  '.github/workflows/bump.yml':
    - 'actions/create-github-app-token@v3'
dependencies:
  'actions/create-github-app-token@v3':
    ref: 'main'
    commit: 'sha1-${SHA}'
`,
    },
  ]) {
    const root = await repository({
      localRoutingGrants: grant,
      workflows: { "bump.yml": workflowSource },
      actionsLock: scenario.actionsLock,
    });
    const findings = await audit(root);
    assert.deepEqual(
      findings.map(({ rule }) => rule),
      ["hosted-exception-required", "local-routing-grant-drift", "privileged-hosted-only"],
      scenario.label,
    );
    assert.ok(
      findings.some(({ message }) => message.includes(".github/workflows/actions.lock")),
      `${scenario.label}: expected finding to name .github/workflows/actions.lock`,
    );
  }

  const symlinkRoot = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await writeFile(path.join(symlinkRoot, "external.lock"), "version: 'v0.0.3'\n");
  await symlink(
    path.join(symlinkRoot, "external.lock"),
    path.join(symlinkRoot, ".github", "workflows", "actions.lock"),
  );
  assert.deepEqual(
    (await audit(symlinkRoot)).map(({ rule }) => rule),
    ["actions-lock-parse"],
    "symlinked actions.lock fails closed",
  );

  const duplicateKeyRoot = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": HOSTED_WORKFLOW },
    actionsLock: `version: 'v0.0.3'
version: 'v0.0.3'
`,
  });
  assert.deepEqual(
    (await audit(duplicateKeyRoot)).map(({ rule }) => rule),
    ["actions-lock-parse"],
    "duplicate keys in actions.lock fail closed",
  );
});

test("repository-local reusable workflows using $/ syntax are audited identically to ./", async () => {
  const validRoot = await repository({
    workflows: {
      "caller.yml": `permissions: read-all
jobs:
  call:
    uses: $/.github/workflows/helper.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "helper.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        required: true
permissions: read-all
jobs:
  work:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(validRoot), [], "$/ local reusable workflow passes");

  const traversalRoot = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "caller.yml": `permissions: read-all
jobs:
  call:
    uses: $/.github/workflows/../evil.yml
`,
    },
  });
  assert.deepEqual(
    (await audit(traversalRoot)).map(({ rule }) => rule),
    ["runner-target-contract"],
    "$/ traversal fails closed",
  );
});

test("live factory-*.yml contracts admit expected public callers and reject missing runner, extra inputs, wrong secrets, or permission/role drift", async () => {
  const callers = [
    {
      name: "factory-checks.yml",
      permissions: { contents: "read", "pull-requests": "read" },
      with: { runner: "ubuntu-24.04", filters: "docs:\n  - '**/*.md'" },
      secrets: {},
    },
    {
      name: "factory-dossier.yml",
      permissions: { contents: "write", issues: "write" },
      with: {
        runner: "ubuntu-24.04",
        "issue-number": "1",
        "command-label": "needs-exploration",
        "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
      },
      secrets: {
        CLAUDE_API_KEY: `\${{ secrets.AUTOMATIONS_CLAUDE_API_KEY }}`,
        CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
        FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
      },
    },
    {
      name: "factory-intake.yml",
      permissions: { contents: "read", issues: "write" },
      with: {
        runner: "ubuntu-24.04",
        "issue-number": "1",
        role: "issue-lane",
        "allowed-labels": "needs-human",
        "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
      },
      secrets: {
        CLAUDE_API_KEY: `\${{ secrets.ISSUE_LANE_CLAUDE_API_KEY }}`,
        CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.ISSUE_LANE_CLAUDE_CODE_OAUTH_TOKEN }}`,
        FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
      },
    },
    {
      name: "factory-pr-pipeline.yml",
      permissions: { contents: "read", "pull-requests": "write", issues: "write" },
      with: {
        runner: "ubuntu-24.04",
        "pr-number": "1",
        "head-sha": SHA,
        "base-ref": "main",
        "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
      },
      secrets: {
        CLAUDE_API_KEY: `\${{ secrets.REVIEWS_CLAUDE_API_KEY }}`,
        CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}`,
        FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
      },
    },
    {
      name: "factory-pr-pipeline-merge.yml",
      permissions: { contents: "read", "id-token": "write" },
      with: {
        runner: "ubuntu-24.04",
        "pr-number": "1",
        "head-sha": SHA,
        "pipeline-outcome": "pass",
        "broker-url": `\${{ vars.LANES_BROKER_URL }}`,
        "broker-audience": `\${{ vars.LANES_BROKER_AUDIENCE }}`,
      },
      secrets: {},
    },
    {
      name: "factory-pr-pipeline-unblock.yml",
      permissions: { checks: "read", contents: "write", issues: "write", "pull-requests": "write" },
      with: {
        runner: "ubuntu-24.04",
        "pr-number": "1",
        "head-sha": SHA,
        "base-ref": "main",
        "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
      },
      secrets: {
        CLAUDE_API_KEY: `\${{ secrets.AUTOMATIONS_CLAUDE_API_KEY }}`,
        CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
        FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
      },
    },
    {
      name: "factory-sweep.yml",
      permissions: { contents: "write", issues: "read", "pull-requests": "write" },
      with: {
        runner: "ubuntu-24.04",
        "sweep-kind": "all",
        "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
      },
      secrets: {
        CLAUDE_API_KEY: `\${{ secrets.AUTOMATIONS_CLAUDE_API_KEY }}`,
        CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
        FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
      },
    },
    {
      name: "factory-work.yml",
      permissions: { contents: "write", issues: "write", "pull-requests": "write" },
      with: {
        runner: "ubuntu-24.04",
        "issue-number": "1",
        "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
      },
      secrets: {
        CLAUDE_API_KEY: `\${{ secrets.AUTOMATIONS_CLAUDE_API_KEY }}`,
        CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
        FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
      },
    },
  ];

  const renderCaller = ({ name, permissions, with: withMap, secrets }) => {
    const permsLines = Object.entries(permissions)
      .map(([k, v]) => `      ${k}: ${v}`)
      .join("\n");
    const withLines = Object.entries(withMap)
      .map(([k, v]) => `      ${k}: ${JSON.stringify(v)}`)
      .join("\n");
    const secretsBlock =
      Object.keys(secrets).length > 0
        ? `    secrets:\n${Object.entries(secrets)
            .map(([k, v]) => `      ${k}: ${v}`)
            .join("\n")}\n`
        : "";
    return `permissions:\n  contents: read\njobs:\n  call:\n    permissions:\n${permsLines}\n    uses: melodic-software/ci-workflows/.github/workflows/${name}@main\n    with:\n${withLines}\n${secretsBlock}`;
  };

  const expectContractFailure = async (label, caller) => {
    const root = await consumerCarrying({
      body: renderCaller(caller),
      visibility: "public",
      selfHostedCi: false,
    });
    const findings = await auditRepository({
      root,
      githubRepository: "melodic-software/claude-code-plugins",
      repositoryVisibility: "public",
    });
    assert.deepEqual(
      findings.map(({ rule }) => rule),
      ["runner-target-contract"],
      label,
    );
  };

  for (const caller of callers) {
    const validRoot = await consumerCarrying({
      body: renderCaller(caller),
      visibility: "public",
      selfHostedCi: false,
    });
    assert.deepEqual(
      await auditRepository({
        root: validRoot,
        githubRepository: "melodic-software/claude-code-plugins",
        repositoryVisibility: "public",
      }),
      [],
      `${caller.name} caller audits clean`,
    );

    const { runner: _omitted, ...withoutRunner } = caller.with;
    await expectContractFailure(`${caller.name} without runner fails closed`, {
      ...caller,
      with: withoutRunner,
    });

    await expectContractFailure(`${caller.name} with unexpected input fails closed`, {
      ...caller,
      with: { ...caller.with, unexpected: "value" },
    });

    if (Object.keys(caller.secrets).length > 0) {
      await expectContractFailure(`${caller.name} with wrong secrets fails closed`, {
        ...caller,
        secrets: {
          ...caller.secrets,
          CLAUDE_API_KEY: `\${{ secrets.OTHER_CLAUDE_API_KEY }}`,
        },
      });
      await expectContractFailure(`${caller.name} with extra caller permission fails closed`, {
        ...caller,
        permissions: { ...caller.permissions, actions: "write" },
      });
      await expectContractFailure(`${caller.name} with wrong role fails closed`, {
        ...caller,
        with: { ...caller.with, role: "unexpected-role" },
      });
    }
  }

  const factoryPrPipelineCaller = callers.find(
    (caller) => caller.name === "factory-pr-pipeline.yml",
  );
  const factoryPrPipelineWithAutoMergeTokenRoot = await consumerCarrying({
    body: renderCaller({
      ...factoryPrPipelineCaller,
      secrets: {
        ...factoryPrPipelineCaller.secrets,
        AUTO_MERGE_TOKEN: `\${{ secrets.AUTO_MERGE_TOKEN }}`,
      },
    }),
    visibility: "public",
    selfHostedCi: false,
  });
  assert.deepEqual(
    await auditRepository({
      root: factoryPrPipelineWithAutoMergeTokenRoot,
      githubRepository: "melodic-software/claude-code-plugins",
      repositoryVisibility: "public",
    }),
    [],
    "factory-pr-pipeline.yml with AUTO_MERGE_TOKEN audits clean",
  );
  await expectContractFailure("factory-pr-pipeline.yml with contents write fails closed", {
    ...factoryPrPipelineCaller,
    permissions: { contents: "write", "pull-requests": "write", issues: "write" },
  });
  await expectContractFailure("factory-pr-pipeline.yml with unapproved secret fails closed", {
    ...factoryPrPipelineCaller,
    secrets: {
      ...factoryPrPipelineCaller.secrets,
      AUTO_MERGE_TOKEN: `\${{ secrets.OTHER_AUTO_MERGE_TOKEN }}`,
    },
  });

  const mergeCaller = callers.find((caller) => caller.name === "factory-pr-pipeline-merge.yml");
  const mergeWithTokenRoot = await consumerCarrying({
    body: renderCaller({
      ...mergeCaller,
      secrets: { AUTO_MERGE_TOKEN: `\${{ secrets.AUTO_MERGE_TOKEN }}` },
    }),
    visibility: "public",
    selfHostedCi: false,
  });
  assert.deepEqual(
    await auditRepository({
      root: mergeWithTokenRoot,
      githubRepository: "melodic-software/claude-code-plugins",
      repositoryVisibility: "public",
    }),
    [],
    "factory-pr-pipeline-merge.yml with AUTO_MERGE_TOKEN audits clean",
  );
  await expectContractFailure("factory-pr-pipeline-merge.yml without id-token write fails closed", {
    ...mergeCaller,
    permissions: { contents: "read", "pull-requests": "write" },
  });
  await expectContractFailure("factory-pr-pipeline-merge.yml with unapproved secret fails closed", {
    ...mergeCaller,
    secrets: { AUTO_MERGE_TOKEN: `\${{ secrets.OTHER_AUTO_MERGE_TOKEN }}` },
  });

  const unblockCaller = callers.find((caller) => caller.name === "factory-pr-pipeline-unblock.yml");
  const unblockWithPushTokenRoot = await consumerCarrying({
    body: renderCaller({
      ...unblockCaller,
      secrets: {
        ...unblockCaller.secrets,
        PUSH_TOKEN: `\${{ secrets.PUSH_TOKEN }}`,
      },
    }),
    visibility: "public",
    selfHostedCi: false,
  });
  assert.deepEqual(
    await auditRepository({
      root: unblockWithPushTokenRoot,
      githubRepository: "melodic-software/claude-code-plugins",
      repositoryVisibility: "public",
    }),
    [],
    "factory-pr-pipeline-unblock.yml with PUSH_TOKEN audits clean",
  );
  await expectContractFailure(
    "factory-pr-pipeline-unblock.yml with read-only contents fails closed",
    {
      ...unblockCaller,
      permissions: { checks: "read", contents: "read", issues: "write", "pull-requests": "write" },
    },
  );
  await expectContractFailure("factory-pr-pipeline-unblock.yml with checks write fails closed", {
    ...unblockCaller,
    permissions: { checks: "write", contents: "write", issues: "write", "pull-requests": "write" },
  });
  await expectContractFailure(
    "factory-pr-pipeline-unblock.yml with unapproved secret fails closed",
    {
      ...unblockCaller,
      secrets: {
        ...unblockCaller.secrets,
        PUSH_TOKEN: `\${{ secrets.OTHER_PUSH_TOKEN }}`,
      },
    },
  );
});
