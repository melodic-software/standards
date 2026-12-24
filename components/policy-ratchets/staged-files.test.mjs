import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { runPolicyRatchets } from "./check-policy-ratchets.mjs";
import {
  automation,
  commitFiles,
  functionOf,
  git,
  useRepository,
  writeFiles,
} from "./test-repository.mjs";

const COMMAND = path.join(import.meta.dirname, "check-policy-ratchets.mjs");
const SAMPLE = "src/a.js";
const LIMITS = { "automation.json": automation({ maxParams: 2 }) };
const OVER_LIMIT = { [SAMPLE]: functionOf(3) };
const WITHIN_LIMIT = { [SAMPLE]: functionOf(2) };
const FINDING = [["max-params", SAMPLE]];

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
  stage(rootDir, { [SAMPLE]: functionOf(3), "automation.json": automation({ maxParams: 3 }) });
  assert.deepEqual(blockingPairs(rootDir), FINDING);

  git(rootDir, "reset", "-q", "--hard");
  stage(rootDir, WITHIN_LIMIT);
  writeFiles(rootDir, { "automation.json": automation({ maxParams: 1 }) });
  assert.deepEqual(blockingPairs(rootDir), []);
  git(rootDir, "add", "automation.json");
  assert.deepEqual(blockingPairs(rootDir), FINDING);
});

test("--staged judges the first commit of a repository", (t) => {
  const { rootDir } = useRepository(t);
  stage(rootDir, { ...LIMITS, ...OVER_LIMIT });
  assert.deepEqual(blockingPairs(rootDir), FINDING);
});

test("--staged compares with HEAD, so only an added suppression blocks", (t) => {
  const { rootDir } = useRepository(t);
  const lint = (names) => names.map((name) => `import ${name}  # noqa: F401\n`).join("");
  commitFiles(rootDir, { ...LIMITS, "tool.py": lint(["os"]), "gone.py": lint(["re"]) });
  git(rootDir, "mv", "gone.py", "moved.py");
  stage(rootDir, { "tool.py": `VALUE = 1\n${lint(["os"])}` });
  assert.deepEqual(blockingPairs(rootDir), []);
  stage(rootDir, { "tool.py": lint(["os", "sys"]) });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", "tool.py"]]);
});

const UNUSED_OS = "import os  # noqa: F401\n";
const UNUSED_SYS = "import sys  # noqa: F401\n";

