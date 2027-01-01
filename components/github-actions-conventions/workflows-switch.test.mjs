import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { isMap, LineCounter, parseDocument } from "yaml";

import { lintRepository, loadVocabulary } from "./naming-lint.mjs";
import { checkWorkflowsSwitch, isAlwaysFalse } from "./workflows-switch.mjs";

const SWITCH = "vars.WORKFLOWS_DISABLED != 'true'";
const SWITCH_OR_MANUAL = `(${SWITCH} || github.event_name == 'workflow_dispatch')`;

function jobsReportedBy(
  expectedRule,
  jobs,
  triggers = ["pull_request"],
  name = "x.yml",
  options = {},
) {
  const lineCounter = new LineCounter();
  const document = parseDocument(`jobs:\n${jobs}`, { lineCounter });
  const jobsNode = document.contents.get("jobs", true);
  assert.ok(isMap(jobsNode));
  return checkWorkflowsSwitch({
    file: `.github/workflows/${name}`,
    jobsNode,
    triggerInfo: { ok: true, triggers },
    lineCounter,
    ...options,
  })
    .filter(({ rule }) => rule === expectedRule)
    .map(({ message }) => /job `([^`]+)`/u.exec(message)[1]);
}

const jobsWithoutSwitch = (...input) => jobsReportedBy("workflows-switch-missing", ...input);
const jobsBlockingManualRun = (...input) =>
  jobsReportedBy("workflows-switch-blocks-manual-run", ...input);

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

test("both rules report errors", () => {
  const lineCounter = new LineCounter();
  const jobs = job("ignores") + job("blocks", { condition: SWITCH });
  const document = parseDocument(`jobs:\n${jobs}`, { lineCounter });
  const findings = checkWorkflowsSwitch({
    file: ".github/workflows/x.yml",
    jobsNode: document.contents.get("jobs", true),
    triggerInfo: { ok: true, triggers: ["schedule", "workflow_dispatch"] },
    lineCounter,
  });
  assert.deepEqual(
    findings.map(({ level, rule }) => [level, rule]),
    [
      ["error", "workflows-switch-missing"],
      ["error", "workflows-switch-blocks-manual-run"],
    ],
  );
});

test("a job that starts by itself needs the switch", () => {
  assert.deepEqual(jobsWithoutSwitch(job("build")), ["build"]);
  assert.deepEqual(jobsWithoutSwitch(job("build", { condition: SWITCH })), []);
  assert.deepEqual(jobsWithoutSwitch(job("build", { condition: `\${{ ${SWITCH} }}` })), []);
});

test("a shared workflow stops for its callers, and an internal one is left to them", () => {
  assert.deepEqual(jobsWithoutSwitch(job("scan"), ["workflow_call"], "scan.yml"), ["scan"]);
  assert.deepEqual(jobsWithoutSwitch(job("scan"), ["workflow_call"], "_ci.yml"), []);
  for (const caller of ["$", ".", "melodic-software/ci-workflows"]) {
    const uses = `${caller}/.github/workflows/scan.yml`;
    assert.deepEqual(jobsWithoutSwitch(job("scan", { uses })), [], caller);
  }
});

test("a workflow that only a person starts is left alone", () => {
  assert.deepEqual(jobsWithoutSwitch(job("deploy"), ["workflow_dispatch"]), []);
  assert.deepEqual(jobsWithoutSwitch(job("deploy"), ["schedule", "workflow_dispatch"]), ["deploy"]);
});

test("the switch counts only where it can stop the job", () => {
  const conditions = {
    [`github.ref == 'refs/heads/main' && ${SWITCH}`]: [],
    [`(github.event_name == 'push' || inputs.force) && ${SWITCH}`]: [],
    [`(${SWITCH} && github.ref == 'a')`]: [],
    [SWITCH_OR_MANUAL]: [],
    [`github.ref == 'a' && ${SWITCH_OR_MANUAL}`]: [],
    "github.event_name == 'workflow_dispatch' && github.ref == 'a'": [],
    [`github.event_name == 'schedule' || ${SWITCH}`]: ["build"],
    "github.event_name != 'workflow_dispatch'": ["build"],
    [`(github.ref == 'a' && ${SWITCH}) || (${SWITCH} && inputs.force)`]: [],
    [`!(${SWITCH})`]: ["build"],
    "vars.WORKFLOWS_DISABLED == 'true'": ["build"],
    [`contains('${SWITCH.replaceAll("'", "")}', 'x')`]: ["build"],
  };
  for (const [condition, expected] of Object.entries(conditions)) {
    assert.deepEqual(jobsWithoutSwitch(job("build", { condition })), expected, condition);
  }
});

test("the switch lets a run started by hand through", () => {
  const conditions = {
    [SWITCH]: ["build"],
    [`github.ref == 'a' && ${SWITCH}`]: ["build"],
    [`github.event_name == 'workflow_dispatch' && ${SWITCH}`]: ["build"],
    [SWITCH_OR_MANUAL]: [],
    [`github.ref == 'a' && ${SWITCH_OR_MANUAL}`]: [],
    [`(github.event_name == 'schedule' && ${SWITCH}) || github.event_name == 'workflow_dispatch'`]:
      [],
    [`github.event_name == 'schedule' && ${SWITCH}`]: [],
    [`github.event_name != 'workflow_dispatch' && ${SWITCH}`]: [],
    "github.ref == 'a'": [],
  };
  for (const [condition, expected] of Object.entries(conditions)) {
    for (const trigger of ["workflow_dispatch", "workflow_call"]) {
      assert.deepEqual(
        jobsBlockingManualRun(job("build", { condition }), ["schedule", trigger]),
        expected,
        condition,
      );
    }
  }
  assert.deepEqual(jobsBlockingManualRun(job("build", { condition: SWITCH }), ["schedule"]), []);
});

