import assert from "node:assert/strict";
import test from "node:test";

import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";

const WORKFLOW = ".github/workflows/sample.yml";
const HEADER = ["jobs:", "  build:"];

function blockingRules(...lines) {
  const { blockingFindings } = evaluatePolicyRatchets({
    files: [{ path: WORKFLOW, content: `${lines.join("\n")}\n` }],
    baseFiles: [],
  });
  return blockingFindings.map((finding) => finding.rule);
}

function advisoryRules(...lines) {
  const { advisoryFindings } = evaluatePolicyRatchets({
    files: [{ path: WORKFLOW, content: `${lines.join("\n")}\n` }],
    baseFiles: [],
  });
  return advisoryFindings.map((finding) => finding.rule);
}

const inSteps = (...lines) => [...HEADER, "    steps:", ...lines];
const FOUR_LINES = ["a", "b", "c", "d"].map((name) => `          echo ${name}`);

for (const header of [
  "run: |2",
  "run: |+2",
  "run: >2-",
  "'run': |",
  '"run": |',
  "run : |",
  "run: echo start &&",
  "run:",
]) {
  test(`an inline run over the cap is reported as advisory when written as ${header}`, () => {
    assert.deepEqual(advisoryRules(...inSteps(`      - ${header}`, ...FOUR_LINES)), [
      "max-inline-run-lines",
    ]);
  });
}

test("an anchored run block counts only its content", () => {
  const atLimit = inSteps("      - run: &greet |", ...FOUR_LINES.slice(1));
  assert.deepEqual(blockingRules(...atLimit), []);
  assert.deepEqual(advisoryRules(...atLimit), []);
  assert.deepEqual(blockingRules(...atLimit, "          # zizmor: ignore[template-injection]"), [
    "zero-workflow-comments",
  ]);
  assert.deepEqual(advisoryRules(...atLimit, "          # zizmor: ignore[template-injection]"), [
    "max-inline-run-lines",
  ]);
});

for (const header of ["script: |2", '"script": |', "script: await start();"]) {
  test(`an inline script over the cap is blocked when written as ${header}`, () => {
    const lines = inSteps("      - with:", `          ${header}`);
    const body = FOUR_LINES.map((line) => `  ${line}`);
    assert.deepEqual(blockingRules(...lines, ...body), ["max-inline-script-lines"]);
  });
}

test("keys beside a one-line run are not counted as part of it", () => {
  assert.deepEqual(
    blockingRules(
      ...inSteps("      - run: echo hi", "        env:", "          A: 1", "          B: 2"),
      "          C: 3",
      "          D: 4",
    ),
    [],
  );
});

test("a job, input or defaults block named run, script or uses is not inline code", () => {
  assert.deepEqual(
    blockingRules(
      "on:",
      "  workflow_call:",
      "    inputs:",
      ...["script", "uses"].flatMap((name) => [
        `      ${name}:`,
        "        description: Sample",
        "        required: true",
        "        default: a",
        "        type: string",
      ]),
      "jobs:",
      "  run:",
      "    name: Run",
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 5",
      "    steps:",
      "      - run: echo hi",
    ),
    [],
  );
});

test("an unapproved suppression comment in a quoted run block is blocked", () => {
  assert.deepEqual(
    blockingRules(
      ...inSteps(
        "      - 'run': |",
        "          # actionlint: ignore-next-line",
        "          echo hi",
      ),
    ),
    ["zero-workflow-comments"],
  );
});

for (const [envKey, name] of [
  ["env:", "REPORT: |2"],
  ["env: &shared", "REPORT: |"],
  ['"env":', "REPORT: |"],
  ["env:", "'REPORT': |"],
  ["env:", "report: &text |"],
]) {
  test(`a script in an env block is blocked when written as ${envKey} ${name}`, () => {
    assert.deepEqual(
      blockingRules(
        ...inSteps(`      - ${envKey}`, `          ${name}`, "            #!/usr/bin/env bash"),
      ),
      ["ban-env-scripts"],
    );
  });
}

for (const [value, rule] of [
  ["a && b && c && d && e && f && g && h", "max-if-operators"],
  ["format('{0}{1}', a, b) == 'xy'", "ban-if-format-packing"],
]) {
  test(`${rule} blocks a quoted if key`, () => {
    for (const key of ["if", "'if'", '"if"']) {
      assert.deepEqual(blockingRules(...inSteps(`      - ${key}: ${value}`)), [rule], key);
    }
  });
}

test("key-value expressions under a quoted key allow fallback operators while blocking fromJSON", () => {
  const fallbackLine = `  "group": \${{ a || b || c || d || e || f || g || h }}`;
  assert.deepEqual(blockingRules("concurrency:", fallbackLine), []);
  const fromJsonLine = `  "group": \${{ fromJSON(vars.X) }}`;
  assert.deepEqual(blockingRules("concurrency:", fromJsonLine), ["ban-if-fromjson"]);
});

for (const [call, inputs, quote] of [
  ["workflow_call:", "inputs:", ""],
  ["workflow_call:", "inputs:", '"'],
  ['"workflow_call":', "inputs:", ""],
  ["workflow_call: &call", "'inputs':", "'"],
]) {
  test(`too many inputs are reported as advisory under ${call} ${inputs} with ${quote || "no"} quotes`, () => {
    const names = Array.from({ length: 8 }, (_, index) => `      ${quote}in-${index}${quote}: {}`);
    assert.deepEqual(advisoryRules("on:", `  ${call}`, `    ${inputs}`, ...names), [
      "max-workflow-inputs",
    ]);
  });
}

for (const lines of [
  ['      - "uses": third-party/action@v1'],
  ["      - uses: >-", "          third-party/action@v1"],
  ["      - uses:", "          third-party/action@v1"],
  ["      - {uses: third-party/action@v1}"],
  ["      - { name: Sample, uses: third-party/action@v1 }"],
  ["      - { name: 'a # b', uses: third-party/action@v1 }"],
  ["      - { name: it's, 'uses': 'third-party/action@v1' }"],
  ["      - {", "          name: Sample, uses: third-party/action@v1", "        }"],
  ["      - uses: &pin third-party/action@v1"],
  ["      []", "    parallel: [{ uses: third-party/action@v1 }]"],
]) {
  test(`an unpinned action is blocked when written as ${lines.join(" ").trim()}`, () => {
    assert.deepEqual(blockingRules(...inSteps(...lines)), ["require-sha-pins"]);
  });
}
