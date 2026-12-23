import assert from "node:assert/strict";
import test from "node:test";

import { auditRepository, ConfigurationError } from "./runner-policy.mjs";
import {
  createTestHarness,
  FLEET_CLAUDE_REVIEW_REFERENCE,
  pathOf,
  REUSABLE_REFERENCE,
  SYNC_RUNNER_INPUT_CONTRACT,
  SYNC_RUNNER_INPUT_REFERENCE,
} from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

const REVIEW_CONTRACT = {
  allowedInputs: ["skip-actors"],
  allowedSecrets: { CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}` },
  allowedCallerPermissions: { contents: "read", "pull-requests": "write", "id-token": "write" },
};

test("a caller must grant exactly the reviewed permission map", async () => {
  const exact = "{ contents: read, pull-requests: write, id-token: write }";
  for (const [permissions, expected] of [
    [exact, []],
    ["write-all", ["runner-target-contract"]],
    ["{ contents: read, pull-requests: write }", ["runner-target-contract"]],
    [
      "{ contents: read, pull-requests: write, id-token: write, issues: write }",
      ["runner-target-contract"],
    ],
    [exact.replace("contents: read", "contents: write"), ["runner-target-contract"]],
  ]) {
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: REVIEW_CONTRACT,
        },
      },
      workflows: {
        "claude-review.yml": `permissions: read-all
jobs:
  review:
    permissions: ${permissions}
    uses: ${FLEET_CLAUDE_REVIEW_REFERENCE}
    with:
      skip-actors: dependabot[bot]
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      expected,
      permissions,
    );
  }
});

test("reviewed caller secret mapping remains exact", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
          allowedInputs: [],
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
            allowedInputs: [],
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
    role: "automations",
    allowedInputs: ["role"],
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
    roleContract({ role: undefined, allowedInputs: [] }),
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
        [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: roleContract({ allowedInputs: [] }),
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

test("every contract accepts only whole named-secret mapping values", async () => {
  for (const expression of [
    `\${{ toJSON(secrets) }}`,
    `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}-suffix`,
    `prefix-\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`,
  ]) {
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: {
            allowedInputs: [],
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
            allowedInputs: [],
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
          allowedInputs: [],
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
  allowedInputs: [],
  allowedSecrets: {},
  minimumCallerPermissions,
  ...overrides,
});

function minimumPermissionCaller(jobPermissions, { workflowPermissions = "read-all" } = {}) {
  return `${workflowPermissions === null ? "" : `permissions: ${workflowPermissions}\n`}jobs:
  gate:
${jobPermissions}    uses: ${REUSABLE_REFERENCE}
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

test("a read-all caller clears a read floor", async () => {
  const root = await minimumPermissionRepository(
    { "pull-requests": "read", actions: "read" },
    minimumPermissionCaller("    permissions: read-all\n"),
  );
  assert.deepEqual(await audit(root), []);
});

test("a caller must not grant a write that the contract does not list", async () => {
  const minimum = { minimumCallerPermissions: { actions: "read" } };
  for (const [contract, permissions, granted] of [
    [minimum, "write-all", "write-all"],
    [minimum, "{ actions: read, contents: write }", "contents: write"],
    [
      minimum,
      "{ actions: write, id-token: write, issues: read }",
      "actions: write, id-token: write",
    ],
    [{}, "write-all", "write-all"],
    [{}, "{ contents: write }", "contents: write"],
  ]) {
    for (const [workflowPermissions, jobPermissions] of [
      ["{}", `    permissions: ${permissions}\n`],
      [permissions, ""],
    ]) {
      const root = await repository({
        policyOverrides: {
          approvedReusableWorkflowContracts: {
            [pathOf(REUSABLE_REFERENCE)]: { allowedInputs: [], allowedSecrets: {}, ...contract },
          },
        },
        workflows: { "ci.yml": minimumPermissionCaller(jobPermissions, { workflowPermissions }) },
      });
      assert.deepEqual(
        (await audit(root)).map(({ rule, message }) => [rule, message]),
        [
          [
            "runner-target-contract",
            `the reviewed contract lists no write permission, so the caller must not grant ${granted}`,
          ],
        ],
        permissions,
      );
    }
  }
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
          `reusable workflow caller permissions must be an explicit mapping or read-all to prove the reviewed minimum {"actions":"read"}`,
        ),
    ),
  );
});

test("a caller without its own permissions inherits the workflow's, and its own replace them", async () => {
  const inherited = await minimumPermissionRepository(
    { actions: "read" },
    minimumPermissionCaller("", { workflowPermissions: "{ actions: read }" }),
  );
  assert.deepEqual(await audit(inherited), []);
  const replaced = await minimumPermissionRepository(
    { actions: "read" },
    minimumPermissionCaller("    permissions: { contents: read }\n", {
      workflowPermissions: "{ actions: read }",
    }),
  );
  assert.deepEqual(
    (await audit(replaced)).map(({ rule }) => rule),
    ["runner-target-contract"],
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

test("a secret-capable contract admits a read-only caller with the exact secret mapping", async () => {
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
      dry-run: false
    secrets:
      app-client-id: \${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}
      app-private-key: \${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a secret-capable caller must pass the exact reviewed secret mapping", async () => {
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
    secrets:
      app-client-id: \${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}
      app-private-key: \${{ secrets.OTHER_PRIVATE_KEY }}
`,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["runner-target-contract"],
  );
  assert.ok(
    findings.some(({ message }) =>
      message.includes("reusable workflow secrets.app-private-key must be exactly"),
    ),
  );
});

test("committed policy admits pr-automerge-version-bump callers with exact inputs and permissions and rejects drift", async () => {
  const reference =
    "melodic-software/ci-workflows/.github/workflows/pr-automerge-version-bump.yml@main";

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
      pr-number: "2505"
      app-slug: melodic-ai
`,
    },
  });
  assert.deepEqual(await auditRepository({ root: valid }), []);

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
      pr-number: "2505"
      app-slug: melodic-ai
      extra-input: nope
`,
    },
  });
  assert.ok(
    (await auditRepository({ root: unexpectedInput })).some(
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
      pr-number: "2505"
      app-slug: melodic-ai
    secrets:
      APP_TOKEN: \${{ secrets.APP_TOKEN }}
`,
    },
  });
  assert.ok(
    (await auditRepository({ root: unexpectedSecret })).some(
      ({ rule }) => rule === "runner-target-contract",
    ),
  );
});
