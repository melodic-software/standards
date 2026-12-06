import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { auditRepository, ConfigurationError } from "./runner-policy.mjs";
import { createTestHarness, FLEET_LABEL, HOSTED_WORKFLOW, SHA } from "./test-helpers.mjs";

const { audit, consumerCarrying, repository, temporaryRoots } = createTestHarness(test);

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
  await expectContractFailure("factory-pr-pipeline.yml with AUTO_MERGE_TOKEN fails closed", {
    ...factoryPrPipelineCaller,
    secrets: {
      ...factoryPrPipelineCaller.secrets,
      AUTO_MERGE_TOKEN: `\${{ secrets.AUTO_MERGE_TOKEN }}`,
    },
  });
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
  await expectContractFailure("factory-pr-pipeline-merge.yml with AUTO_MERGE_TOKEN fails closed", {
    ...mergeCaller,
    secrets: { AUTO_MERGE_TOKEN: `\${{ secrets.AUTO_MERGE_TOKEN }}` },
  });
  await expectContractFailure("factory-pr-pipeline-merge.yml without id-token write fails closed", {
    ...mergeCaller,
    permissions: { contents: "read", "pull-requests": "write" },
  });
  await expectContractFailure("factory-pr-pipeline-merge.yml with unapproved secret fails closed", {
    ...mergeCaller,
    secrets: { AUTO_MERGE_TOKEN: `\${{ secrets.OTHER_AUTO_MERGE_TOKEN }}` },
  });

  const unblockCaller = callers.find((caller) => caller.name === "factory-pr-pipeline-unblock.yml");
  await expectContractFailure("factory-pr-pipeline-unblock.yml with PUSH_TOKEN fails closed", {
    ...unblockCaller,
    secrets: {
      ...unblockCaller.secrets,
      PUSH_TOKEN: `\${{ secrets.PUSH_TOKEN }}`,
    },
  });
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
