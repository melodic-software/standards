import assert from "node:assert/strict";
import test from "node:test";

import { evaluateFunctionParams } from "./lib/code-scanners.mjs";
import {
  evaluateActionShaPins,
  evaluateEnvScripts,
  evaluateIfFormatPacking,
  evaluateInlineRunLines,
  evaluateInlineScriptLines,
  evaluateJobTimeouts,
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

const LINE_SEPARATOR = "\u2028";
const REPEATS = 60_000;
const TABS_BEFORE_VALUE = `${"\t".repeat(REPEATS)}a${LINE_SEPARATOR}b`;
const ANCHOR_OF_HASHES = `&${"!#".repeat(REPEATS)}${LINE_SEPARATOR}x`;

for (const [name, evaluate, content] of [
  ["a run key", evaluateInlineRunLines, `run:${TABS_BEFORE_VALUE}\n`],
  ["a script key", evaluateInlineScriptLines, `script:${TABS_BEFORE_VALUE}\n`],
  ["a uses key", evaluateActionShaPins, `uses:${TABS_BEFORE_VALUE}\n`],
  [
    "a comment in a flow collection",
    evaluateActionShaPins,
    `- { name: a${" #".repeat(REPEATS)}${LINE_SEPARATOR}x }\n`,
  ],
  ["the jobs key", evaluateJobTimeouts, `jobs:${ANCHOR_OF_HASHES}\n`],
  ["a job key", evaluateJobTimeouts, `jobs:\n  build:${ANCHOR_OF_HASHES}\n`],
  [
    "a timeout key",
    evaluateJobTimeouts,
    `jobs:\n  build:\n    timeout-minutes:${TABS_BEFORE_VALUE}\n`,
  ],
  [
    "a timeout expression",
    evaluateJobTimeouts,
    `jobs:\n  build:\n    timeout-minutes: \${{ a${"}} #".repeat(REPEATS)}${LINE_SEPARATOR}x\n`,
  ],
]) {
  test(`a long line with ${name} is read in linear time`, () => {
    assertLinear(name, () => evaluate([{ path: ".github/workflows/ci.yml", content }]));
  });
}

test("a line separator inside a value does not hide its key", () => {
  const findings = evaluateActionShaPins([
    {
      path: ".github/workflows/ci.yml",
      content: `uses: third-party/action@v1${LINE_SEPARATOR}x\n`,
    },
  ]);
  assert.deepEqual(
    findings.map(({ rule, line }) => ({ rule, line })),
    [{ rule: "require-sha-pins", line: 1 }],
  );
});
