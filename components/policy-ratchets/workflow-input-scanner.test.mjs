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

test("a workflow within its own input limit is not flagged above the global limit", () => {
  const findings = evaluateWorkflowAndActionInputs(
    [{ path: OVERRIDDEN, content: workflowWithInputs(13) }],
    7,
    7,
    { [OVERRIDDEN]: 13 },
  );
  assert.deepEqual(findings, []);
});

test("a workflow one input over its own limit is flagged against that limit", () => {
  const findings = evaluateWorkflowAndActionInputs(
    [{ path: OVERRIDDEN, content: workflowWithInputs(14) }],
    7,
    7,
    { [OVERRIDDEN]: 13 },
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.rule, "max-workflow-inputs");
  assert.equal(findings[0]?.file, OVERRIDDEN);
  assert.equal(findings[0]?.actual, 14);
  assert.equal(findings[0]?.limit, 13);
});

test("a workflow's own input limit applies when the global limit is off", () => {
  const findings = evaluateWorkflowAndActionInputs(
    [
      { path: OVERRIDDEN, content: workflowWithInputs(14) },
      { path: OTHER, content: workflowWithInputs(14) },
    ],
    0,
    0,
    { [OVERRIDDEN]: 13 },
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.file, OVERRIDDEN);
  assert.equal(findings[0]?.limit, 13);
});

test("workflows without their own limit keep the global input limit", () => {
  const findings = evaluateWorkflowAndActionInputs(
    [
      { path: OVERRIDDEN, content: workflowWithInputs(8) },
      { path: OTHER, content: workflowWithInputs(8) },
    ],
    7,
    7,
    { [OVERRIDDEN]: 13 },
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.file, OTHER);
  assert.equal(findings[0]?.limit, 7);
});
