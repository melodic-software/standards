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
export const SECRET_REUSABLE_REFERENCE = `melodic-software/ci-workflows/.github/workflows/claude-review.yml@${PRODUCTION_SHA}`;
export const FLEET_CLAUDE_REVIEW_REFERENCE = `melodic-software/ci-workflows/.github/workflows/claude-review.yml@${FLEET_CLAUDE_REVIEW_SHA}`;
export const SYNC_RUNNER_INPUT_SHA = "2223456789abcdef0123456789abcdef01234567";
export const SYNC_RUNNER_INPUT_REFERENCE = `melodic-software/ci-workflows/.github/workflows/standards-sync.yml@${SYNC_RUNNER_INPUT_SHA}`;
export const SYNC_RUNNER_INPUT_CONTRACT = {
  allowedInputs: ["dry-run", "targets"],
  allowedSecrets: {
    "app-client-id": `\${{ secrets.STANDARDS_SYNC_APP_CLIENT_ID }}`,
    "app-private-key": `\${{ secrets.STANDARDS_SYNC_APP_PRIVATE_KEY }}`,
  },
};
export const HOSTED_WORKFLOW = "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps: []\n";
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
export const TEST_TODAY = "2026-11-08";
export const SWITCHOVER_UNTIL = "2026-12-08";

export function createTestHarness(test) {
  const temporaryRoots = [];

  /**
   * A repository holding these files, for an audit against the committed policy.
   * Each name is relative to the workflow folder.
   */
  async function consumer(workflows = {}, actionsLock) {
    const root = await mkdtemp(path.join(tmpdir(), "runner-policy-"));
    temporaryRoots.push(root);
    const directory = path.join(root, ".github", "workflows");
    await mkdir(directory, { recursive: true });
    for (const [name, source] of Object.entries(workflows)) {
      const file = path.join(directory, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, source);
    }
    if (actionsLock !== undefined) {
      await writeFile(path.join(directory, "actions.lock"), actionsLock);
    }
    return root;
  }

  /** The same repository beside a policy whose contracts the test chooses. */
  async function repository({ policyOverrides = {}, workflows, actionsLock } = {}) {
    const root = await consumer(workflows, actionsLock);
    const { approvedReusableWorkflowContracts, ...overrides } = policyOverrides;
    const policy = {
      ...BASE_POLICY,
      ...overrides,
      approvedReusableWorkflowContracts: approvedReusableWorkflowContracts
        ? withFixtureShas(approvedReusableWorkflowContracts)
        : {
            [pathOf(REUSABLE_REFERENCE)]: {
              allowedInputs: [],
              allowedSecrets: {},
              approvedShas: [SHA],
            },
          },
    };
    await writeFile(
      path.join(root, "runner-policy-policy.json"),
      `${JSON.stringify(policy, null, 2)}\n`,
    );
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

  test.after(async () => {
    await Promise.all(temporaryRoots.map((root) => rm(root, { force: true, recursive: true })));
  });

  return { audit, consumer, repository };
}