function startBranch(rootDir, { base, feature }) {
  commitFiles(rootDir, { ...LIMITS, ...base });
  git(rootDir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(rootDir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git(rootDir, "checkout", "-q", "-b", "feature");
  commitFiles(rootDir, feature);
}

test("--staged lets a suppression of the merge base come back", (t) => {
  const { rootDir } = useRepository(t);
  startBranch(rootDir, {
    base: { "tool.py": UNUSED_OS },
    feature: { "tool.py": "VALUE = 1\n", "earlier.py": "ID = 1  # noqa: E501\n" },
  });
  stage(rootDir, { "tool.py": UNUSED_OS });
  assert.deepEqual(blockingPairs(rootDir), []);

  stage(rootDir, { ...OVER_LIMIT });
  assert.deepEqual(blockingPairs(rootDir), FINDING);
});

test("--staged blocks a suppression that the merge base does not hold", (t) => {
  const { rootDir } = useRepository(t);
  startBranch(rootDir, { base: { "tool.py": UNUSED_OS }, feature: { "tool.py": "VALUE = 1\n" } });
  stage(rootDir, { "tool.py": `${UNUSED_OS}${UNUSED_SYS}` });
  const { blockingFindings } = runPolicyRatchets({ rootDir, staged: true });
  assert.deepEqual(
    blockingFindings.map(({ rule, line }) => [rule, line]),
    [["no-suppression-growth", 2]],
  );
  assert.match(blockingFindings[0].message, /suppression of F401 without a category and a reason/u);
});

test("--staged counts a literal-ban marker in a fixtures folder against the merge base too", (t) => {
  const { rootDir } = useRepository(t);
  const fixture = "scripts/fixtures/label.sh";
  const marker = ["# literal-ban", " allow adhoc-gh-label-create as before"].join(":");
  const marked = `gh label create a ${marker}\n`;
  startBranch(rootDir, { base: { [fixture]: marked }, feature: { [fixture]: "true\n" } });
  stage(rootDir, { [fixture]: marked });
  assert.deepEqual(blockingPairs(rootDir), []);
  stage(rootDir, { [fixture]: `${marked}${marked}` });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", fixture]]);
});

test("--staged names the staged file where another file of the branch grew too", (t) => {
  const { rootDir } = useRepository(t);
  startBranch(rootDir, { base: { "tool.py": UNUSED_OS }, feature: { "tool.py": "VALUE = 1\n" } });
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
  const { rootDir } = useRepository(t);
  startBranch(rootDir, { base: {}, feature: { "ruff.toml": ignoring("E501") } });
  stage(rootDir, { "ruff.toml": ignoring("E501", "F401") });
  const { blockingFindings } = runPolicyRatchets({ rootDir, staged: true });
  assert.equal(blockingFindings.length, 1);
  assert.match(blockingFindings[0].message, /suppression of F401 under a reason/u);
});

test("--staged lets an entry of the merge base return under its reason", (t) => {
  const { rootDir } = useRepository(t);
  startBranch(rootDir, {
    base: { "ruff.toml": ignoring("E501", "F401") },
    feature: { "ruff.toml": ignoring("E501") },
  });
  stage(rootDir, { "ruff.toml": `line-length = 90\n${ignoring("E501", "F401")}` });
  assert.deepEqual(blockingPairs(rootDir), []);
});

test("--staged judges a merge of the default branch against that branch", (t) => {
  const { rootDir } = useRepository(t);
  startBranch(rootDir, {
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
  const { rootDir } = useRepository(t);
  startBranch(rootDir, { base: { "tool.py": UNUSED_OS }, feature: { "tool.py": "VALUE = 1\n" } });
  git(rootDir, "update-ref", "-d", "refs/remotes/origin/main");
  stage(rootDir, { "tool.py": UNUSED_OS });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", "tool.py"]]);
});

test("--staged compares with HEAD where no history is shared with the default branch", (t) => {
  const { rootDir } = useRepository(t);
  startBranch(rootDir, { base: { "tool.py": UNUSED_OS }, feature: {} });
  git(rootDir, "checkout", "-q", "--orphan", "unrelated");
  commitFiles(rootDir, { "tool.py": "VALUE = 1\n" });
  stage(rootDir, { "tool.py": UNUSED_OS });
  assert.deepEqual(blockingPairs(rootDir), [["no-suppression-growth", "tool.py"]]);
});

test("--staged reads a suppression from the index, not from the working tree", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { ...LIMITS, "tool.py": "VALUE = 1\n" });
  stage(rootDir, { "tool.py": "import os  # noqa: F401\n" });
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
  const unused = (name) => `import ${name}  # noqa: F401\n`;
  startConflictingMerge(rootDir, {
    base: { "tool.py": "VALUE = 1\n" },
    feature: { "tool.py": `${unused("re")}VALUE = 2\n` },
    main: { "tool.py": `${unused("os")}VALUE = 3\n` },
  });
  stage(rootDir, { "tool.py": `${unused("re")}${unused("os")}VALUE = 2\n` });
  assert.deepEqual(blockingPairs(rootDir), []);

  stage(rootDir, { "tool.py": `${unused("re")}${unused("os")}${unused("sys")}VALUE = 2\n` });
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
  stage(rootDir, { [SAMPLE]: functionOf(4) });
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
  const run = spawnSync(process.execPath, [COMMAND, "--root", rootDir, "--staged"], {
    encoding: "utf8",
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^\[error\] src\/a\.js:1: \[max-params\] .*Fix: /u);
});
