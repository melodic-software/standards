import assert from "node:assert/strict";
import test from "node:test";

import { isMap, LineCounter, parseDocument } from "yaml";

import { loadVocabulary } from "./naming-lint.mjs";
import { checkWorkflowsSwitch, requiredTerms } from "./workflows-switch.mjs";

const SWITCH = "vars.WORKFLOWS_DISABLED != 'true'";

function jobsWithoutSwitch(jobs, triggers = ["pull_request"]) {
  const lineCounter = new LineCounter();
  const document = parseDocument(`jobs:\n${jobs}`, { lineCounter });
  const jobsNode = document.contents.get("jobs", true);
  assert.ok(isMap(jobsNode));
  return checkWorkflowsSwitch({
    file: ".github/workflows/x.yml",
    jobsNode,
    triggerInfo: { ok: true, triggers },
    lineCounter,
  }).map(({ message }) => /job `([^`]+)`/u.exec(message)[1]);
}

const job = (id, { condition, needs, uses } = {}) =>
  [
    `  ${id}:`,
    needs ? `    needs: [${needs.join(", ")}]` : undefined,
    condition ? `    if: ${JSON.stringify(condition)}` : undefined,
    uses ? `    uses: ${uses}` : "    runs-on: ubuntu-slim",
  ]
    .filter((line) => line !== undefined)
    .concat("")
    .join("\n");

test("a job that starts by itself needs the switch", () => {
  assert.deepEqual(jobsWithoutSwitch(job("build")), ["build"]);
  assert.deepEqual(jobsWithoutSwitch(job("build", { condition: SWITCH })), []);
  assert.deepEqual(jobsWithoutSwitch(job("build", { condition: `\${{ ${SWITCH} }}` })), []);
});

test("a workflow that only a person or another workflow starts is left alone", () => {
  assert.deepEqual(jobsWithoutSwitch(job("deploy"), ["workflow_dispatch"]), []);
  assert.deepEqual(jobsWithoutSwitch(job("deploy"), ["workflow_call"]), []);
  assert.deepEqual(jobsWithoutSwitch(job("deploy"), ["schedule", "workflow_dispatch"]), ["deploy"]);
});

test("the switch counts only where it can stop the job", () => {
  const conditions = {
    [`github.ref == 'refs/heads/main' && ${SWITCH}`]: [],
    [`(github.event_name == 'push' || inputs.force) && ${SWITCH}`]: [],
    [`(${SWITCH} && github.ref == 'a')`]: [],
    [`github.event_name == 'workflow_dispatch' || ${SWITCH}`]: ["build"],
    [`!(${SWITCH})`]: ["build"],
    "vars.WORKFLOWS_DISABLED == 'true'": ["build"],
    [`contains('${SWITCH.replaceAll("'", "")}', 'x')`]: ["build"],
  };
  for (const [condition, expected] of Object.entries(conditions)) {
    assert.deepEqual(jobsWithoutSwitch(job("build", { condition })), expected, condition);
  }
});

test("a skip passes to jobs that need the skipped job, unless a status function stops it", () => {
  const first = job("first", { condition: SWITCH });
  assert.deepEqual(jobsWithoutSwitch(first + job("next", { needs: ["first"] })), []);
  assert.deepEqual(
    jobsWithoutSwitch(
      first + job("next", { needs: ["first"] }) + job("last", { needs: ["next"], condition: "x" }),
    ),
    [],
  );
  assert.deepEqual(
    jobsWithoutSwitch(first + job("next", { needs: ["first"], condition: "!cancelled()" })),
    ["next"],
  );
  const conditions = {
    "success()": [],
    "success() && github.ref == 'refs/heads/main'": [],
    "!success()": ["next"],
    "success() || failure()": ["next"],
  };
  for (const [condition, expected] of Object.entries(conditions)) {
    const next = job("next", { needs: ["first"], condition });
    assert.deepEqual(jobsWithoutSwitch(first + next), expected, condition);
  }
});

test("a long chain of jobs that need each other's needs is checked once per job", () => {
  const ids = Array.from({ length: 60 }, (_, index) => `job-${index}`);
  const jobs = ids.map((id, index) => job(id, { needs: ids.slice(Math.max(0, index - 2), index) }));
  assert.deepEqual(jobsWithoutSwitch(jobs.join("")), ids);
});

test("a status job stops when it requires that the skipped job ran", () => {
  const ci = job("run-ci", { condition: SWITCH, uses: "$/.github/workflows/_ci.yml" });
  const status = (condition) => ci + job("ci-status", { needs: ["run-ci"], condition });
  assert.deepEqual(jobsWithoutSwitch(status("always() && needs.run-ci.result != 'skipped'")), []);
  assert.deepEqual(
    jobsWithoutSwitch(status("!cancelled() && needs.run-ci.result == 'success'")),
    [],
  );
  assert.deepEqual(jobsWithoutSwitch(status("always() && needs.run-ci.outputs.jobs != ''")), []);
  assert.deepEqual(jobsWithoutSwitch(status("always() && needs.run-ci.outputs.ok == 'true'")), []);
  assert.deepEqual(jobsWithoutSwitch(status("always() && needs.run-ci.outputs.ok != 'true'")), [
    "ci-status",
  ]);
  assert.deepEqual(jobsWithoutSwitch(status("always() && needs.run-ci.outputs.ok == ''")), [
    "ci-status",
  ]);
  assert.deepEqual(jobsWithoutSwitch(status("always() && needs.run-ci.result != 'failure'")), [
    "ci-status",
  ]);
  assert.deepEqual(jobsWithoutSwitch(status("always() && needs.other.result != 'skipped'")), [
    "ci-status",
  ]);
});

test("a call to a shared workflow is left to that workflow, but its skip is not relied on", () => {
  const shared = job("review", {
    uses: "melodic-software/ci-workflows/.github/workflows/review-pull-request.yml@v1",
  });
  assert.deepEqual(jobsWithoutSwitch(shared), []);
  assert.deepEqual(jobsWithoutSwitch(shared + job("report", { needs: ["review"] })), ["report"]);
  assert.deepEqual(jobsWithoutSwitch(job("local", { uses: "$/.github/workflows/_ci.yml" })), [
    "local",
  ]);
});

test("PR Check Contract is exempt, so hold labels block a merge while the switch is on", async () => {
  const { exemptions } = await loadVocabulary();
  const exempt = exemptions.filter(({ rules }) => rules.includes("workflows-switch-missing"));
  assert.deepEqual(
    exempt.map(({ path }) => path),
    [".github/workflows/pr-check-contract.yml"],
  );
});

test("jobs that need each other end the search", () => {
  assert.deepEqual(jobsWithoutSwitch(job("a", { needs: ["b"] }) + job("b", { needs: ["a"] })), [
    "a",
    "b",
  ]);
});

test("requiredTerms splits only at the top level", () => {
  assert.deepEqual(requiredTerms("a && (b && c)"), ["a", "b", "c"]);
  assert.deepEqual(requiredTerms("(a) && (b || c)"), ["a"]);
  assert.deepEqual(requiredTerms("a == '&& (' && b"), ["a == '&& ('", "b"]);
  assert.deepEqual(requiredTerms("(a && b) || c"), []);
});
