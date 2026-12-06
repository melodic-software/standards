import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  auditRepository,
  ConfigurationError,
  parseArguments,
  parseUniqueJson,
} from "./runner-policy.mjs";
import {
  BASE_POLICY,
  CLAUDE_REVIEW_PATH,
  createTestHarness,
  FLEET_LABEL,
  FLEET_WORKFLOW,
  HOSTED_WORKFLOW,
  pathOf,
  REUSABLE_REFERENCE,
  SHA,
} from "./test-helpers.mjs";

const { audit, repository, temporaryRoots } = createTestHarness(test);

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
