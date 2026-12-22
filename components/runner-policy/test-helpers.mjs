import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { auditRepository } from "./runner-policy.mjs";

export const SHA = "0123456789abcdef0123456789abcdef01234567";
export const PRODUCTION_SHA = "99ac2f8c5b09dbb785d4eaf18465cbd96c30290c";
export const FLEET_CLAUDE_REVIEW_SHA = "4dbb0dfcc1fcbaf30e1a5573bf776af54e4e7e1a";
export const REPINE_LANE_SHA_V0_22_0 = "906ae7ef379ea4d2b8497f64475dce1d3d8715c4";
export const REPINE_LANE_SHA_V0_22_1 = "cd2f4e6d500e7923c0db521b4d10034d36331ed3";
export const REPINE_LANE_SHA_V0_22_2 = "5776760254f8b63cba44e896f51604cb755350d9";
export const REUSABLE_PATH = "melodic-software/ci-workflows/.github/workflows/osv-scanner.yml";
export const REUSABLE_REFERENCE = `${REUSABLE_PATH}@${SHA}`;
export const HOSTED_REUSABLE_REFERENCE = `melodic-software/ci-workflows/.github/workflows/osv-scanner.yml@${PRODUCTION_SHA}`;
export const SECRET_REUSABLE_REFERENCE = `melodic-software/ci-workflows/.github/workflows/claude-review.yml@${PRODUCTION_SHA}`;
export const FLEET_CLAUDE_REVIEW_REFERENCE = `melodic-software/ci-workflows/.github/workflows/claude-review.yml@${FLEET_CLAUDE_REVIEW_SHA}`;
export const SYNC_RUNNER_INPUT_SHA = "2223456789abcdef0123456789abcdef01234567";
export const SYNC_RUNNER_INPUT_REFERENCE = `melodic-software/ci-workflows/.github/workflows/standards-sync.yml@${SYNC_RUNNER_INPUT_SHA}`;
export const SYNC_RUNNER_INPUT_CONTRACT = {
  routing: "runner-input",
  runnerInput: "runner",
  allowedInputs: ["runner", "dry-run", "targets"],
  allowedSecrets: {
    "app-client-id": `\${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}`,
    "app-private-key": `\${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}`,
  },
};
export const FLEET_LABEL = "melodic-ubuntu-24.04-x64";
export const FLEET_REVIEW_LABEL = "melodic-review-ubuntu-24.04-x64";
export const HOSTED_WORKFLOW = "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps: []\n";
export const FLEET_WORKFLOW = `permissions: read-all\njobs:\n  test:\n    runs-on: ${FLEET_LABEL}\n    steps: []\n`;
export const CANONICAL_OBSERVER_SECRET_EXPRESSION = `\${{ secrets.CI_RUNNER_OBSERVER_PRIVATE_KEY }}`;
export const BASE_POLICY = JSON.parse(
  await readFile(new URL("./policy.json", import.meta.url), "utf8"),
);
export const pathOf = (reference) => reference.slice(0, reference.lastIndexOf("@"));
export const HISTORICAL_CONTRACTS = JSON.parse(
  await readFile(new URL("./fixtures/historical-contracts.json", import.meta.url), "utf8"),
).approvedReusableWorkflowContracts;
export const FIXTURE_SHAS = [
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
export const withFixtureShas = (contracts) =>
  Object.fromEntries(
    Object.entries(contracts).map(([key, contract]) => [
      key,
      Object.hasOwn(contract, "approvedShas")
        ? contract
        : { ...contract, approvedShas: FIXTURE_SHAS },
    ]),
  );
export const HOSTED_ONLY_POLICY = {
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

export const TEST_TODAY = "2026-11-08";
export const SWITCHOVER_UNTIL = "2026-12-08";

export function createTestHarness(test) {
  const temporaryRoots = [];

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

  function audit(root, options = {}) {
    return auditRepository({
      root,
      policyPath: path.join(root, "runner-policy-policy.json"),
      today: TEST_TODAY,
      ...options,
    });
  }

  async function consumerCarrying({
    body,
    visibility,
    selfHostedCi,
    filename = "caller.yml",
    exceptions = {},
    localRoutingGrants,
  }) {
    const root = await mkdtemp(path.join(tmpdir(), "workflow-caller-"));
    temporaryRoots.push(root);
    await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
    await writeFile(
      path.join(root, ".github", "runner-policy.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          repositoryOwner: "melodic-software",
          visibility,
          selfHostedCi,
          exceptions,
          ...(localRoutingGrants ? { localRoutingGrants } : {}),
        },
        null,
        2,
      )}\n`,
    );
    await writeFile(path.join(root, ".github", "workflows", filename), body);
    return root;
  }

  test.after(async () => {
    await Promise.all(temporaryRoots.map((root) => rm(root, { force: true, recursive: true })));
  });

  return { audit, consumerCarrying, repository, temporaryRoots };
}
