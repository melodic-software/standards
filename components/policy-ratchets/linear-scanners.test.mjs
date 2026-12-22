import assert from "node:assert/strict";
import test from "node:test";

import { evaluateFunctionParams } from "./lib/code-scanners.mjs";
import {
  evaluateEnvScripts,
  evaluateIfFormatPacking,
  evaluateWorkflowComments,
  evaluateWorkflowIfComplexity,
} from "./lib/workflow-scanners.mjs";

const LINEAR_BUDGET_MS = 1000;

function assertLinear(label, fn) {
  fn();
  const started = performance.now();
  fn();
  const elapsedMs = performance.now() - started;
  assert.ok(
    elapsedMs < LINEAR_BUDGET_MS,
    `${label} exceeded ${LINEAR_BUDGET_MS}ms linear budget (${elapsedMs.toFixed(2)}ms)`,
  );
}

test("policy-ratchet scanners stay linear on adversarial CodeQL ReDoS witnesses", () => {
  assertLinear("param-scanner", () => {
    evaluateFunctionParams([{ path: "a.ts", content: `function${"\t".repeat(20_000)}!` }]);
  });

  assertLinear("workflow-ast-scanner", () => {
    evaluateEnvScripts([
      {
        path: ".github/workflows/ci.yml",
        content: `env:\n  SCRIPT: |\n    if${"\t".repeat(10_000)}!\n`,
      },
    ]);
    evaluateWorkflowIfComplexity(
      [
        {
          path: ".github/workflows/ci.yml",
          content: `if:${"\t".repeat(10_000)}\nrun: ${"${{{{a".repeat(5_000)}\nvalue: ${"${{{{a".repeat(5_000)}\n`,
        },
      ],
      2,
    );
    evaluateIfFormatPacking(
      [
        {
          path: ".github/workflows/ci.yml",
          content: `if: ${"format('".repeat(5_000)}\nif: format('${"{0}".repeat(5_000)}')\n`,
        },
      ],
      "error",
    );
  });

  assertLinear("workflow-comment-scanner", () => {
    evaluateWorkflowComments(
      [
        {
          path: ".github/workflows/ci.yml",
          content: `uses: a/b@${"a".repeat(40)} # v1${".0".repeat(5_000)}!\n`,
        },
      ],
      "error",
    );
  });
});
