import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { runPolicyRatchets } from "./check-policy-ratchets.mjs";
import {
  automation,
  commitFiles,
  git,
  runCommand,
  usePullRequest,
  useRepository,
  workflowOf,
  writeFiles,
} from "./test-repository.mjs";

const SAMPLE = ".github/workflows/a.yml";
const LIMITS = { "automation.json": automation({ maxWorkflowLines: 2 }) };
const OVER_LIMIT = { [SAMPLE]: workflowOf(3) };
const WITHIN_LIMIT = { [SAMPLE]: workflowOf(2) };
const FINDING = [["max-workflow-lines", SAMPLE]];
const unused = (name) => `import ${name}  # noqa: F401\n`;
const UNUSED_OS = unused("os");
const UNUSED_SYS = unused("sys");

function stage(rootDir, files) {
  writeFiles(rootDir, files);
  git(rootDir, "add", "-A");
}

function blockingPairs(rootDir, options = {}) {
  const { blockingFindings } = runPolicyRatchets({ rootDir, staged: true, ...options });
  return blockingFindings.map(({ rule, file }) => [rule, file]);
}

test("--staged reads what is staged, not what the working tree holds", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { ...LIMITS, ...WITHIN_LIMIT });

  writeFiles(rootDir, OVER_LIMIT);
  assert.deepEqual(blockingPairs(rootDir), []);

  git(rootDir, "add", SAMPLE);
  writeFiles(rootDir, WITHIN_LIMIT);
  assert.deepEqual(blockingPairs(rootDir), FINDING);

  git(rootDir, "add", SAMPLE);
  assert.deepEqual(blockingPairs(rootDir), []);
});

test("--staged reads the staged settings, and a looser one waits for its own commit", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, LIMITS);
  stage(rootDir, {
    [SAMPLE]: workflowOf(3),
    "automation.json": automation({ maxWorkflowLines: 3 }),
  });
  assert.deepEqual(blockingPairs(rootDir), FINDING);

  git(rootDir, "reset", "-q", "--hard");
  stage(rootDir, WITHIN_LIMIT);
  writeFiles(rootDir, { "automation.json": automation({ maxWorkflowLines: 1 }) });
  assert.deepEqual(blockingPairs(rootDir), []);
  git(rootDir, "add", "automation.json");
  assert.deepEqual(blockingPairs(rootDir), FINDING);
});

test("--staged refuses a folder at the path of the settings, also where HEAD holds it", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, LIMITS);
  git(rootDir, "rm", "-q", "automation.json");
  stage(rootDir, { "automation.json/a.txt": "text\n", ...OVER_LIMIT });
  const refused = /index:automation\.json is a folder/u;
  assert.throws(() => blockingPairs(rootDir), refused);
  git(rootDir, "commit", "-q", "-m", "folder");
  stage(rootDir, { "notes.txt": "text\n" });
  assert.throws(() => blockingPairs(rootDir), refused);
  git(rootDir, "rm", "-q", "-r", "automation.json");
  stage(rootDir, LIMITS);
  assert.throws(() => blockingPairs(rootDir), /HEAD:automation\.json has mode 040000/u);
});

test("--staged keeps the settings of HEAD where the commit removes them", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, LIMITS);
  git(rootDir, "rm", "-q", "automation.json");
  stage(rootDir, OVER_LIMIT);
  assert.deepEqual(blockingPairs(rootDir), FINDING);
});

test("--staged starts at most five Git processes for a normal commit", (t) => {
  const { rootDir, parent } = useRepository(t);
  commitFiles(rootDir, { ...LIMITS, "tool.py": "VALUE = 1\n" });
  stage(rootDir, { "tool.py": "VALUE = 2\n", "new.py": "VALUE = 3\n" });
  const trace = path.join(parent, "trace");
  t.after(() => delete process.env.GIT_TRACE2);
  process.env.GIT_TRACE2 = trace;
  assert.deepEqual(blockingPairs(rootDir), []);
  const started = fs.readFileSync(trace, "utf8").match(/ version /gu);
  assert.ok(started.length <= 5, `${String(started.length)} processes`);
});

test("--staged judges the first commit of a repository", (t) => {
  const { rootDir } = useRepository(t);
  stage(rootDir, { ...LIMITS, ...OVER_LIMIT });
  assert.deepEqual(blockingPairs(rootDir), FINDING);
});

test("--staged compares with HEAD, so only an added suppression blocks", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { ...LIMITS, "tool.py": UNUSED_OS, "gone.py": unused("re") });
  git(rootDir, "mv", "gone.py", "moved.py");
  stage(rootDir, { "tool.py": `VALUE = 1\n${UNUSED_OS}` });
  assert.deepEqual(blockingPairs(rootDir), []);
  stage(rootDir, { "tool.py": `${UNUSED_OS}${UNUSED_SYS}` });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", "tool.py"]]);
});

