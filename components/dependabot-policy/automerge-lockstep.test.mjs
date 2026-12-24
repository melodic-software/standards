import assert from "node:assert/strict";
import test from "node:test";

import {
  checkLockstep,
  extractPublisherAllowlist,
  LockstepError,
  readReusable,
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
const V3_SSOT_POLICY = { schemaVersion: 3, autoMerge: {} };

const workflow = (list, { ssotAction = "$/.github/actions/automerge-dependabot" } = {}) => `on:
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
${ssotAction ? `        uses: ${ssotAction}\n` : "        run: echo noop\n"}        env:
          PUBLISHER_ALLOWLIST: \${{ inputs.publisher-allowlist }}
`;
const LEGACY_MATCHING = workflow('["actions/*","github/*","anthropics/*"]');

const assertThrowsLockstep = (fn, pattern) =>
  assert.throws(fn, (error) => error instanceof LockstepError && pattern.test(error.message));

test("a reusable with empty publisher-allowlist default delegating to automerge-dependabot passes as SSOT", () => {
  for (const actionRef of [
    "$/.github/actions/automerge-dependabot",
    "./.github/actions/automerge-dependabot",
  ]) {
    const ssot = workflow("", { ssotAction: actionRef });
    assert.equal(extractPublisherAllowlist(ssot), null);
    assert.equal(checkLockstep(V3_SSOT_POLICY, ssot), "ssot");
    assert.equal(checkLockstep(POLICY, ssot), "ssot");
  }
});

test("a reusable omitting publisher-allowlist input while delegating to automerge-dependabot passes as SSOT", () => {
  const ssot = workflow(undefined);
  assert.equal(extractPublisherAllowlist(ssot), null);
  assert.equal(checkLockstep(V3_SSOT_POLICY, ssot), "ssot");
});

test("a reusable omitting static allowlist without delegating to SSOT policy fails closed", () => {
  assertThrowsLockstep(
    () => checkLockstep(V3_SSOT_POLICY, workflow("", { ssotAction: false })),
    /does not delegate/u,
  );
  assertThrowsLockstep(
    () => checkLockstep(V3_SSOT_POLICY, workflow(undefined, { ssotAction: false })),
    /does not delegate/u,
  );
  const commentedOnly = `# reads components/dependabot-policy/policy.json\n${workflow("", { ssotAction: false })}`;
  assertThrowsLockstep(() => checkLockstep(V3_SSOT_POLICY, commentedOnly), /does not delegate/u);
  const suffixSpoof = workflow("", { ssotAction: "$/.github/actions/automerge-dependabot-spoof" });
  assertThrowsLockstep(() => checkLockstep(V3_SSOT_POLICY, suffixSpoof), /does not delegate/u);
});

test("a legacy reusable whose publisher-allowlist default equals policy.json autoMerge.publishers passes", () => {
  assert.equal(checkLockstep(POLICY, LEGACY_MATCHING), "legacy-allowlist");
  assert.deepEqual(extractPublisherAllowlist(LEGACY_MATCHING), [
    "actions/*",
    "github/*",
    "anthropics/*",
  ]);
});

test("a hardcoded publisher-allowlist fails when policy.json has no legacy publishers table", () => {
  assertThrowsLockstep(
    () => checkLockstep(V3_SSOT_POLICY, LEGACY_MATCHING),
    /still hardcodes publisher-allowlist default/u,
  );
});

test("an entry added to a legacy publisher-allowlist default is drift", () => {
  assertThrowsLockstep(
    () => checkLockstep(POLICY, workflow('["actions/*","github/*","anthropics/*","docker/*"]')),
    /^drift: .*docker\/\*.* != policy\.json/u,
  );
});

test("an entry removed from a legacy publisher-allowlist default is drift", () => {
  assertThrowsLockstep(
    () => checkLockstep(POLICY, workflow('["actions/*","github/*"]')),
    /^drift: /u,
  );
});

test("a review-tier publisher absent from a legacy reusable passes", () => {
  const withReview = policy({
    "actions/*": "auto",
    "oven-sh/*": "review",
    "github/*": "auto",
    "anthropics/*": "auto",
  });
  assert.equal(checkLockstep(withReview, LEGACY_MATCHING), "legacy-allowlist");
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

test("a refused read of the reusable is sent once and names its fix", async () => {
  for (const status of [401, 403]) {
    const requests = [];
    const transport = {
      fetchImpl: async (url) => {
        requests.push(url);
        return new Response("", { status });
      },
      wait: async () => {},
    };
    await assert.rejects(readReusable(transport), new RegExp(`HTTP ${status}.*Fix: `, "u"));
    assert.deepEqual(requests, [
      "https://api.github.com/repos/melodic-software/ci-workflows/contents/.github/workflows/pr-automerge-dependabot.yml?ref=main",
    ]);
  }
});

test("a rate limit on the reusable is waited out for as long as Retry-After asks", async () => {
  const responses = [
    new Response("", { status: 429, headers: { "retry-after": "7" } }),
    new Response("content"),
  ];
  const waits = [];
  const transport = {
    fetchImpl: async () => responses.shift(),
    wait: async (ms) => waits.push(ms),
  };
  assert.equal(await readReusable(transport), "content");
  assert.deepEqual(waits, [7000]);
});