test("a workflow that must also stop manual runs needs the switch alone", () => {
  const input = [["workflow_call"], "agent.yml", { stopsManualRuns: true }];
  assert.deepEqual(jobsWithoutSwitch(job("run", { condition: SWITCH }), ...input), []);
  assert.deepEqual(jobsWithoutSwitch(job("run", { condition: SWITCH_OR_MANUAL }), ...input), [
    "run",
  ]);
});

test("a manual run is blocked where only a job for automatic runs could let it through", () => {
  const first = job("resolve", { condition: `github.event_name == 'workflow_run' && ${SWITCH}` });
  const next = (switchTerm) =>
    job("unblock", {
      needs: ["resolve"],
      condition: `!cancelled() && (needs.resolve.outputs.pr != '' || (inputs.pr != '' && ${switchTerm}))`,
    });
  const triggers = ["workflow_call"];
  assert.deepEqual(jobsBlockingManualRun(first + next(SWITCH), triggers), ["unblock"]);
  assert.deepEqual(jobsBlockingManualRun(first + next(SWITCH_OR_MANUAL), triggers), []);
  assert.deepEqual(
    jobsBlockingManualRun(job("a", { condition: SWITCH }) + job("b", { needs: ["a"] }), triggers),
    ["a"],
  );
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
  for (const equalToNull of ["", "0", "0.0", " "]) {
    assert.deepEqual(
      jobsWithoutSwitch(status(`always() && needs.run-ci.outputs.ok == '${equalToNull}'`)),
      ["ci-status"],
      equalToNull,
    );
  }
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

test("a call to a private workflow stops when each of its jobs stops", () => {
  const callOf = (name) => job("call", { uses: `$/.github/workflows/${name}.yml` });
  const reportedFor = (called) => {
    const privateWorkflows = new Map(
      Object.entries(called).map(([name, jobs]) => [
        `.github/workflows/${name}.yml`,
        parseDocument(`jobs:\n${jobs}`).contents.get("jobs", true),
      ]),
    );
    return jobsWithoutSwitch(callOf("_lane"), ["workflow_call"], "run.yml", { privateWorkflows });
  };
  const stopping = job("a", { condition: SWITCH_OR_MANUAL }) + job("b", { needs: ["a"] });
  assert.deepEqual(reportedFor({ _lane: stopping }), []);
  assert.deepEqual(reportedFor({ _lane: stopping + job("c") }), ["call"]);
  assert.deepEqual(reportedFor({ _lane: callOf("_inner"), _inner: stopping }), []);
  assert.deepEqual(reportedFor({ _lane: callOf("_inner"), _inner: job("c") }), ["call"]);
  assert.deepEqual(reportedFor({ _lane: callOf("_lane") }), ["call"]);
  assert.deepEqual(reportedFor({ _other: stopping }), ["call"]);
});

test("the lint hands the private workflows of the repository to the rule", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "workflows-switch-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, ".github", "workflows");
  await mkdir(directory, { recursive: true });
  const header = "on: workflow_call\njobs:\n";
  for (const caller of ["$", "."]) {
    const call = job("sync", { uses: `${caller}/.github/workflows/_automation.yml` });
    await writeFile(path.join(directory, "sync-standards.yml"), header + call);
    for (const [condition, reported] of [
      [SWITCH, 0],
      [undefined, 1],
    ]) {
      await writeFile(path.join(directory, "_automation.yml"), header + job("a", { condition }));
      const findings = await lintRepository({
        root,
        vocabulary: await loadVocabulary(),
        mode: "enforcing",
        repository: "melodic-software/ci-workflows",
      });
      const missing = findings.filter(({ rule }) => rule === "workflows-switch-missing");
      assert.equal(missing.length, reported, `${caller} ${condition}`);
    }
  }
});

test("only the hold-label checks, the review status, the budget failover and the ad hoc agent are exempt", async () => {
  const { exemptions } = await loadVocabulary();
  const exemptFrom = (rule) =>
    exemptions
      .filter(({ rules }) => rules.includes(rule))
      .map(({ path }) => path.replace(".github/workflows/", ""));
  assert.deepEqual(exemptFrom("workflows-switch-blocks-manual-run"), ["ad-hoc-agent.yml"]);
  assert.deepEqual(exemptFrom("workflows-switch-missing"), [
    "pr-check-contract.yml",
    "pr-check-contract-private-callers.yml",
    "pr-check-contract-reusable.yml",
    "pr-review-report-status.yml",
    "on-ci-budget-failover.yml",
    "maintenance-reconcile-ci-budget-failover.yml",
  ]);
});

test("jobs that need each other end the search", () => {
  assert.deepEqual(jobsWithoutSwitch(job("a", { needs: ["b"] }) + job("b", { needs: ["a"] })), [
    "a",
    "b",
  ]);
});

test("isAlwaysFalse needs one false term, and one in every branch", () => {
  const isFalse = (term) => term === "off";
  for (const condition of ["a && (b && off)", "(off)", "a == '|| (' && off", "(a && off) || off"]) {
    assert.equal(isAlwaysFalse(condition, isFalse), true, condition);
  }
  for (const condition of ["a", "off || a", "a && (off || b)", "!(off)", "a == '&& off'"]) {
    assert.equal(isAlwaysFalse(condition, isFalse), false, condition);
  }
});