function startBranch(t, { base, feature }) {
  const rootDir = usePullRequest(t, { base: { ...LIMITS, ...base }, head: feature });
  git(rootDir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  return rootDir;
}

test("--staged lets a suppression of the merge base come back", (t) => {
  const rootDir = startBranch(t, {
    base: { "tool.py": UNUSED_OS },
    feature: { "tool.py": "VALUE = 1\n", "earlier.py": "ID = 1  # noqa: E501\n" },
  });
  stage(rootDir, { "tool.py": UNUSED_OS });
  assert.deepEqual(blockingPairs(rootDir), []);

  stage(rootDir, OVER_LIMIT);
  assert.deepEqual(blockingPairs(rootDir), FINDING);
});

test("--staged blocks a suppression that the merge base does not hold", (t) => {
  const rootDir = startBranch(t, {
    base: { "tool.py": UNUSED_OS },
    feature: { "tool.py": "VALUE = 1\n" },
  });
  stage(rootDir, { "tool.py": `${UNUSED_OS}${UNUSED_SYS}` });
  const { blockingFindings } = runPolicyRatchets({ rootDir, staged: true });
  assert.deepEqual(
    blockingFindings.map(({ rule, line }) => [rule, line]),
    [["no-suppression-growth", 2]],
  );
  assert.match(blockingFindings[0].message, /suppression of F401 without a category and a reason/u);
});

test("--staged counts a literal-ban marker in a fixtures folder against the merge base too", (t) => {
  const fixture = "scripts/fixtures/label.sh";
  const marker = ["# literal-ban", " allow legacy-switch-alias as before"].join(":");
  const marked = `seal "$SCAN_SEAL_PUBLIC_KEY" ${marker}\n`;
  const rootDir = startBranch(t, { base: { [fixture]: marked }, feature: { [fixture]: "true\n" } });
  stage(rootDir, { [fixture]: marked });
  assert.deepEqual(blockingPairs(rootDir), []);
  stage(rootDir, { [fixture]: `${marked}${marked}` });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", fixture]]);
});

test("--staged names the staged file where another file of the branch grew too", (t) => {
  const rootDir = startBranch(t, {
    base: { "tool.py": UNUSED_OS },
    feature: { "tool.py": "VALUE = 1\n" },
  });
  commitFiles(rootDir, { "earlier.py": UNUSED_SYS });
  stage(rootDir, { "later.py": UNUSED_SYS });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", "later.py"]]);

  git(rootDir, "reset", "-q", "--hard");
  stage(rootDir, { "tool.py": UNUSED_OS });
  assert.deepEqual(blockingPairs(rootDir), []);

  git(rootDir, "reset", "-q", "--hard");
  commitFiles(rootDir, { "earlier.py": UNUSED_OS });
  stage(rootDir, { "tool.py": UNUSED_OS });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", "tool.py"]]);
});

const RUFF_REASON =
  "# outside-limit: the generator writes long lines: https://example.com/issues/1\n";
const ignoring = (...rules) => `[lint]\n${RUFF_REASON}ignore = ${JSON.stringify(rules)}\n`;

test("--staged blocks an entry under a reason that an earlier commit of the branch wrote", (t) => {
  const rootDir = startBranch(t, { base: {}, feature: { "ruff.toml": ignoring("E501") } });
  stage(rootDir, { "ruff.toml": ignoring("E501", "F401") });
  const { blockingFindings } = runPolicyRatchets({ rootDir, staged: true });
  assert.equal(blockingFindings.length, 1);
  assert.match(blockingFindings[0].message, /suppression of F401 under a reason/u);
});

test("--staged lets an entry of the merge base return under its reason", (t) => {
  const rootDir = startBranch(t, {
    base: { "ruff.toml": ignoring("E501", "F401") },
    feature: { "ruff.toml": ignoring("E501") },
  });
  stage(rootDir, { "ruff.toml": `line-length = 90\n${ignoring("E501", "F401")}` });
  assert.deepEqual(blockingPairs(rootDir), []);
});

test("--staged judges a merge of the default branch against that branch", (t) => {
  const rootDir = startBranch(t, {
    base: { "tool.py": UNUSED_OS, "notes.txt": "base\n" },
    feature: { "tool.py": "VALUE = 1\n", "notes.txt": "feature\n" },
  });
  git(rootDir, "checkout", "-q", "main");
  commitFiles(rootDir, { "tool.py": "VALUE = 3\n", "notes.txt": "main\n" });
  git(rootDir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(rootDir, "checkout", "-q", "feature");
  assert.throws(() => git(rootDir, "merge", "main"));
  stage(rootDir, { "tool.py": UNUSED_OS, "notes.txt": "both\n" });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", "tool.py"]]);
});

test("--staged compares with HEAD where origin/HEAD names a branch that is gone", (t) => {
  const rootDir = startBranch(t, {
    base: { "tool.py": UNUSED_OS },
    feature: { "tool.py": "VALUE = 1\n" },
  });
  git(rootDir, "update-ref", "-d", "refs/remotes/origin/main");
  stage(rootDir, { "tool.py": UNUSED_OS });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", "tool.py"]]);
});

test("--staged compares with HEAD where no history is shared with the default branch", (t) => {
  const rootDir = startBranch(t, { base: { "tool.py": UNUSED_OS }, feature: {} });
  git(rootDir, "checkout", "-q", "--orphan", "unrelated");
  commitFiles(rootDir, { "tool.py": "VALUE = 1\n" });
  stage(rootDir, { "tool.py": UNUSED_OS });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", "tool.py"]]);
});

test("--staged reads a suppression from the index, not from the working tree", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { ...LIMITS, "tool.py": "VALUE = 1\n" });
  stage(rootDir, { "tool.py": UNUSED_OS });
  writeFiles(rootDir, { "tool.py": "VALUE = 1\n" });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", "tool.py"]]);
});

