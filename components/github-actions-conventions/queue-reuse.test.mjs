import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { lintRepository } from "./naming-lint.mjs";

const REUSE = "vars.QUEUE_REUSE_ENABLED == 'true'";
const TESTS_ON = "vars.PR_TESTS_DISABLED != 'true'";

async function linesReportedFor(t, { title, testsCondition }) {
  const root = await mkdtemp(path.join(tmpdir(), "queue-reuse-"));
  t.after(() => rm(root, { recursive: true }));
  const workflows = path.join(root, ".github", "workflows");
  await mkdir(workflows, { recursive: true });
  await writeFile(
    path.join(workflows, "pr-require-checks.yml"),
    `name: PR Require Checks\nrun-name: >-\n  \${{ ${title} && github.sha || '' }}\non: pull_request\njobs: {}\n`,
  );
  await writeFile(
    path.join(workflows, "_ci.yml"),
    `name: CI\non: workflow_call\njobs:\n  test:\n    name: Test\n    if: \${{ ${testsCondition} }}\n    runs-on: ubuntu-slim\n`,
  );
  const findings = await lintRepository({ root, repository: "melodic-software/example" });
  return findings
    .filter(({ rule }) => rule === "queue-reuse-without-tests")
    .map(({ file, line }) => `${file}:${line}`);
}

test("a run that can skip its tests must not be offered to the merge queue", async (t) => {
  assert.deepEqual(await linesReportedFor(t, { title: REUSE, testsCondition: TESTS_ON }), [
    ".github/workflows/pr-require-checks.yml:2",
  ]);
});

test("a condition that another one can outvote does not protect the queue", async (t) => {
  const title = `${REUSE} && (${TESTS_ON} || github.event_name == 'pull_request')`;
  assert.deepEqual(await linesReportedFor(t, { title, testsCondition: TESTS_ON }), [
    ".github/workflows/pr-require-checks.yml:2",
  ]);
});

test("a title that leaves out runs without tests is accepted", async (t) => {
  for (const guard of [TESTS_ON, TESTS_ON.replaceAll(" ", "")]) {
    const title = `${REUSE} && ${guard}`;
    assert.deepEqual(await linesReportedFor(t, { title, testsCondition: TESTS_ON }), []);
  }
});

test("a repository that always runs its tests needs no extra condition", async (t) => {
  assert.deepEqual(await linesReportedFor(t, { title: REUSE, testsCondition: "true" }), []);
});
