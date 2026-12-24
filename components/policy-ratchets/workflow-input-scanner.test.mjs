import assert from "node:assert/strict";
import test from "node:test";

import { evaluateWorkflowAndActionInputs } from "./lib/workflow-scanners.mjs";

const OVERRIDDEN = ".github/workflows/merge-pull-request.yml";
const OTHER = ".github/workflows/other.yml";

function workflowWithInputs(count) {
  const inputs = Array.from(
    { length: count },
    (_, i) => `      i${String(i + 1)}: { type: string }`,
  );
  return ["on:", "  workflow_call:", "    inputs:", ...inputs, ""].join("\n");
}

function evaluateInputs(countsByPath, globalLimit) {
  const files = Object.entries(countsByPath).map(([path, count]) => ({
    path,
    content: workflowWithInputs(count),
  }));
  return evaluateWorkflowAndActionInputs(files, globalLimit, globalLimit, { [OVERRIDDEN]: 13 });
}

test("a workflow within its own input limit is not flagged above the global limit", () => {
  const findings = evaluateInputs({ [OVERRIDDEN]: 13 }, 7);
  assert.deepEqual(findings, []);
});

test("a workflow one input over its own limit is flagged against that limit", () => {
  const findings = evaluateInputs({ [OVERRIDDEN]: 14 }, 7);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.rule, "max-workflow-inputs");
  assert.equal(findings[0]?.file, OVERRIDDEN);
  assert.equal(findings[0]?.actual, 14);
  assert.equal(findings[0]?.limit, 13);
});

test("a workflow's own input limit applies when the global limit is off", () => {
  const findings = evaluateInputs({ [OVERRIDDEN]: 14, [OTHER]: 14 }, 0);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.file, OVERRIDDEN);
  assert.equal(findings[0]?.limit, 13);
});

test("workflows without their own limit keep the global input limit", () => {
  const findings = evaluateInputs({ [OVERRIDDEN]: 8, [OTHER]: 8 }, 7);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.file, OTHER);
  assert.equal(findings[0]?.limit, 7);
});