test("--staged judges the other files beside a staged file of any size", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, LIMITS);
  const capture = path.join(rootDir, "capture.log");
  fs.closeSync(fs.openSync(capture, "w"));
  fs.truncateSync(capture, 130 * 1024 * 1024);
  stage(rootDir, OVER_LIMIT);
  assert.deepEqual(blockingPairs(rootDir), FINDING);
});

function startConflictingMerge(rootDir, { base, feature, main }) {
  commitFiles(rootDir, { ...LIMITS, ...base });
  git(rootDir, "checkout", "-q", "-b", "feature");
  commitFiles(rootDir, feature);
  git(rootDir, "checkout", "-q", "main");
  commitFiles(rootDir, main);
  git(rootDir, "checkout", "-q", "feature");
  assert.throws(() => git(rootDir, "merge", "main"));
}

test("--staged blames a resolved conflict only for what neither side had", (t) => {
  const { rootDir } = useRepository(t);
  startConflictingMerge(rootDir, {
    base: { "tool.py": "VALUE = 1\n" },
    feature: { "tool.py": `${unused("re")}VALUE = 2\n` },
    main: { "tool.py": `${UNUSED_OS}VALUE = 3\n` },
  });
  stage(rootDir, { "tool.py": `${unused("re")}${UNUSED_OS}VALUE = 2\n` });
  assert.deepEqual(blockingPairs(rootDir), []);

  stage(rootDir, { "tool.py": `${unused("re")}${UNUSED_OS}${UNUSED_SYS}VALUE = 2\n` });
  const { blockingFindings } = runPolicyRatchets({ rootDir, staged: true });
  assert.deepEqual(
    blockingFindings.map(({ rule, line }) => [rule, line]),
    [["no-suppression-growth", 3]],
  );
});

test("--staged does not judge what the other side of a merge brings", (t) => {
  const { rootDir } = useRepository(t);
  startConflictingMerge(rootDir, {
    base: { "notes.txt": "base\n" },
    feature: { "notes.txt": "feature\n" },
    main: { ...OVER_LIMIT, "notes.txt": "main\n" },
  });
  stage(rootDir, { "notes.txt": "both\n" });
  assert.deepEqual(blockingPairs(rootDir), []);
  stage(rootDir, { [SAMPLE]: workflowOf(4) });
  assert.deepEqual(blockingPairs(rootDir), FINDING);
});

test("--staged ignores a staged deletion and leaves the unwired-test rule to a full run", (t) => {
  const { rootDir } = useRepository(t);
  const workflow = "on: push\njobs:\n  a:\n    timeout-minutes: 5\n    steps:\n      - run: echo\n";
  const wiring = { "automation.json": automation({ unwiredTests: "error" }), ...OVER_LIMIT };
  commitFiles(rootDir, { ...wiring, ".github/workflows/a.yml": workflow });
  git(rootDir, "rm", "-q", SAMPLE);
  stage(rootDir, {
    ".github/workflows/a.yml": workflow.replace("echo", "ls"),
    "src/a.test.sh": "exit 1\n",
  });
  assert.deepEqual(blockingPairs(rootDir), []);
  const { blockingFindings } = runPolicyRatchets({ rootDir });
  assert.deepEqual(
    blockingFindings.map(({ rule }) => rule),
    ["unwired-test"],
  );
});

test("the command takes --staged and exits 1 on a staged violation", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, LIMITS);
  stage(rootDir, OVER_LIMIT);
  const run = runCommand("--root", rootDir, "--staged");
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /^\[error\] \.github\/workflows\/a\.yml:1: \[max-workflow-lines\] .*Fix: /u,
  );
});
