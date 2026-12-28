import assert from "node:assert/strict";
import test from "node:test";

import { auditRepository, ConfigurationError } from "./runner-policy.mjs";
import { MAIN_FLOAT_PREFIX } from "./slices/constants.mjs";
import {
  BASE_POLICY,
  createTestHarness,
  HISTORICAL_CONTRACTS,
  pathOf,
  REUSABLE_PATH,
  REUSABLE_REFERENCE,
  SECRET_REUSABLE_REFERENCE,
  SHA,
} from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

function reusableCaller(uses) {
  return `jobs:\n  scan:\n    uses: ${uses}\n`;
}

test("a first-party reusable call matches its path contract at @v1 or an approved commit SHA and rejects @main", async () => {
  for (const ref of ["v1", SHA, SHA.toUpperCase()]) {
    const root = await repository({
      workflows: { "ci.yml": reusableCaller(`${REUSABLE_PATH}@${ref}`) },
    });
    assert.deepEqual(await audit(root), [], ref);
  }
  const mainRoot = await repository({
    workflows: { "ci.yml": reusableCaller(`${REUSABLE_PATH}@main`) },
  });
  assert.deepEqual(
    (await audit(mainRoot)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("a full commit SHA the contract does not list is refused", async () => {
  const unlisted = "fedcba9876543210fedcba9876543210fedcba98";
  const root = await repository({
    workflows: { "ci.yml": reusableCaller(`${REUSABLE_PATH}@${unlisted}`) },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["runner-target-contract"],
  );
  assert.equal(
    findings[0].message,
    `the reusable workflow ref @${unlisted} is not an approved commit for ${REUSABLE_PATH}; use @v1`,
  );
});

test("the live policy floats first-party ci-workflows contracts on @v1 only with no approvedShas and refuses @main and unlisted SHAs", async () => {
  const firstParty = Object.entries(BASE_POLICY.approvedReusableWorkflowContracts).filter(
    ([reference]) => reference.startsWith(MAIN_FLOAT_PREFIX),
  );
  assert.notEqual(firstParty.length, 0);
  for (const [reference, contract] of firstParty) {
    assert.equal(
      Object.hasOwn(contract, "approvedShas"),
      false,
      `${reference} should not retain lingering migration-only approvedShas`,
    );
  }
  const workflow = "melodic-software/ci-workflows/.github/workflows/pr-scan-dependencies.yml";
  const caller = (ref) =>
    `permissions:\n  contents: read\njobs:\n  scan:\n    uses: ${workflow}@${ref}\n`;
  for (const [ref, expected] of [
    ["v1", []],
    ["main", ["runner-target-contract"]],
    [SHA, ["runner-target-contract"]],
  ]) {
    const root = await repository({
      workflows: { "ci.yml": caller(ref) },
    });
    assert.deepEqual(
      (
        await auditRepository({
          root,
        })
      ).map(({ rule }) => rule),
      expected,
      ref,
    );
  }
});

async function auditLive(workflow) {
  const root = await repository({
    contracts: BASE_POLICY.approvedReusableWorkflowContracts,
    workflows: { "ci.yml": workflow },
  });
  return audit(root);
}

const runChecksCaller = (inputLines) => `permissions:
  contents: read
  pull-requests: read
jobs:
  checks:
    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1
    with:
${inputLines}`;

test("the live run-checks contract admits detect-changes and options-json and rejects retired comment-lint input", async () => {
  const valid = runChecksCaller(`      detect-changes: '{"workflows":"true"}'
      options-json: '{"comment-lint":false,"managed-files-guard":true,"zizmor":true}'
`);
  assert.deepEqual(await auditLive(valid), []);

  const legacy = runChecksCaller("      comment-lint: false\n");
  assert.deepEqual(
    (await auditLive(legacy)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("the live run-checks contract accepts the managed-files input", async () => {
  const runChecks = runChecksCaller(`      run-managed-files-guard: true
`);
  assert.deepEqual(await auditLive(runChecks), []);
});

test("a reusable call at another tag or branch is not approved", async () => {
  for (const ref of ["main", "v1.2.3", "v2", "some-branch", "stable"]) {
    const root = await repository({
      workflows: { "ci.yml": reusableCaller(`${REUSABLE_PATH}@${ref}`) },
    });
    const findings = await audit(root);
    assert.deepEqual(
      findings.map(({ rule }) => rule),
      ["runner-target-contract"],
      ref,
    );
    assert.equal(
      findings[0].message,
      `the reusable workflow ref @${ref} is not approved; use @v1 or an approved full commit SHA`,
    );
  }
});

async function assertRequiresApprovedSha(workflowPath) {
  const contracts = {
    [workflowPath]: { allowedInputs: [], allowedSecrets: {}, approvedShas: [SHA] },
  };
  const pinned = await repository({
    contracts,
    workflows: { "ci.yml": reusableCaller(`${workflowPath}@${SHA}`) },
  });
  assert.deepEqual(await audit(pinned), []);
  for (const ref of ["main", "v1"]) {
    const floating = await repository({
      contracts,
      workflows: { "ci.yml": reusableCaller(`${workflowPath}@${ref}`) },
    });
    assert.deepEqual(
      (await audit(floating)).map(({ message }) => message),
      [`the reusable workflow ref @${ref} is not approved; use an approved full commit SHA`],
    );
  }
}

test("a third-party reusable call must pin an approved commit SHA, never @main or @v1", async () => {
  await assertRequiresApprovedSha("other-owner/workflows/.github/workflows/scan.yml");
});

test("only ci-workflows reusables float on @v1; another melodic-software repository must pin an approved SHA", async () => {
  await assertRequiresApprovedSha("melodic-software/other-repo/.github/workflows/scan.yml");
});

test("a policy contract key carrying an @ref is rejected", async () => {
  const root = await repository({
    contracts: {
      [`${REUSABLE_PATH}@${SHA}`]: {
        allowedInputs: [],
        allowedSecrets: {},
      },
    },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message.startsWith(`policy.approvedReusableWorkflowContracts.${REUSABLE_PATH}@${SHA}`),
  );
});

test("a reusable path without a contract is refused, and both fixes the finding names clear it", async () => {
  const unreviewed = "other-owner/workflows/.github/workflows/scan.yml";
  const workflows = { "ci.yml": reusableCaller(`${unreviewed}@${SHA}`) };
  assert.deepEqual(
    (await audit(await repository({ workflows }))).map(({ rule, message }) => ({ rule, message })),
    [
      {
        rule: "runner-target-contract",
        message:
          "the reusable workflow path has no reviewed contract. Fix: call a workflow listed under approvedReusableWorkflowContracts in components/runner-policy/policy.json of melodic-software/standards, or have standards review this one and add its contract there. Not a fix: copying its steps into this repository, or pinning another commit",
      },
    ],
  );
  const callsReviewed = await repository({
    workflows: { "ci.yml": reusableCaller(`${REUSABLE_PATH}@v1`) },
  });
  assert.deepEqual(await audit(callsReviewed), []);
  const contractAdded = await repository({
    contracts: { [unreviewed]: { allowedInputs: [], allowedSecrets: {}, approvedShas: [SHA] } },
    workflows,
  });
  assert.deepEqual(await audit(contractAdded), []);
});

test("a reusable call without an @ref is refused, and the ref the finding names clears it", async () => {
  const thirdParty = "other-owner/workflows/.github/workflows/scan.yml";
  const contracts = {
    [REUSABLE_PATH]: { allowedInputs: [], allowedSecrets: {} },
    [thirdParty]: { allowedInputs: [], allowedSecrets: {}, approvedShas: [SHA] },
  };
  for (const [path, ref] of [
    [REUSABLE_PATH, "v1"],
    [thirdParty, SHA],
  ]) {
    const missing = await repository({
      contracts,
      workflows: { "ci.yml": reusableCaller(path) },
    });
    assert.deepEqual(
      (await audit(missing)).map(({ rule, message }) => ({ rule, message })),
      [
        {
          rule: "runner-target-contract",
          message:
            "the reusable workflow call has no @ref. Fix: add @v1 to a melodic-software/ci-workflows/ workflow, or add a commit SHA from the approvedShas of its contract to any other. Not a fix: copying its steps into this repository",
        },
      ],
      path,
    );
    const fixed = await repository({
      contracts,
      workflows: { "ci.yml": reusableCaller(`${path}@${ref}`) },
    });
    assert.deepEqual(await audit(fixed), [], path);
  }
});

test("a call outside its reviewed contract is refused", async () => {
  const secret = "secrets:\n      CLAUDE_CODE_OAUTH_TOKEN:";
  const oauthToken = `\${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`;
  for (const [uses, body, expected] of [
    [`attacker/unreviewed/.github/workflows/arbitrary.yml@${SHA}`, "", /no reviewed contract/],
    [REUSABLE_REFERENCE, "with:\n      machine: ubuntu-24.04", /absent from its .*: machine/],
    [REUSABLE_REFERENCE, "secrets: inherit", /secrets: inherit/],
    [
      REUSABLE_REFERENCE,
      `secrets:\n      unexpected: \${{ secrets.UNRELATED }}`,
      /unapproved properties: unexpected/,
    ],
    [SECRET_REUSABLE_REFERENCE, "", /must be exactly/],
    [SECRET_REUSABLE_REFERENCE, `${secret} \${{ secrets.UNRELATED }}`, /must be exactly/],
    [
      SECRET_REUSABLE_REFERENCE,
      `with:\n      skip-actors: dependabot[bot]\n      prompt: x\n    ${secret} ${oauthToken}`,
      /absent from its .*: prompt/,
    ],
    [
      SECRET_REUSABLE_REFERENCE,
      `with:\n      skip-actors: dependabot[bot]\n    ${secret} ${oauthToken}`,
      undefined,
    ],
  ]) {
    const root = await repository({
      contracts: {
        [pathOf(REUSABLE_REFERENCE)]: { allowedInputs: [], allowedSecrets: {} },
        [pathOf(SECRET_REUSABLE_REFERENCE)]: HISTORICAL_CONTRACTS[SECRET_REUSABLE_REFERENCE],
      },
      workflows: { "ci.yml": `jobs:\n  call:\n    uses: ${uses}\n    ${body}\n` },
    });
    const findings = await audit(root);
    assert.deepEqual(
      findings.map(({ rule }) => rule),
      expected ? ["runner-target-contract"] : [],
      `${uses} ${body}`,
    );
    if (expected) {
      assert.match(findings[0].message, expected);
    }
  }
});
