import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { auditRepository, ConfigurationError } from "./runner-policy.mjs";
import {
  BASE_POLICY,
  createTestHarness,
  FLEET_LABEL,
  HOSTED_WORKFLOW,
  SHA,
} from "./test-helpers.mjs";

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

function supportsSymlinks() {
  const probe = mkdtempSync(path.join(tmpdir(), "symlink-probe-"));
  try {
    symlinkSync("target", path.join(probe, "link"), "file");
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

if (supportsSymlinks()) {
  test("dangling .github/runner-policy.json symlink fails closed even with public visibility evidence", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "runner-policy-dangling-symlink-"));
    temporaryRoots.push(root);
    await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
    await writeFile(path.join(root, ".github", "workflows", "ci.yml"), HOSTED_WORKFLOW);
    await symlink(
      path.join(root, ".github", "does-not-exist.json"),
      path.join(root, ".github", "runner-policy.json"),
      "file",
    );
    await assert.rejects(
      () => auditRepository({ root, repositoryVisibility: "public" }),
      (error) =>
        error instanceof ConfigurationError &&
        /repository runner config could not be read/u.test(error.message),
    );
  });
}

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

test("live canonical workflow contracts admit expected callers and reject missing runner, extra inputs, wrong/empty secrets, or permission/role drift", async () => {
  const oauthAutomations = {
    CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
    FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
  };
  const oauthReviews = {
    CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}`,
    FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
  };
  const oauthIssueLane = {
    CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.ISSUE_LANE_CLAUDE_CODE_OAUTH_TOKEN }}`,
    FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
  };

  const singleRunnerCallers = [
    {
      name: "run-checks.yml",
      permissions: { contents: "read", "pull-requests": "read" },
      with: {
        runner: "ubuntu-24.04",
        filters: "docs:\n  - '**/*.md'",
        "options-json": JSON.stringify({
          biome: true,
          "biome-mode": "enforcing",
          ruff: true,
          "ruff-mode": "advisory",
        }),
      },
      secrets: {},
    },
    {
      name: "pr-automerge-dependabot.yml",
      permissions: { contents: "write", "pull-requests": "write" },
      with: { runner: "ubuntu-24.04", "publisher-allowlist": '["actions/*"]' },
      secrets: {},
    },
    {
      name: "pr-run-checks-go.yml",
      permissions: { contents: "read" },
      with: { runner: "ubuntu-24.04", config: ".golangci.yml" },
      secrets: {},
    },
    {
      name: "intake-label-outside-actor-activity.yml",
      permissions: { contents: "read", issues: "write", "pull-requests": "write" },
      with: { runner: "ubuntu-24.04", "label-name": "security: outside-actor" },
      secrets: {},
    },
    {
      name: "maintenance-delete-stale-branches.yml",
      permissions: { contents: "write", issues: "read", "pull-requests": "read" },
      with: { runner: "ubuntu-24.04", "dry-run": "true", "call-budget": "600" },
      secrets: {},
    },
    {
      name: "maintenance-file-dead-links.yml",
      permissions: { actions: "read", issues: "write" },
      with: {
        runner: "ubuntu-24.04",
        "workflow-run-id": "1",
        "workflow-run-url": "https://example.invalid/1",
        "workflow-run-conclusion": "failure",
      },
      secrets: {},
    },
    {
      name: "maintenance-file-recurring-issues.yml",
      permissions: { contents: "read", issues: "write" },
      with: { runner: "ubuntu-24.04", "schedule-path": ".github/recurring-schedule.json" },
      secrets: {},
    },
    {
      name: "post-merge-detect-silent-revert.yml",
      permissions: { contents: "read" },
      with: { runner: "ubuntu-24.04", "script-path": "scripts/check-silent-revert.sh" },
      secrets: {},
    },
    {
      name: "pr-scan-dependencies.yml",
      permissions: { contents: "read" },
      with: {
        runner: "ubuntu-24.04",
        "fail-on-vuln": "true",
        "scan-args": "-r\n./",
        "allow-no-lockfiles": "false",
      },
      secrets: {},
    },
    {
      name: "pr-audit-workflows.yml",
      permissions: { contents: "read" },
      with: { runner: "ubuntu-24.04", paths: ".", "fail-on-severity": "low" },
      secrets: {},
    },
    {
      name: "admit-work-items.yml",
      permissions: { contents: "read", "id-token": "write", issues: "write" },
      with: {
        runner: "ubuntu-24.04",
        "work-item-id": "wi-1",
        "options-json": JSON.stringify({ "config-path": "automation.json" }),
      },
      secrets: {},
    },
    {
      name: "analyze-telemetry.yml",
      permissions: { actions: "read", contents: "read", "id-token": "write", issues: "write" },
      with: { runner: "ubuntu-24.04", "lookback-days": "14", "config-path": "automation.json" },
      secrets: {},
    },
    {
      name: "merge-pull-request.yml",
      permissions: { contents: "read", "id-token": "write" },
      with: {
        runner: "ubuntu-24.04",
        "pr-number": "1",
        "head-sha": SHA,
        "pipeline-outcome": "pass",
        "options-json": JSON.stringify({ "config-path": "automation.json" }),
      },
      secrets: {},
    },
    {
      name: "verify-trigger.yml",
      permissions: { actions: "read", contents: "read", issues: "read" },
      with: {
        runner: "ubuntu-24.04",
        "allow-schedule": true,
        "options-json": JSON.stringify({
          "app-field-name": "Work status",
          "app-field-option-name": "agent-ready",
          "trusted-workflow-run-path": ".github/workflows/pr-require-checks.yml",
          "trusted-workflow-run-job": "CI Status",
        }),
      },
      secrets: {},
    },
    {
      name: "check-links-online.yml",
      permissions: { contents: "read" },
      with: { runner: "ubuntu-24.04", config: "lychee.toml" },
      secrets: {},
    },
    {
      name: "pr-run-checks-dotnet-mutation.yml",
      permissions: { contents: "read" },
      with: {
        runner: "ubuntu-24.04",
        "working-directory": "tests/Core.Tests",
        solution: "../../Repo.slnx",
        project: "Core.csproj",
        "fail-on-threshold": false,
      },
      secrets: {},
    },
    {
      name: "sync-standards.yml",
      permissions: { contents: "read" },
      with: { runner: "ubuntu-24.04", "dry-run": false },
      secrets: {
        STANDARDS_SYNC_APP_CLIENT_ID: `\${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}`,
        STANDARDS_SYNC_APP_PRIVATE_KEY: `\${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}`,
      },
    },
  ];

  const splitRunnerCallers = [
    {
      name: "run-agent-stage.yml",
      permissions: {
        actions: "read",
        checks: "read",
        contents: "write",
        "id-token": "write",
        issues: "write",
        "pull-requests": "write",
      },
      with: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        stage: "implement",
        role: "automations",
      },
      secrets: oauthAutomations,
    },
    {
      name: "explore.yml",
      permissions: { contents: "read", "id-token": "write", issues: "write" },
      with: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        "issue-number": "1",
        "options-json": JSON.stringify({ "work-item-id": "wi-1" }),
      },
      secrets: oauthAutomations,
    },
    {
      name: "research.yml",
      permissions: { contents: "read", "id-token": "write", issues: "write" },
      with: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        "issue-number": "2",
        "options-json": JSON.stringify({ targets: "all" }),
      },
      secrets: oauthAutomations,
    },
    {
      name: "triage-work-item.yml",
      permissions: { contents: "read", "id-token": "write", issues: "write" },
      with: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        "work-item-id": "wi-2",
        role: "issue-lane",
      },
      secrets: oauthIssueLane,
    },
    {
      name: "implement-work-item.yml",
      permissions: { contents: "read", "id-token": "write" },
      with: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        "issue-number": "3",
        "options-json": JSON.stringify({ "work-item-id": "wi-3" }),
      },
      secrets: oauthAutomations,
    },
    {
      name: "review-pull-request.yml",
      permissions: {
        contents: "read",
        "id-token": "write",
        issues: "write",
        "pull-requests": "write",
      },
      with: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        "pr-number": "1",
        "head-sha": SHA,
        role: "reviews",
      },
      secrets: oauthReviews,
    },
    {
      name: "unblock-pull-request.yml",
      permissions: { actions: "read", checks: "read", contents: "read", "id-token": "write" },
      with: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        "pr-number": "1",
        "options-json": JSON.stringify({ "pipeline-outcome": "fail" }),
      },
      secrets: oauthAutomations,
    },
    {
      name: "simplify-code.yml",
      permissions: { contents: "read", "id-token": "write" },
      with: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        "base-branch": "main",
        "options-json": JSON.stringify({ scope: "diff" }),
      },
      secrets: oauthAutomations,
    },
    {
      name: "tidy-code.yml",
      permissions: { contents: "read", "id-token": "write" },
      with: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        "base-branch": "main",
        "options-json": JSON.stringify({ scope: "diff" }),
      },
      secrets: oauthAutomations,
    },
    {
      name: "scan-architecture.yml",
      permissions: { contents: "read", "id-token": "write", issues: "write" },
      with: {
        "agent-runner": "ubuntu-24.04",
        "control-runner": "ubuntu-24.04",
        "options-json": JSON.stringify({ partition: "0" }),
      },
      secrets: oauthAutomations,
    },
    {
      name: "run-mutation-tests.yml",
      permissions: { contents: "read", "id-token": "write", issues: "write" },
      with: { "agent-runner": "ubuntu-24.04", "control-runner": "ubuntu-24.04", "head-sha": SHA },
      secrets: oauthAutomations,
    },
  ];

  const sortedNames = (names) => [...names].sort((left, right) => left.localeCompare(right));
  const policyWorkflowNames = sortedNames(
    Object.keys(BASE_POLICY.approvedReusableWorkflowContracts).map((reference) =>
      reference.slice(reference.lastIndexOf("/") + 1),
    ),
  );
  const testedWorkflowNames = sortedNames(
    [...singleRunnerCallers, ...splitRunnerCallers].map((caller) => caller.name),
  );
  assert.deepEqual(
    testedWorkflowNames,
    policyWorkflowNames,
    "live caller matrix must cover 100% of approvedReusableWorkflowContracts in policy.json",
  );

  const renderCaller = ({ name, ifCondition, permissions, with: withMap, secrets }) => {
    const ifLine = ifCondition ? `    if: ${ifCondition}\n` : "";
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
    return `permissions:\n  contents: read\njobs:\n  call:\n${ifLine}    permissions:\n${permsLines}\n    uses: melodic-software/ci-workflows/.github/workflows/${name}@main\n    with:\n${withLines}\n${secretsBlock}`;
  };

  const wrongSecretMap = (secrets) => {
    const [firstKey] = Object.keys(secrets);
    return { ...secrets, [firstKey]: `\${{ secrets.WRONG_${firstKey} }}` };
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

  const callerSuites = [
    ...singleRunnerCallers.map((caller) => ({
      caller,
      runnerInputKey: "runner",
      extraSecretName: "EXTRA_TOKEN",
      checkRoleAndExtraPerm: false,
    })),
    ...splitRunnerCallers.map((caller) => ({
      caller,
      runnerInputKey: "agent-runner",
      extraSecretName: "UNAPPROVED_MERGE_TOKEN",
      checkRoleAndExtraPerm: true,
    })),
  ];

  for (const { caller, runnerInputKey, extraSecretName, checkRoleAndExtraPerm } of callerSuites) {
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

    const { [runnerInputKey]: _omittedRunner, ...withoutRunner } = caller.with;
    await expectContractFailure(`${caller.name} without ${runnerInputKey} fails closed`, {
      ...caller,
      with: withoutRunner,
    });
    await expectContractFailure(`${caller.name} with unexpected input fails closed`, {
      ...caller,
      with: { ...caller.with, unexpected: "value" },
    });
    await expectContractFailure(`${caller.name} with unapproved ${extraSecretName} fails closed`, {
      ...caller,
      secrets: { ...caller.secrets, [extraSecretName]: `\${{ secrets.${extraSecretName} }}` },
    });
    if (Object.keys(caller.secrets).length > 0) {
      await expectContractFailure(`${caller.name} with empty secrets fails closed`, {
        ...caller,
        secrets: {},
      });
      await expectContractFailure(`${caller.name} with wrong secret expression fails closed`, {
        ...caller,
        secrets: wrongSecretMap(caller.secrets),
      });
    }
    if (checkRoleAndExtraPerm) {
      await expectContractFailure(`${caller.name} with extra caller permission fails closed`, {
        ...caller,
        permissions: { ...caller.permissions, deployments: "write" },
      });
      await expectContractFailure(`${caller.name} with wrong role fails closed`, {
        ...caller,
        with: { ...caller.with, role: "unexpected-role" },
      });
    }
  }

  const reviewCaller = splitRunnerCallers.find(
    (caller) => caller.name === "review-pull-request.yml",
  );
  const canonicalCondition =
    "github.event.pull_request.head.repo.full_name == github.repository && !github.event.pull_request.draft && vars.AUTOMATION_LANES_ENABLED == 'true' && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'";
  for (const [label, runner, visibility, selfHostedCi] of [
    ["public hosted with canonical guard", "ubuntu-24.04", "public", false],
    ["private fleet with canonical guard", FLEET_LABEL, "private", true],
  ]) {
    const guardedRoot = await consumerCarrying({
      body: renderCaller({
        ...reviewCaller,
        ifCondition: canonicalCondition,
        with: { ...reviewCaller.with, "agent-runner": runner, "control-runner": runner },
      }),
      visibility,
      selfHostedCi,
    });
    assert.deepEqual(
      await auditRepository({
        root: guardedRoot,
        githubRepository: "melodic-software/claude-code-plugins",
        repositoryVisibility: visibility,
      }),
      [],
      label,
    );
  }
  await expectContractFailure("review-pull-request.yml with contents write fails closed", {
    ...reviewCaller,
    permissions: {
      contents: "write",
      "id-token": "write",
      issues: "write",
      "pull-requests": "write",
    },
  });

  const mergeCaller = singleRunnerCallers.find(
    (caller) => caller.name === "merge-pull-request.yml",
  );
  await expectContractFailure("merge-pull-request.yml with unapproved secret fails closed", {
    ...mergeCaller,
    secrets: { UNAPPROVED_MERGE_TOKEN: `\${{ secrets.UNAPPROVED_MERGE_TOKEN }}` },
  });
  await expectContractFailure("merge-pull-request.yml without id-token write fails closed", {
    ...mergeCaller,
    permissions: { contents: "read", "pull-requests": "write" },
  });

  const unblockCaller = splitRunnerCallers.find(
    (caller) => caller.name === "unblock-pull-request.yml",
  );
  await expectContractFailure("unblock-pull-request.yml with PUSH_TOKEN fails closed", {
    ...unblockCaller,
    secrets: { ...unblockCaller.secrets, PUSH_TOKEN: `\${{ secrets.PUSH_TOKEN }}` },
  });
  await expectContractFailure("unblock-pull-request.yml with checks write fails closed", {
    ...unblockCaller,
    permissions: { actions: "read", checks: "write", contents: "read", "id-token": "write" },
  });

  const verifyCaller = singleRunnerCallers.find((caller) => caller.name === "verify-trigger.yml");
  for (const [label, permissions] of [
    ["missing actions:read", { contents: "read", issues: "read" }],
    ["missing contents:read", { actions: "read", issues: "read" }],
    ["missing issues:read", { actions: "read", contents: "read" }],
  ]) {
    await expectContractFailure(`verify-trigger.yml ${label}`, { ...verifyCaller, permissions });
  }
  for (const [label, permissions] of [
    [
      "private fleet contents:write fails closed",
      { actions: "read", contents: "write", issues: "read" },
    ],
    [
      "private fleet issues:write fails closed",
      { actions: "read", contents: "read", issues: "write" },
    ],
  ]) {
    const privateRoot = await consumerCarrying({
      body: renderCaller({
        ...verifyCaller,
        permissions,
        with: { ...verifyCaller.with, runner: FLEET_LABEL },
      }),
      visibility: "private",
      selfHostedCi: true,
    });
    const findings = await auditRepository({
      root: privateRoot,
      githubRepository: "melodic-software/standards",
      repositoryVisibility: "private",
    });
    assert.ok(findings.length > 0, `verify-trigger.yml ${label}`);
  }
});
