import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse } from "yaml";

import { GIT_ENV } from "#components/policy-ratchets/test-repository.mjs";
import { evaluateExpression } from "#distribution/workflow-expression.mjs";

const ROOT = path.join(import.meta.dirname, "../../..");
const CHANGED_CASES = path.join(import.meta.dirname, "changed-cases.mjs");
const CHECK_GRADER = path.join(import.meta.dirname, "check-grader.mjs");
const CASES = "components/global-agent-instructions/evals/cases";
const WORKFLOW = parse(
  readFileSync(path.join(ROOT, ".github/workflows/pr-verify-eval-cases.yml"), "utf8"),
);

const sample = (id, more = {}) => ({
  ...{ id, kind: "k", tests: "t", prompt: `Do ${id}.`, passIf: "p", failIf: "f" },
  ...{ good: `right ${id}`, bad: `wrong ${id}`, ...more },
});

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const input = fs.readFileSync(0, "utf8");
const plan = JSON.parse(fs.readFileSync(path.join(__dirname, "plan.json"), "utf8"));
const callsFile = path.join(__dirname, "calls");
const calls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").length : 0;
fs.appendFileSync(callsFile, ".");
const usage = plan.usage[Math.min(calls, plan.usage.length - 1)];
console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { rateLimitType: "seven_day", utilization: usage } }));
const verdict = input.includes("<answer>\\nright") ? "pass" : "fail";
const result = JSON.stringify({ reason: "because\\n::error::injected", verdict });
console.log(JSON.stringify({ type: "result", result, modelUsage: { m: { outputTokens: 1 } } }));
`;

function inRepository(files, work) {
  const folder = mkdtempSync(path.join(tmpdir(), "changed-cases-"));
  const repository = path.join(folder, "repository");
  const out = path.join(folder, "out");
  const git = (...args) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8", env: GIT_ENV }).trim();
  const inCases = (name) => path.join(repository, CASES, name);
  const write = (name, content) => {
    mkdirSync(path.dirname(inCases(name)), { recursive: true });
    writeFileSync(inCases(name), typeof content === "string" ? content : JSON.stringify(content));
  };
  const commit = () => {
    git("add", "--all");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-qm",
      "c",
      "--allow-empty",
    );
    return git("rev-parse", "HEAD");
  };
  const find = ({ onMain = {} } = {}) => {
    const head = commit();
    git("checkout", "-q", "--detach", base);
    for (const [name, content] of Object.entries(onMain)) write(name, content);
    commit();
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [CHANGED_CASES, "--head", head, "--out", out],
      { cwd: repository, encoding: "utf8", env: GIT_ENV },
    );
    return { status, count: stdout.trim(), log: stderr, out };
  };
  const grade = (usage, ...more) => {
    writeFileSync(path.join(folder, "claude"), FAKE_CLAUDE, { mode: 0o755 });
    writeFileSync(path.join(folder, "plan.json"), JSON.stringify({ usage }));
    const { status, stderr } = spawnSync(
      process.execPath,
      [
        ...[CHECK_GRADER, "--from", out, "--cases", "all", "--workers", "1"],
        ...["--out", path.join(folder, "graded"), ...more],
      ],
      { encoding: "utf8", env: { ...process.env, PATH: `${folder}:${process.env.PATH}` } },
    );
    const calls = path.join(folder, "calls");
    return {
      status,
      log: stderr,
      calls: existsSync(calls) ? readFileSync(calls, "utf8").length : 0,
      summary: readFileSync(path.join(folder, "graded/results/summary.md"), "utf8"),
    };
  };
  mkdirSync(repository);
  git("init", "-q");
  for (const [name, content] of Object.entries(files)) write(name, content);
  const base = commit();
  try {
    work({ write, inCases, find, grade });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const TWO_FILES = { "hard/a.json": [sample("a1"), sample("a2")], "hard/b.json": [sample("b1")] };

test("changed and added cases are found, and unchanged ones are not", () => {
  inRepository(TWO_FILES, ({ write, find }) => {
    write("hard/a.json", [sample("a1"), sample("a2", { good: "right now" }), sample("a3")]);
    write("everyday/new.json", [sample("n1")]);
    const { status, count, log, out } = find();
    assert.deepEqual([status, count], [0, "3"]);
    assert.match(log, /^Changed cases: n1, a2, a3$/mu);
    const read = (name) => JSON.parse(readFileSync(path.join(out, name), "utf8"));
    assert.deepEqual(read("hard/a.json"), [sample("a2", { good: "right now" }), sample("a3")]);
    assert.ok(!existsSync(path.join(out, "hard/b.json")));
  });
});

test("a case that only main changed since is not graded", () => {
  inRepository(TWO_FILES, ({ write, find }) => {
    write("hard/a.json", [sample("a1"), sample("a2"), sample("a3")]);
    const { count, log } = find({ onMain: { "hard/b.json": [sample("b1", { good: "right" })] } });
    assert.equal(count, "1");
    assert.match(log, /^Changed cases: a3$/mu);
  });
});

test("a case that moved, was formatted or was deleted needs no grading, and without cases Claude never runs", () => {
  inRepository(TWO_FILES, ({ write, inCases, find, grade }) => {
    write("hard/a.json", JSON.stringify([sample("a1", { tests: "other" })], null, 4));
    rmSync(inCases("hard/b.json"));
    write("everyday/b.json", [sample("b1")]);
    const { status, count, log } = find();
    assert.deepEqual([status, count], [0, "0"], log);
    assert.match(log, /Changed cases: none/u);
    const graded = grade([0.1]);
    assert.deepEqual([graded.status, graded.calls], [0, 0]);
  });
});

test("a file of the branch that is no case file stops the run without a quote from it", () => {
  const secret = "SECRET-CONTENT";
  for (const [name, content, message] of [
    ["hard/a.json", `${secret}[`, /"hard\/a\.json" is no valid JSON/u],
    ["hard/a.json", { secret }, /is no list of complete cases/u],
    ["hard/a.json", [sample("a1", { good: 5, secret })], /is no list of complete cases/u],
    ["hard/a.json", [sample(`x\n::error::${secret}`)], /is no list of complete cases/u],
    ["hard/a.json", [null], /is no list of complete cases/u],
    ["hard/new.mjs", secret, /"hard\/new\.mjs" is no file with the name/u],
    ["top.json", [sample("t1")], /"top\.json" is no file with the name/u],
    ["hard/deep/x.json", [sample("t1")], /is no file with the name/u],
    ["hard/a\n::error::b.json", [sample("t1")], /"hard\/a\\n::error::b\.json" is no file/u],
  ]) {
    inRepository(TWO_FILES, ({ write, find }) => {
      write(name, content);
      const { status, count, log, out } = find();
      assert.deepEqual([status, count], [1, ""]);
      assert.match(log, message);
      assert.ok(!log.includes(secret), log);
      assert.ok(!existsSync(out));
    });
  }
});

test("a link in the branch is refused, so it can't lead to a file of the runner", () => {
  inRepository(TWO_FILES, ({ inCases, find }) => {
    symlinkSync("/etc/hostname", inCases("hard/link.json"));
    const { status, log } = find();
    assert.equal(status, 1);
    assert.match(log, /"hard\/link\.json" is no file with the name/u);
  });
});

test("only the changed cases are graded, and a wrong known answer fails and names the case", () => {
  inRepository(TWO_FILES, ({ write, find, grade }) => {
    write("hard/a.json", [sample("a1"), sample("a2", { bad: "right, so a wrong bad answer" })]);
    find();
    const { status, calls, log, summary } = grade([0.1]);
    assert.deepEqual([status, calls], [1, 3]);
    assert.match(summary, /2 of 2 known answers graded, 1 not as expected/u);
    assert.match(summary, /^- a2: the bad answer got pass: because ::error::injected$/mu);
    assert.doesNotMatch(log, /^\s*::/mu);
  });
});

test("the grader check keeps the limit of the comparison, before the start and later", () => {
  for (const { usage, more, expected, stopped } of [
    { usage: [0.81], more: [], expected: [3, 1], stopped: /0 of 2 .*stopped: weekly limit 81 %/u },
    { usage: [0.8, 0.81], more: [], expected: [3, 2], stopped: /1 of 2 .*stopped: weekly limit/u },
    { usage: [0.8], more: [], expected: [0, 3], stopped: /2 of 2 known answers graded, 0 not/u },
    {
      usage: [0.9],
      more: ["--max-usage-percent", "95"],
      expected: [0, 3],
      stopped: /2 of 2 known/u,
    },
  ]) {
    inRepository(TWO_FILES, ({ write, find, grade }) => {
      write("hard/b.json", [sample("b1", { passIf: "other" })]);
      find();
      const { status, calls, summary } = grade(usage, ...more);
      assert.deepEqual([status, calls], expected);
      assert.match(summary, stopped);
    });
  }
});

const OWN = "melodic-software/standards";
const passedRun = { conclusion: "success", head_repository: { full_name: OWN } };
const starts = (run, vars = { CLAUDE_EVALS_DISABLED: "false" }) =>
  evaluateExpression(WORKFLOW.jobs["verify-eval-cases"].if, {
    vars,
    github: { repository: OWN, event: { workflow_run: { ...passedRun, ...run } } },
  });

test("only passed checks of a branch in this repository start the workflow, and a fork does not", () => {
  assert.equal(starts({}), true);
  assert.equal(starts({ head_repository: { full_name: "outsider/standards" } }), false);
  assert.equal(starts({ head_repository: null }), false);
  assert.equal(starts({ conclusion: "failure" }), false);
  assert.equal(starts({}, {}), false);
  assert.equal(starts({}, { CLAUDE_EVALS_DISABLED: "false", WORKFLOWS_DISABLED: "true" }), false);
});

test("the workflow checks out only the default branch, and one step sees the login", () => {
  const { steps } = WORKFLOW.jobs["verify-eval-cases"];
  assert.deepEqual(WORKFLOW.on, {
    workflow_run: {
      workflows: ["PR Require Checks"],
      types: ["completed"],
      "branches-ignore": ["gh-readonly-queue/**"],
    },
  });
  const checkouts = steps.filter(({ uses }) => uses?.startsWith("actions/checkout@"));
  assert.deepEqual(
    checkouts.map(({ with: inputs }) => inputs),
    [{ "fetch-depth": 0, "persist-credentials": false }],
  );
  const gate = steps.findIndex(({ id }) => id === "gate");
  assert.ok(
    steps
      .slice(gate + 1)
      .every((step) => /steps\.(?:gate\.outputs\.proceed|find\.outputs\.cases)/u.test(step.if)),
  );
  const withLogin = steps.filter((step) => JSON.stringify(step).includes("secrets."));
  assert.deepEqual(
    withLogin.map(({ name }) => name),
    ["Grade the known answers of the changed cases"],
  );
  assert.ok(withLogin[0].if.includes("steps.find.outputs.cases > 0"));
  assert.ok(!JSON.stringify(WORKFLOW.jobs["report-status"]).includes("secrets."));
});
