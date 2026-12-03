import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { checkWorkflowYaml, scanRepository } from "./check-inline-run-budget.mjs";

function makeScript(lines, indent = 10) {
  const pad = " ".repeat(indent);
  return Array.from({ length: lines }, (_, index) => `${pad}echo "line ${index + 1}"`).join("\n");
}

test("steps within the 25-line budget pass", () => {
  const yml = `name: Check
on: pull_request
jobs:
  lint:
    runs-on: ubuntu-24.04
    steps:
      - name: Short script
        run: |
${makeScript(25)}
`;
  assert.deepEqual(checkWorkflowYaml(yml, ".github/workflows/ci.yml"), []);
});

test("steps exceeding 25 lines fail with actionable root-cause guidance", () => {
  const yml = `name: Check
on: pull_request
jobs:
  lint:
    runs-on: ubuntu-24.04
    steps:
      - name: Long script
        run: |
${makeScript(26)}
`;
  const findings = checkWorkflowYaml(yml, ".github/workflows/ci.yml");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "inline-run-budget");
  assert.equal(findings[0].lines, 26);
  assert.match(findings[0].message, /Extract this script into a co-located file/);
});

test("nested parallel step blocks and composite actions are inspected recursively", () => {
  const workflow = `name: Parallel
on: pull_request
jobs:
  lint:
    runs-on: ubuntu-24.04
    steps:
      - parallel:
          - name: Parallel long step
            run: |
${makeScript(27, 14)}
`;
  const wfFindings = checkWorkflowYaml(workflow, ".github/workflows/p.yml");
  assert.equal(wfFindings.length, 1);
  assert.equal(wfFindings[0].step, "Parallel long step");

  const action = `name: Composite
runs:
  using: composite
  steps:
    - name: Long composite step
      shell: bash
      run: |
${makeScript(28)}
`;
  const actionFindings = checkWorkflowYaml(action, ".github/actions/demo/action.yml");
  assert.equal(actionFindings.length, 1);
  assert.equal(actionFindings[0].step, "Long composite step");
});

test("justified inline-run-budget allow comment exempts a step while blank reason does not", () => {
  const allowed = `name: Check
on: pull_request
jobs:
  lint:
    runs-on: ubuntu-24.04
    steps:
      - name: Justified long step
        # inline-run-budget: allow multi-platform bootstrap before checkout
        run: |
${makeScript(28)}
`;
  assert.deepEqual(checkWorkflowYaml(allowed, ".github/workflows/ci.yml"), []);

  const blankReason = `name: Check
on: pull_request
jobs:
  lint:
    runs-on: ubuntu-24.04
    steps:
      - name: Unjustified step
        # inline-run-budget: allow
        run: |
${makeScript(28)}
`;
  assert.equal(checkWorkflowYaml(blankReason, ".github/workflows/ci.yml").length, 1);
});

test("malformed YAML fails closed", () => {
  const findings = checkWorkflowYaml("jobs:\n  bad: [unterminated", ".github/workflows/bad.yml");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "inline-run-unparsable");
});

test("scanRepository inspects workflows and actions under a directory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "inline-run-budget-"));
  try {
    await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
    await writeFile(
      path.join(root, ".github", "workflows", "ci.yml"),
      `name: CI\non: pull_request\njobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n      - name: Run\n        run: echo ok\n`,
    );
    const result = await scanRepository({ root, useGit: false });
    assert.equal(result.filesScanned, 1);
    assert.deepEqual(result.findings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
