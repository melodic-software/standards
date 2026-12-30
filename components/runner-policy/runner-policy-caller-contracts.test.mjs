import assert from "node:assert/strict";
import test from "node:test";

import { auditRepository, ConfigurationError } from "./runner-policy.mjs";
import {
  BASE_POLICY,
  createTestHarness,
  FLEET_CLAUDE_REVIEW_REFERENCE,
  pathOf,
  REUSABLE_REFERENCE,
  SYNC_RUNNER_INPUT_CONTRACT,
  SYNC_RUNNER_INPUT_REFERENCE,
} from "./test-helpers.mjs";

const { audit, auditRules, consumer, repository } = createTestHarness(test);

const REVIEW_CONTRACT = {
  allowedInputs: ["skip-actors"],
  allowedSecrets: { CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}` },
  allowedCallerPermissions: { contents: "read", "pull-requests": "write", "id-token": "write" },
};

const reviewRepository = (contract, workflows) =>
  repository({ contracts: { [pathOf(FLEET_CLAUDE_REVIEW_REFERENCE)]: contract }, workflows });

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
    const root = await reviewRepository(REVIEW_CONTRACT, {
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
    });
    assert.deepEqual(await auditRules(root), expected, permissions);
  }
});

test("reviewed caller secret mapping remains exact", async () => {
  const root = await reviewRepository(
    { ...REVIEW_CONTRACT, allowedInputs: [] },
    {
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
  );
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
    const root = await reviewRepository({
      allowedInputs: [],
      allowedSecrets: { CLAUDE_CODE_OAUTH_TOKEN: expression },
      allowedCallerPermissions: { contents: "write" },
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
    allowedSecrets: { CLAUDE_API_KEY: `\${{ secrets.AUTOMATIONS_CLAUDE_API_KEY }}` },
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
  const root = await reviewRepository(roleContract(), { "intake.yml": roleCaller("automations") });
  assert.ok(!(await audit(root)).some(({ rule }) => rule === "runner-target-contract"));
});

test("a role-prefixed secret is refused for another role or with no declared role", async () => {
  for (const contract of [
    roleContract({ allowedSecrets: { CLAUDE_API_KEY: `\${{ secrets.REVIEWS_CLAUDE_API_KEY }}` } }),
    roleContract({ role: undefined, allowedInputs: [] }),
  ]) {
    const root = await reviewRepository(contract);
    await assert.rejects(() => audit(root), /allowedSecrets\.CLAUDE_API_KEY must be exactly/);
  }
});

test("a contract that declares a role must allow the role input", async () => {
  const root = await reviewRepository(roleContract({ allowedInputs: [] }));
  await assert.rejects(() => audit(root), /allowedInputs must include role when role is declared/);
});

test("a caller must pass the contract's role as a literal", async () => {
  const root = await reviewRepository(roleContract(), { "intake.yml": roleCaller("reviews") });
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
    const root = await reviewRepository({
      allowedInputs: [],
      allowedSecrets: { CLAUDE_CODE_OAUTH_TOKEN: expression },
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
    const root = await reviewRepository({
      allowedInputs: [],
      allowedSecrets: {},
      allowedCallerPermissions,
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
  const root = await reviewRepository({
    allowedInputs: [],
    allowedSecrets: {},
    allowedCallerPermissions: { contents: "read" },
  });
  await assert.rejects(
    () => audit(root),
    /allowedCallerPermissions must include at least one write permission/,
  );
});

function minimumPermissionCaller(jobPermissions, { workflowPermissions = "read-all" } = {}) {
  return `${workflowPermissions === null ? "" : `permissions: ${workflowPermissions}\n`}jobs:
  gate:
${jobPermissions}    uses: ${REUSABLE_REFERENCE}
`;
}

async function minimumPermissionRepository(minimumCallerPermissions, caller, overrides) {
  return repository({
    contracts: {
      [pathOf(REUSABLE_REFERENCE)]: {
        allowedInputs: [],
        allowedSecrets: {},
        minimumCallerPermissions,
        ...overrides,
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
  const expected =
    'reusable workflow caller permissions.actions must grant at least "read"; the grant is "none"';
  for (const [label, minimum, granted] of [
    [
      "omitted scope",
      { "pull-requests": "read", actions: "read" },
      `    permissions:
      pull-requests: read
`,
    ],
    ["explicitly empty mapping", { actions: "read" }, "    permissions: {}\n"],
    [
      "an unrelated scope granted instead",
      { actions: "read" },
      `    permissions:
      contents: read
`,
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
        contracts: {
          [pathOf(REUSABLE_REFERENCE)]: { allowedInputs: [], allowedSecrets: {}, ...contract },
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
  assert.deepEqual(await auditRules(replaced), ["runner-target-contract"]);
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
    contracts: { [pathOf(SYNC_RUNNER_INPUT_REFERENCE)]: SYNC_RUNNER_INPUT_CONTRACT },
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
    contracts: { [pathOf(SYNC_RUNNER_INPUT_REFERENCE)]: SYNC_RUNNER_INPUT_CONTRACT },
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

test("committed policy limits the review resolver to its declared inputs and read permissions", async () => {
  const resolver = "melodic-software/ci-workflows/.github/workflows/pr-review-resolve-trigger.yml";
  const inputs = { "head-sha": "", "pr-number": "42", "require-checks-for-ready": "true" };
  const minimal = { actions: "read", "pull-requests": "read" };
  const auditCaller = async (permissions, extraInputs = {}) => {
    const root = await consumer({
      "on-pull-request-review.yml": `permissions: {}
jobs:
  resolve-review-trigger:
    permissions: ${JSON.stringify(permissions)}
    uses: ${resolver}@v1
    with: ${JSON.stringify({ ...inputs, ...extraInputs })}
`,
    });
    return auditRepository({ root });
  };

  const { allowedInputs } = BASE_POLICY.approvedReusableWorkflowContracts[resolver];
  assert.deepEqual(new Set(allowedInputs), new Set(Object.keys(inputs)));
  assert.deepEqual(await auditCaller(minimal), []);
  for (const [permissions, extraInputs, reason] of [
    [{ ...minimal, "pull-requests": "write" }, {}, /must not grant pull-requests: write/u],
    [{ actions: "read" }, {}, /permissions\.pull-requests must grant at least "read"/u],
    [minimal, { "extra-input": "nope" }, /inputs absent from its reviewed contract: extra-input/u],
  ]) {
    const findings = await auditCaller(permissions, extraInputs);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].rule, "runner-target-contract");
    assert.match(findings[0].message, reason);
  }
});

test("committed policy admits pr-automerge-version-bump callers with the key of one App and rejects drift", async () => {
  const reference =
    "melodic-software/ci-workflows/.github/workflows/pr-automerge-version-bump.yml@v1";
  const secret = (name) => `      ${name}: \${{ secrets.${name} }}\n`;
  const writes = "{ contents: write, issues: read, pull-requests: write }";
  const auditCaller = async ({ permissions = writes, inputs = "", secrets = "" }) =>
    auditRepository({
      root: await repository({
        workflows: {
          "pr-automerge-version-bump.yml": `permissions: {}
jobs:
  pr-automerge-version-bump:
    permissions: ${permissions}
    uses: ${reference}
    with:
      pr-number: "2505"
      app-slug: melodic-ai
${inputs}${secrets && `    secrets:\n${secrets}`}`,
        },
      }),
    });
  const melodic = secret("MELODIC_PRIVATE_KEY");
  const sync = secret("STANDARDS_SYNC_APP_CLIENT_ID") + secret("STANDARDS_SYNC_APP_PRIVATE_KEY");
  const environment = "      environment: standards-sync\n      permission-workflows: true\n";

  assert.deepEqual(await auditCaller({}), [], "a caller that is not migrated yet");
  assert.deepEqual(await auditCaller({ secrets: melodic }), []);
  assert.deepEqual(await auditCaller({ secrets: sync, inputs: environment }), []);

  for (const drift of [
    { secrets: melodic, inputs: "      extra-input: nope\n" },
    { secrets: secret("APP_TOKEN") },
    { secrets: melodic + sync },
    { secrets: melodic, permissions: "write-all" },
  ]) {
    const findings = await auditCaller(drift);
    assert.ok(
      findings.some(({ rule }) => rule === "runner-target-contract"),
      JSON.stringify(drift),
    );
  }
});
