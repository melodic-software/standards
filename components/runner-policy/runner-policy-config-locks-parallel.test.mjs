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

test("missing .github/runner-policy.json on a private or internal repo means every job runs on the fleet, with no exception", async () => {
  const workflow = (runner, permission) => `name: Example
on: [pull_request]
permissions: {}
jobs:
  build:
    runs-on: ${runner}
    timeout-minutes: 5
    permissions:
      contents: ${permission}
    steps:
      - run: echo hi
`;
  for (const repositoryVisibility of ["private", "internal"]) {
    for (const [name, content, expected] of [
      ["a read-only fleet job", workflow(FLEET_LABEL, "read"), []],
      ["a hosted job", workflow("ubuntu-24.04", "read"), ["hosted-exception-required"]],
      [
        "a fleet job that can write",
        workflow(FLEET_LABEL, "write"),
        ["hosted-exception-required", "privileged-hosted-only"],
      ],
    ]) {
      const root = await mkdtemp(path.join(tmpdir(), "runner-policy-private-default-"));
      temporaryRoots.push(root);
      await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
      await writeFile(path.join(root, ".github", "workflows", "ci.yml"), content);
      const findings = await auditRepository({
        root,
        repositoryVisibility,
        githubRepository: "melodic-software/example",
      });
      assert.deepEqual(
        findings.map(({ rule }) => rule),
        expected,
        `${name} in a ${repositoryVisibility} repository`,
      );
    }
  }
});

test("missing .github/runner-policy.json fails closed without visibility evidence or on explicit --config", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "runner-policy-missing-fail-closed-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(path.join(root, ".github", "workflows", "ci.yml"), HOSTED_WORKFLOW);

  for (const repositoryVisibility of [undefined, ""]) {
    await assert.rejects(
      () => auditRepository({ root, repositoryVisibility }),
      (error) =>
        error instanceof ConfigurationError &&
        /may be omitted only when CI_REPOSITORY_VISIBILITY or --repository-visibility is set/u.test(
          error.message,
        ),
    );
  }
  await assert.rejects(
    () => auditRepository({ root, repositoryVisibility: "unlisted" }),
    (error) =>
      error instanceof ConfigurationError &&
      /repository visibility evidence must be "public", "private", or "internal"/u.test(
        error.message,
      ),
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
  const resolveAllowedSecrets = (contract) => {
    let raw = contract.allowedSecrets ?? {};
    if (
      raw !== null &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      Object.hasOwn(raw, "$preset")
    ) {
      raw = BASE_POLICY.secretPresets[raw.$preset];
    }
    const candidates = Array.isArray(raw) ? raw : [raw];
    return candidates.find((entry) => Object.keys(entry).length > 1) ?? candidates[0] ?? {};
  };

  const deriveCaller = (reference, contract) => {
    const name = reference.slice(reference.lastIndexOf("/") + 1);
    const permissions = Array.isArray(contract.allowedCallerPermissions)
      ? { ...contract.allowedCallerPermissions[0] }
      : contract.allowedCallerPermissions
        ? { ...contract.allowedCallerPermissions }
        : contract.minimumCallerPermissions
          ? { ...contract.minimumCallerPermissions }
          : { contents: "read" };
    const secrets = { ...resolveAllowedSecrets(contract) };
    const withMap = {};
    if (contract.runnerInput) {
      withMap[contract.runnerInput] = "ubuntu-24.04";
    }
    if (contract.controlRunnerInput) {
      withMap[contract.controlRunnerInput] = "ubuntu-24.04";
    }
    if (contract.role && (!contract.roleDefault || contract.allowedInputs.includes("role"))) {
      withMap.role = contract.role;
    } else if (contract.roles?.length) {
      const matchedRole = contract.roles.find((role) =>
        Object.values(secrets).some((expr) =>
          expr.includes(`.${role.toUpperCase().replaceAll("-", "_")}_`),
        ),
      );
      withMap.role = matchedRole ?? contract.roles[0];
    }
    return {
      caller: { name, permissions, with: withMap, secrets },
      runnerInputKey: contract.runnerInput,
      extraSecretName: contract.controlRunnerInput ? "UNAPPROVED_MERGE_TOKEN" : "EXTRA_TOKEN",
      checkRoleAndExtraPerm: Boolean(contract.controlRunnerInput),
    };
  };

  const contractEntries = Object.entries(BASE_POLICY.approvedReusableWorkflowContracts);
  assert.ok(contractEntries.length > 0, "policy.json must define approved reusable contracts");
  const callerSuites = contractEntries.map(([reference, contract]) =>
    deriveCaller(reference, contract),
  );
  const callerByName = (name) => {
    const found = callerSuites.find(({ caller }) => caller.name === name);
    assert.ok(found, `expected contract for ${name} in policy.json`);
    return found.caller;
  };

  const renderCaller = ({ name, ifCondition, permissions, with: withMap, secrets }) => {
    const ifLine = ifCondition ? `    if: ${ifCondition}\n` : "";
    const permsLines = Object.entries(permissions)
      .map(([k, v]) => `      ${k}: ${v}`)
      .join("\n");
    const withBlock =
      Object.keys(withMap).length > 0
        ? `    with:\n${Object.entries(withMap)
            .map(([k, v]) => `      ${k}: ${JSON.stringify(v)}`)
            .join("\n")}\n`
        : "";
    const secretsBlock =
      Object.keys(secrets).length > 0
        ? `    secrets:\n${Object.entries(secrets)
            .map(([k, v]) => `      ${k}: ${v}`)
            .join("\n")}\n`
        : "";
    return `permissions:\n  contents: read\njobs:\n  call:\n${ifLine}    permissions:\n${permsLines}\n    uses: melodic-software/ci-workflows/.github/workflows/${name}@main\n${withBlock}${secretsBlock}`;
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

    if (runnerInputKey) {
      const { [runnerInputKey]: _omittedRunner, ...withoutRunner } = caller.with;
      await expectContractFailure(`${caller.name} without ${runnerInputKey} fails closed`, {
        ...caller,
        with: withoutRunner,
      });
    } else {
      await expectContractFailure(`${caller.name} with a runner input fails closed`, {
        ...caller,
        with: { ...caller.with, runner: "ubuntu-24.04" },
      });
    }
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

  const reviewCaller = callerByName("review-pull-request.yml");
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

  const mergeCaller = callerByName("merge-pull-request.yml");
  await expectContractFailure("merge-pull-request.yml with unapproved secret fails closed", {
    ...mergeCaller,
    secrets: { UNAPPROVED_MERGE_TOKEN: `\${{ secrets.UNAPPROVED_MERGE_TOKEN }}` },
  });
  await expectContractFailure("merge-pull-request.yml without id-token write fails closed", {
    ...mergeCaller,
    permissions: { contents: "read", "pull-requests": "write" },
  });

  const unblockCaller = callerByName("unblock-pull-request.yml");
  await expectContractFailure("unblock-pull-request.yml with PUSH_TOKEN fails closed", {
    ...unblockCaller,
    secrets: { ...unblockCaller.secrets, PUSH_TOKEN: `\${{ secrets.PUSH_TOKEN }}` },
  });
  await expectContractFailure("unblock-pull-request.yml with checks write fails closed", {
    ...unblockCaller,
    permissions: { actions: "read", checks: "write", contents: "read", "id-token": "write" },
  });

  const verifyCaller = callerByName("verify-trigger.yml");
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
