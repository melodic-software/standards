import assert from "node:assert/strict";
import test from "node:test";

import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";

const WORKFLOW = ".github/workflows/sample.yml";
const HEADER = ["jobs:", "  build:", "    timeout-minutes: 5"];

function blockingRules(...lines) {
  const { blockingFindings } = evaluatePolicyRatchets({
    files: [{ path: WORKFLOW, content: `${lines.join("\n")}\n` }],
  });
  return blockingFindings.map((finding) => finding.rule);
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
  test(`an inline run over the cap is blocked when written as ${header}`, () => {
    assert.deepEqual(blockingRules(...inSteps(`      - ${header}`, ...FOUR_LINES)), [
      "max-inline-run-lines",
    ]);
  });
}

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

test("a comment in a quoted run block is blocked", () => {
  assert.deepEqual(
    blockingRules(...inSteps("      - 'run': |", "          # greet", "          echo hi")),
    ["zero-workflow-comments"],
  );
});

test("a script in an env block with an indentation indicator is blocked", () => {
  assert.deepEqual(
    blockingRules(
      ...inSteps("      - env:", "          REPORT: |2", "            #!/usr/bin/env bash"),
    ),
    ["ban-env-scripts"],
  );
});

for (const lines of [
  ['  "build":', "    steps: []"],
  ["  'build':", "    steps: []"],
  ["  build: &build", "    steps: []"],
  ["  build:", "    timeout-minutes:", "    steps: []"],
  ["  build:", "    timeout-minutes: 0", "    steps: []"],
  ["  build:", '    timeout-minutes: "0"', "    steps: []"],
]) {
  test(`a job without a positive timeout is blocked when written as ${lines.join(" ")}`, () => {
    assert.deepEqual(blockingRules("jobs:", ...lines), ["require-job-timeout"]);
  });
}

for (const lines of [
  ["    timeout-minutes: 0.5"],
  [`    timeout-minutes: \${{ inputs.timeout }}`],
  ['    "timeout-minutes": 10'],
  ['    "uses": ./.github/workflows/reusable.yml'],
]) {
  test(`a job passes with ${lines.join(" ").trim()}`, () => {
    assert.deepEqual(blockingRules("jobs:", '  "build":', ...lines), []);
  });
}

for (const lines of [
  ['      - "uses": third-party/action@v1'],
  ["      - uses: >-", "          third-party/action@v1"],
  ["      - uses:", "          third-party/action@v1"],
  ["      - {uses: third-party/action@v1}"],
  ["      - { name: Sample, uses: third-party/action@v1 }"],
]) {
  test(`an unpinned action is blocked when written as ${lines.join(" ").trim()}`, () => {
    assert.deepEqual(blockingRules(...inSteps(...lines)), ["require-sha-pins"]);
  });
}
