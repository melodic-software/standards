import assert from "node:assert/strict";
import test from "node:test";

import { LineCounter, parseDocument } from "yaml";

import { checkCiStatusNeeds } from "./ci-status-needs.mjs";

const AGGREGATE = `    steps:
      - run: echo "\${{ toJSON(needs) }}"
`;

function lint(jobs, options = {}) {
  const lineCounter = new LineCounter();
  const document = parseDocument(`jobs:\n${jobs}`, { lineCounter });
  const jobsNode = document.contents.get("jobs", true);
  return checkCiStatusNeeds({ file: "gate.yml", jobsNode, lineCounter, ...options });
}

const rules = (findings) => findings.map(({ rule, line }) => [rule, line]);

const acceptsCondition = (condition) => {
  const findings = lint(`  build: {}
  ci-status:
    if: ${JSON.stringify(condition)}
    needs: build
${AGGREGATE}`);
  assert.deepEqual(
    findings.filter(({ rule }) => rule !== "gate-ci-status-if"),
    [],
  );
  return findings.length === 0;
};

test("the gate condition accepts always() and a negated cancelled()", () => {
  for (const condition of [
    "always()",
    `\${{ always() }}`,
    "!cancelled()",
    "! cancelled ( )",
    "!( cancelled() )",
    "! ( ! ( ! cancelled() ) )",
    "!!always()",
    "( always() ) && github.event_name != 'push'",
    "success() || !cancelled()",
  ]) {
    assert.equal(acceptsCondition(condition), true, condition);
  }
});

test("the gate condition refuses a check that a cancelled or failed run skips", () => {
  for (const condition of [
    "",
    "success()",
    "cancelled()",
    "!always()",
    "!( always() )",
    "!!cancelled()",
    "! ( ! cancelled() )",
    "!contains( cancelled() )",
    "!contains ( cancelled() )",
    "'always()'",
    "!'cancelled()'",
  ]) {
    assert.equal(acceptsCondition(condition), false, condition);
  }
});

test("a negation outside a function call does not reach its argument", () => {
  assert.equal(acceptsCondition("!format( always() )"), true);
  assert.equal(acceptsCondition("!format( ( always() ) )"), true);
});

test("needs must be a job ID or a list of job IDs", () => {
  const gate = (needs) => `  build: {}
  ci-status:
    if: always()
    needs: ${needs}
${AGGREGATE}`;
  for (const needs of ["{ build: true }", "[build, '']", "[[build]]"]) {
    assert.deepEqual(rules(lint(gate(needs))), [["gate-ci-status-needs-invalid", 5]], needs);
  }
  assert.deepEqual(rules(lint(gate("[build, ci-status]"))), [["gate-ci-status-needs-unknown", 5]]);
});

test("a gate without needs reports each sibling at the job itself", () => {
  const findings = lint(`  build: {}
  test: {}
  ci-status:
    if: always()
${AGGREGATE}`);
  assert.deepEqual(rules(findings), [
    ["gate-ci-status-needs-missing", 4],
    ["gate-ci-status-needs-missing", 4],
  ]);
});

test("an advisory job must exist and stay out of needs", () => {
  const findings = lint(
    `  build: {}
  ci-status:
    if: always()
    needs: build
${AGGREGATE}`,
    { advisoryJobs: [{ jobId: "gone" }, { jobId: "build" }] },
  );
  assert.deepEqual(
    findings.map(({ message }) => message),
    [
      "advisory job exemption `gone` does not exist in `gate.yml`",
      "advisory job exemption `build` is already listed in `ci-status.needs`",
    ],
  );
});

test("the aggregation finding names the results that are missing only when some are read", () => {
  const gate = (run) => `  build: {}
  test: {}
  ci-status:
    if: always()
    needs: [build, test]
    steps:
      - run: ${run}
`;
  const [none] = lint(gate("exit 0"));
  assert.doesNotMatch(none.message, /missing explicit/u);
  const [some] = lint(gate(`echo \${{ needs.build.result }}`));
  assert.match(some.message, /missing explicit result aggregation for: `test`/u);
  assert.deepEqual(rules([none, some]), [
    ["gate-ci-status-aggregation", 4],
    ["gate-ci-status-aggregation", 4],
  ]);
});

test("a workflow without a gate job has nothing to check", () => {
  assert.deepEqual(lint("  build: {}\n"), []);
  assert.deepEqual(lint("  ci-status: text\n"), []);
  assert.deepEqual(checkCiStatusNeeds({ file: "gate.yml", jobsNode: undefined }), []);
});
