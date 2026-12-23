import assert from "node:assert/strict";
import test from "node:test";

import { auditRepository, ConfigurationError } from "./runner-policy.mjs";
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

test("a first-party reusable call matches its path contract at @main, @stable, or an approved commit SHA", async () => {
  for (const ref of ["main", "stable", SHA, SHA.toUpperCase()]) {
    const root = await repository({
      workflows: { "ci.yml": reusableCaller(`${REUSABLE_PATH}@${ref}`) },
    });
    assert.deepEqual(await audit(root), [], ref);
  }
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
    `the reusable workflow ref @${unlisted} is not an approved commit for ${REUSABLE_PATH}; use @main or @stable`,
  );
});

test("the live policy floats first-party ci-workflows contracts on @main with no approvedShas and refuses unlisted SHAs", async () => {
  for (const [reference, contract] of Object.entries(
    BASE_POLICY.approvedReusableWorkflowContracts,
  )) {
    assert.equal(
      Object.hasOwn(contract, "approvedShas"),
      false,
      `${reference} should not retain lingering migration-only approvedShas`,
    );
  }
  const workflow = "melodic-software/ci-workflows/.github/workflows/pr-audit-workflows.yml";
  const caller = (ref) =>
    `permissions:\n  contents: read\njobs:\n  audit:\n    uses: ${workflow}@${ref}\n`;
  for (const [ref, expected] of [
    ["main", []],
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

test("the live run-checks contract admits detect-changes and options-json and rejects retired comment-lint input", async () => {
  const validRoot = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: BASE_POLICY.approvedReusableWorkflowContracts,
    },
    workflows: {
      "ci.yml": `permissions:\n  contents: read\n  pull-requests: read\njobs:\n  checks:\n    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@main\n    with:\n      detect-changes: '{"workflows":"true"}'\n      options-json: '{"comment-lint":false,"managed-files-guard":true,"zizmor":true}'\n`,
    },
  });
  assert.deepEqual(await audit(validRoot), []);

  const legacyRoot = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: BASE_POLICY.approvedReusableWorkflowContracts,
    },
    workflows: {
      "ci.yml": `permissions:\n  contents: read\n  pull-requests: read\njobs:\n  checks:\n    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@main\n    with:\n      comment-lint: false\n`,
    },
  });
  assert.deepEqual(
    (await audit(legacyRoot)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("live pr-audit-workflows and run-checks contracts accept new schema/lockfile and managed-files/zizmor inputs", async () => {
  const auditWorkflowsRoot = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: BASE_POLICY.approvedReusableWorkflowContracts,
    },
    workflows: {
      "ci.yml": `permissions:\n  contents: read\njobs:\n  audit:\n    uses: melodic-software/ci-workflows/.github/workflows/pr-audit-workflows.yml@main\n    with:\n      validate-workflow-schemas: true\n      require-lockfile: true\n`,
    },
  });
  assert.deepEqual(await audit(auditWorkflowsRoot), []);

  const runChecksRoot = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: BASE_POLICY.approvedReusableWorkflowContracts,
    },
    workflows: {
      "ci.yml": `permissions:\n  contents: read\n  pull-requests: read\njobs:\n  checks:\n    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@main\n    with:\n      run-managed-files-guard: true\n      run-zizmor: true\n`,
    },
  });
  assert.deepEqual(await audit(runChecksRoot), []);
});

test("a reusable call at a tag or another branch is not approved", async () => {
  for (const ref of ["v1.2.3", "some-branch"]) {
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
      `the reusable workflow ref @${ref} is not approved; use @main, @stable, or an approved full commit SHA`,
    );
  }
});

test("a third-party reusable call must pin an approved commit SHA, never @main", async () => {
  const thirdParty = "other-owner/workflows/.github/workflows/scan.yml";
  const policyOverrides = {
    approvedReusableWorkflowContracts: {
      [thirdParty]: {
        allowedInputs: [],
        allowedSecrets: {},
        approvedShas: [SHA],
      },
    },
  };
  const pinned = await repository({
    policyOverrides,
    workflows: { "ci.yml": reusableCaller(`${thirdParty}@${SHA}`) },
  });
  assert.deepEqual(await audit(pinned), []);
  const floating = await repository({
    policyOverrides,
    workflows: { "ci.yml": reusableCaller(`${thirdParty}@main`) },
  });
  assert.deepEqual(
    (await audit(floating)).map(({ message }) => message),
    ["the reusable workflow ref @main is not approved; use an approved full commit SHA"],
  );
});

test("only ci-workflows reusables float on @main; another melodic-software repository must pin an approved SHA", async () => {
  const otherRepo = "melodic-software/other-repo/.github/workflows/scan.yml";
  const policyOverrides = {
    approvedReusableWorkflowContracts: {
      [otherRepo]: {
        allowedInputs: [],
        allowedSecrets: {},
        approvedShas: [SHA],
      },
    },
  };
  const pinned = await repository({
    policyOverrides,
    workflows: { "ci.yml": reusableCaller(`${otherRepo}@${SHA}`) },
  });
  assert.deepEqual(await audit(pinned), []);
  const floating = await repository({
    policyOverrides,
    workflows: { "ci.yml": reusableCaller(`${otherRepo}@main`) },
  });
  assert.deepEqual(
    (await audit(floating)).map(({ message }) => message),
    ["the reusable workflow ref @main is not approved; use an approved full commit SHA"],
  );
});

test("a policy contract key carrying an @ref is rejected", async () => {
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [`${REUSABLE_PATH}@${SHA}`]: {
          allowedInputs: [],
          allowedSecrets: {},
        },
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
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(REUSABLE_REFERENCE)]: { allowedInputs: [], allowedSecrets: {} },
          [pathOf(SECRET_REUSABLE_REFERENCE)]: HISTORICAL_CONTRACTS[SECRET_REUSABLE_REFERENCE],
        },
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
