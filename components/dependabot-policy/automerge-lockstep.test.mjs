import assert from "node:assert/strict";
import test from "node:test";

import {
  checkLockstep,
  extractPublisherAllowlist,
  LockstepError,
  requireContract,
} from "./automerge-lockstep.mjs";

const CONTRACT_KEY = "melodic-software/ci-workflows/.github/workflows/pr-automerge-dependabot.yml";

const policy = (tiers) => ({
  autoMerge: {
    publishers: Object.fromEntries(
      Object.entries(tiers).map(([publisher, tier]) => [
        publisher,
        { tier, reviewed: "2026-10-08", basis: "test" },
      ]),
    ),
  },
});
const POLICY = policy({ "actions/*": "auto", "github/*": "auto", "anthropics/*": "auto" });

const workflow = (list) => `on:
  workflow_call:
    inputs:
      package-auto-merge:
        type: boolean
        default: true
${
  list === undefined
    ? ""
    : `      publisher-allowlist:
        type: string
        default: '${list}'
`
}jobs:
  enable-auto-merge:
    steps:
      - name: Gate and arm auto-merge
        env:
          PUBLISHER_ALLOWLIST: \${{ inputs.publisher-allowlist }}
`;
const MATCHING = workflow('["actions/*","github/*","anthropics/*"]');

const assertThrowsLockstep = (fn, pattern) =>
  assert.throws(fn, (error) => error instanceof LockstepError && pattern.test(error.message));

test("a reusable whose publisher-allowlist default equals the policy passes", () => {
  assert.doesNotThrow(() => checkLockstep(POLICY, MATCHING));
  assert.deepEqual(extractPublisherAllowlist(MATCHING), ["actions/*", "github/*", "anthropics/*"]);
});

test("an entry added to the reusable is drift", () => {
  assertThrowsLockstep(
    () => checkLockstep(POLICY, workflow('["actions/*","github/*","anthropics/*","docker/*"]')),
    /^drift: .*docker\/\*.* != policy\.json/u,
  );
});

test("an entry removed from the reusable is drift", () => {
  assertThrowsLockstep(
    () => checkLockstep(POLICY, workflow('["actions/*","github/*"]')),
    /^drift: /u,
  );
});

test("a review-tier publisher absent from the reusable passes", () => {
  const withReview = policy({
    "actions/*": "auto",
    "oven-sh/*": "review",
    "github/*": "auto",
    "anthropics/*": "auto",
  });
  assert.doesNotThrow(() => checkLockstep(withReview, MATCHING));
});

test("an auto-tier publisher missing from the reusable is drift", () => {
  const withExtraAuto = policy({
    "actions/*": "auto",
    "github/*": "auto",
    "anthropics/*": "auto",
    "docker/*": "auto",
  });
  assertThrowsLockstep(() => checkLockstep(withExtraAuto, MATCHING), /^drift: .*docker\/\*/u);
});

test("a reusable entry the policy holds as review is drift", () => {
  const dockerReview = policy({
    "actions/*": "auto",
    "github/*": "auto",
    "anthropics/*": "auto",
    "docker/*": "review",
  });
  assertThrowsLockstep(
    () =>
      checkLockstep(dockerReview, workflow('["actions/*","github/*","anthropics/*","docker/*"]')),
    /^drift: /u,
  );
});

test("a reordered list is drift, since the copies stay identical", () => {
  assertThrowsLockstep(
    () => checkLockstep(POLICY, workflow('["github/*","actions/*","anthropics/*"]')),
    /^drift: /u,
  );
});

test("a workflow with no publisher-allowlist input fails", () => {
  assertThrowsLockstep(() => extractPublisherAllowlist(workflow()), /expected a string/u);
});

test("a publisher-allowlist input without a string default fails", () => {
  const noDefault = workflow("[]").replace("default: '[]'", "description: none");
  assertThrowsLockstep(() => extractPublisherAllowlist(noDefault), /expected a string/u);
});

test("malformed YAML fails as drift, not a crash", () => {
  assertThrowsLockstep(
    () => extractPublisherAllowlist("jobs: [unclosed\n  - : :"),
    /not valid YAML/u,
  );
});

test("a publisher-allowlist default that is not JSON fails", () => {
  assertThrowsLockstep(() => extractPublisherAllowlist(workflow("actions/*")), /not valid JSON/u);
});

test("the reusable's path-keyed runner-policy contract satisfies the check", () => {
  const runnerPolicy = { approvedReusableWorkflowContracts: { [CONTRACT_KEY]: {} } };
  assert.doesNotThrow(() => requireContract(runnerPolicy));
});

test("no contract for the reusable fails, even with another reusable's contract present", () => {
  const runnerPolicy = {
    approvedReusableWorkflowContracts: {
      "melodic-software/ci-workflows/.github/workflows/run-checks.yml": {},
    },
  };
  assertThrowsLockstep(() => requireContract(runnerPolicy), /found none/u);
});

test("a path@SHA key no longer counts as the reusable's contract", () => {
  const runnerPolicy = {
    approvedReusableWorkflowContracts: { [`${CONTRACT_KEY}@${"a".repeat(40)}`]: {} },
  };
  assertThrowsLockstep(() => requireContract(runnerPolicy), /found none/u);
});
