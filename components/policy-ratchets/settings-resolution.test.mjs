import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluatePolicyRatchets,
  mergeEvaluations,
  resolvePolicyRatchetSettings,
} from "./lib/evaluator.mjs";

const WORKFLOW = ".github/workflows/sample.yml";
const NO_TIMEOUT = "jobs:\n  build:\n    runs-on: ubuntu-24.04\n";

function blockingRules(input) {
  return evaluatePolicyRatchets(input).blockingFindings.map((finding) => finding.rule);
}

function workflowOfLines(count) {
  const jobs = "jobs:\n  build:\n    timeout-minutes: 5\n";
  return `${jobs}${"\n".repeat(count - 4)}name: Sample\n`;
}

test("a contextBudgetsKb override keeps the default budgets it does not name", () => {
  const files = [{ path: "AGENTS.md", content: "x".repeat(9_000) }];
  assert.deepEqual(blockingRules({ files, ratchets: { contextBudgetsKb: { prompts: 3 } } }), [
    "context-budget",
  ]);
  assert.deepEqual(
    blockingRules({ files, ratchets: { contextBudgetsKb: { "AGENTS.md": 9 } } }),
    [],
  );
});

test("true and false turn a rule on and off", () => {
  const files = [{ path: WORKFLOW, content: NO_TIMEOUT }];
  assert.deepEqual(blockingRules({ files, ratchets: { requireJobTimeout: false } }), []);
  assert.deepEqual(blockingRules({ files, ratchets: { requireJobTimeout: true } }), [
    "require-job-timeout",
  ]);
});

test("requireShaPinsStrict stays a boolean", () => {
  assert.equal(
    resolvePolicyRatchetSettings({ requireShaPinsStrict: true }).requireShaPinsStrict,
    true,
  );
});

test("an unset mode takes the policy.json mode, and an explicit mode wins", () => {
  const files = [{ path: WORKFLOW, content: NO_TIMEOUT }];
  const unchanged = { files, baseFiles: files };
  assert.deepEqual(blockingRules(unchanged), ["require-job-timeout"]);
  assert.deepEqual(blockingRules({ ...unchanged, mode: "auto" }), ["require-job-timeout"]);
  assert.deepEqual(blockingRules({ ...unchanged, ratchets: { mode: "auto" } }), []);
  assert.deepEqual(blockingRules({ ...unchanged, mode: "advisory" }), []);
});

test("the workflow line cap ignores the final newline", () => {
  const ratchets = { maxWorkflowLines: 500 };
  const atCap = workflowOfLines(500);
  assert.equal(atCap.split("\n").length, 501);
  assert.deepEqual(blockingRules({ files: [{ path: WORKFLOW, content: atCap }], ratchets }), []);
  assert.deepEqual(
    blockingRules({ files: [{ path: WORKFLOW, content: atCap.trimEnd() }], ratchets }),
    [],
  );

  const overCap = evaluatePolicyRatchets({
    files: [{ path: WORKFLOW, content: workflowOfLines(501) }],
    ratchets,
  });
  assert.deepEqual(
    overCap.blockingFindings.map((finding) => finding.rule),
    ["max-workflow-lines"],
  );
  assert.match(overCap.blockingFindings[0].message, /501 lines \(max 500\)/u);
});

test("one finding is reported once when base and head set different limits", () => {
  const files = [{ path: "AGENTS.md", content: "one\ntwo\nthree\nfour\n" }];
  const evaluateWithMaxLines = (maxLines) =>
    evaluatePolicyRatchets({ files, ratchets: { contextBudgets: { "AGENTS.md": { maxLines } } } });
  const merged = mergeEvaluations(evaluateWithMaxLines(2), evaluateWithMaxLines(3));
  assert.equal(merged.blockingFindings.length, 1);
});
