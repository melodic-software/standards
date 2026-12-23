import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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

test("--staged does not judge what the other side of a merge brings", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { ...LIMITS, "notes.txt": "base\n" });
  git(rootDir, "checkout", "-q", "-b", "feature");
  commitFiles(rootDir, { "notes.txt": "feature\n" });
  git(rootDir, "checkout", "-q", "main");
  commitFiles(rootDir, { ...OVER_LIMIT, "notes.txt": "main\n" });
  git(rootDir, "checkout", "-q", "feature");
  assert.throws(() => git(rootDir, "merge", "main"));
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
