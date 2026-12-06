import assert from "node:assert/strict";
import test from "node:test";

import { ConfigurationError } from "./runner-policy.mjs";
import {
  CLAUDE_REVIEW_PATH,
  createTestHarness,
  FLEET_CLAUDE_REVIEW_REFERENCE,
  FLEET_LABEL,
  HOSTED_WORKFLOW,
  pathOf,
  REUSABLE_REFERENCE,
  SWITCHOVER_UNTIL,
  SYNC_RUNNER_INPUT_CONTRACT,
  SYNC_RUNNER_INPUT_REFERENCE,
} from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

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
