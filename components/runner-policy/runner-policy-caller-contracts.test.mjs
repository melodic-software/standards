import assert from "node:assert/strict";
import test from "node:test";

import { auditRepository, ConfigurationError } from "./runner-policy.mjs";
import {
  createTestHarness,
  FLEET_CLAUDE_REVIEW_REFERENCE,
  FLEET_LABEL,
  pathOf,
  REUSABLE_REFERENCE,
  SYNC_RUNNER_INPUT_CONTRACT,
  SYNC_RUNNER_INPUT_REFERENCE,
} from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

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

test("a hosted-only workflow enforces its caller permission minimum", async () => {
  const contract = {
    routing: "hosted-only",
    allowedInputs: [],
    allowedSecrets: {},
    fixedRunsOn: ["ubuntu-24.04"],
    minimumCallerPermissions: { contents: "read" },
  };
  const caller = (grant) =>
    `permissions: {}\njobs:\n  gate:\n    permissions: ${grant}\n    uses: ${REUSABLE_REFERENCE}\n`;
  const findings = async (grant) =>
    audit(
      await repository({
        policyOverrides: {
          approvedReusableWorkflowContracts: { [pathOf(REUSABLE_REFERENCE)]: contract },
        },
        workflows: { "ci.yml": caller(grant) },
      }),
    );
  const shortfall = 'permissions.contents must grant at least "read"; the grant is "none"';
  assert.ok((await findings("{}")).some(({ message }) => message.includes(shortfall)));
  assert.ok(
    !(await findings("{ contents: read }")).some(({ message }) => message.includes("permissions")),
  );
});

test("a hosted-only caller permission minimum cannot require write access", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(REUSABLE_REFERENCE)]: {
          routing: "hosted-only",
          allowedInputs: [],
          allowedSecrets: {},
          fixedRunsOn: ["ubuntu-24.04"],
          minimumCallerPermissions: { contents: "write" },
        },
      },
    },
  });
  await assert.rejects(() => audit(root), /minimumCallerPermissions must require read access only/);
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

test("committed policy admits pr-automerge-version-bump callers with exact inputs and permissions and rejects drift", async () => {
  const reference =
    "melodic-software/ci-workflows/.github/workflows/pr-automerge-version-bump.yml@main";
  const auditCommitted = (root) =>
    auditRepository({ root, githubRepository: "melodic-software/dotfiles" });

  const valid = await repository({
    workflows: {
      "pr-automerge-version-bump.yml": `permissions: {}
jobs:
  pr-automerge-version-bump:
    permissions:
      contents: write
      issues: read
      pull-requests: write
    uses: ${reference}
    with:
      runner: ${FLEET_LABEL}
      pr-number: "2505"
      app-slug: melodic-ai
`,
    },
  });
  assert.deepEqual(await auditCommitted(valid), []);

  const unexpectedInput = await repository({
    workflows: {
      "pr-automerge-version-bump.yml": `permissions: {}
jobs:
  pr-automerge-version-bump:
    permissions:
      contents: write
      issues: read
      pull-requests: write
    uses: ${reference}
    with:
      runner: ${FLEET_LABEL}
      pr-number: "2505"
      app-slug: melodic-ai
      extra-input: nope
`,
    },
  });
  assert.ok(
    (await auditCommitted(unexpectedInput)).some(
      ({ rule, message }) => rule === "runner-target-contract" && message.includes("extra-input"),
    ),
  );

  const unexpectedSecret = await repository({
    workflows: {
      "pr-automerge-version-bump.yml": `permissions: {}
jobs:
  pr-automerge-version-bump:
    permissions:
      contents: write
      issues: read
      pull-requests: write
    uses: ${reference}
    with:
      runner: ${FLEET_LABEL}
      pr-number: "2505"
      app-slug: melodic-ai
    secrets:
      APP_TOKEN: \${{ secrets.APP_TOKEN }}
`,
    },
  });
  assert.ok(
    (await auditCommitted(unexpectedSecret)).some(({ rule }) => rule === "runner-target-contract"),
  );
});
