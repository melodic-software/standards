import assert from "node:assert/strict";
import test from "node:test";

import { evaluateCantFailTests } from "./lib/cant-fail-scanners.mjs";
import { evaluateFunctionParams } from "./lib/code-scanners.mjs";
import { scanConfigSuppressions } from "./lib/suppression-configs.mjs";
import {
  evaluateActionShaPins,
  evaluateEnvScripts,
  evaluateIfFormatPacking,
  evaluateInlineRunLines,
  evaluateInlineScriptLines,
  evaluateJobTimeouts,
  evaluateWorkflowAndActionInputs,
  evaluateWorkflowComments,
  evaluateWorkflowIfComplexity,
} from "./lib/workflow-scanners.mjs";
import { readSteps } from "./lib/workflow-steps.mjs";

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

  assertLinear("project-file-scanner", () => {
    for (const text of ["<a ", "<NoWarn ", '<a "', "<Rule Action='None' ", "NoWarn ", "<a>b;c\n"]) {
      scanConfigSuppressions("App.csproj", text.repeat(5_000));
    }
    scanConfigSuppressions("App.csproj", `<${"a".repeat(100_000)}`);
    scanConfigSuppressions("App.csproj", `<NoWarn>${"$((".repeat(3_000)}`);
  });

  assertLinear("analyzer-config-scanner", () => {
    for (const text of ["[a]] ", "[\\#", "[*.cs]\n"]) {
      scanConfigSuppressions(".editorconfig", text.repeat(10_000));
    }
  });

  assertLinear("golangci-config-scanner", () => {
    const rules = "      - path: a.go\n        linters: [mnd]\n".repeat(2_000);
    scanConfigSuppressions(".golangci.yml", `linters:\n  exclusions:\n    rules:\n${rules}`);
    for (const text of ["b,\n", "a: [b]\n", "a: |\n", "a ", "a:", "'"]) {
      scanConfigSuppressions(".golangci.yml", `a: [${text.repeat(2_000)}`);
    }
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
const WORKFLOW = ".github/workflows/ci.yml";
const inWorkflow = (evaluate) => (content) => evaluate([{ path: WORKFLOW, content }]);
const inGoTest = (content) => evaluateCantFailTests([{ path: "a_test.go", content }]);
const inGitleaksIgnore = (content) => scanConfigSuppressions(".gitleaksignore", content);

for (const [name, evaluate, content] of [
  ["a run key", inWorkflow(evaluateInlineRunLines), `run:${TABS_BEFORE_VALUE}\n`],
  ["a script key", inWorkflow(evaluateInlineScriptLines), `script:${TABS_BEFORE_VALUE}\n`],
  ["a uses key", inWorkflow(evaluateActionShaPins), `uses:${TABS_BEFORE_VALUE}\n`],
  [
    "a comment in a flow collection",
    inWorkflow(evaluateActionShaPins),
    `- { name: a${" #".repeat(REPEATS)}${LINE_SEPARATOR}x }\n`,
  ],
  ["the jobs key", inWorkflow(evaluateJobTimeouts), `jobs:${ANCHOR_OF_HASHES}\n`],
  ["the env key", inWorkflow(evaluateEnvScripts), `env:${ANCHOR_OF_HASHES}\n`],
  ["a job key", inWorkflow(evaluateJobTimeouts), `jobs:\n  build:${ANCHOR_OF_HASHES}\n`],
  [
    "a timeout key",
    inWorkflow(evaluateJobTimeouts),
    `jobs:\n  build:\n    timeout-minutes:${TABS_BEFORE_VALUE}\n`,
  ],
  [
    "a timeout expression",
    inWorkflow(evaluateJobTimeouts),
    `jobs:\n  build:\n    timeout-minutes:\n      \${{ a${"}} #".repeat(REPEATS)}${LINE_SEPARATOR}x\n`,
  ],
  ["a step key", readSteps, `run:${TABS_BEFORE_VALUE}\n`],
  ["a list item", readSteps, `-${TABS_BEFORE_VALUE}\n`],
  [
    "a Go condition",
    inGoTest,
    `func TestA(t *testing.T) {\n\tif x != 1 {${TABS_BEFORE_VALUE} }\n\tt.Fatal(1)\n}\n`,
  ],
  [
    "a comment in a Gitleaks ignore file",
    inGitleaksIgnore,
    `a:rule:1${" #".repeat(REPEATS)}${LINE_SEPARATOR}x\n`,
  ],
]) {
  test(`a long line with ${name} is read in linear time`, () => {
    assertLinear(name, () => evaluate(content));
  });
}

const summarize = (findings) => findings.map(({ rule, line }) => `${String(line)} ${rule}`);

for (const [name, separator] of [
  ["a carriage return", "\r"],
  ["U+2028", "\u2028"],
  ["U+2029", "\u2029"],
]) {
  test(`${name} inside a value does not hide its key`, () => {
    const content = `uses: third-party/action@v1${separator}x\n`;
    assert.deepEqual(summarize(inWorkflow(evaluateActionShaPins)(content)), ["1 require-sha-pins"]);
  });

  test(`${name} in the comment of the jobs key does not hide the jobs`, () => {
    const content = `jobs: #${separator}x\n  build:\n    runs-on: x\n`;
    assert.deepEqual(summarize(inWorkflow(evaluateJobTimeouts)(content)), [
      "2 require-job-timeout",
    ]);
  });

  test(`an action after a comment and ${name} is reported`, () => {
    const content = `- { name: a #${separator}, uses: third-party/action@v1 }\n`;
    assert.deepEqual(summarize(inWorkflow(evaluateActionShaPins)(content)), ["1 require-sha-pins"]);
  });

  for (const [place, value] of [
    ["the line of its key", `5 #${separator}x`],
    ["the next line", `\n      5 #${separator}x`],
  ]) {
    test(`a timeout with ${name} in its comment on ${place} is reported`, () => {
      const content = `jobs:\n  build:\n    timeout-minutes: ${value}\n`;
      assert.deepEqual(summarize(inWorkflow(evaluateJobTimeouts)(content)), [
        "2 require-job-timeout",
      ]);
    });
  }

  test(`a variable named env with ${name} in its comment does not hide the next script`, () => {
    const content = `env:\n  env: #${separator}x\n  SCRIPT: |\n    set -e\n`;
    assert.deepEqual(summarize(inWorkflow(evaluateEnvScripts)(content)), ["3 ban-env-scripts"]);
  });

  test(`an inputs key with ${name} in its comment does not end the search for inputs`, () => {
    const names = Array.from({ length: 30 }, (_, index) => `        i${String(index)}:\n`).join("");
    const content = `on:\n  workflow_call:\n    inputs: #${separator}x\n    secrets:\n      inputs:\n${names}`;
    assert.deepEqual(summarize(inWorkflow(evaluateWorkflowAndActionInputs)(content)), [
      "5 max-workflow-inputs",
    ]);
  });
}
