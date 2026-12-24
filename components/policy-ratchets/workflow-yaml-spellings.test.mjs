import assert from "node:assert/strict";
import test from "node:test";

import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";
import { evaluateWorkflowComments } from "./lib/workflow-scanners.mjs";

const WORKFLOW = ".github/workflows/sample.yml";
const HEADER = ["jobs:", "  build:", "    timeout-minutes: 5"];

function blockingRules(...lines) {
  const { blockingFindings } = evaluatePolicyRatchets({
    files: [{ path: WORKFLOW, content: `${lines.join("\n")}\n` }],
    baseFiles: [],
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

test("an anchored run block counts only its content", () => {
  const atLimit = inSteps("      - run: &greet |", ...FOUR_LINES.slice(1));
  assert.deepEqual(blockingRules(...atLimit), []);
  assert.deepEqual(blockingRules(...atLimit, "          # greet"), [
    "max-inline-run-lines",
    "zero-workflow-comments",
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

test("a comment in a quoted run block is blocked", () => {
  assert.deepEqual(
    blockingRules(...inSteps("      - 'run': |", "          # greet", "          echo hi")),
    ["zero-workflow-comments"],
  );
});

for (const script of [
  ["read -r name <<<value"],
  ["mask=$((1 << BITS))"],
  ["cat <<'E-F'", "# data", "E-F"],
  ["cat <<\\EOF", "# data", "EOF"],
]) {
  test(`only the comment after ${script.join(" ")} is blocked`, () => {
    const lines = [...script, "# greet"].map((line) => `          ${line}`);
    const content = inSteps("      - run: |", ...lines).join("\n");
    const findings = evaluateWorkflowComments([{ path: WORKFLOW, content }], "error");
    assert.deepEqual(
      findings.map(({ line }) => line),
      [content.split("\n").length],
    );
  });
}

for (const [value, rules] of [
  ["Don't stop # greet", ["zero-workflow-comments"]],
  ["'it''s # one'", []],
  ['"a \\" # b"', []],
  ["!!str 'a # b'", []],
  ['{"include":[{"name":"C # x"}]}', []],
  ["\"Post the heading and\n  the 'Fixes # one' line\"", []],
  ["'one\n  say \"a # b\" three' # greet", ["zero-workflow-comments"]],
  ["one\n  'two # greet", ["zero-workflow-comments"]],
  ["one # it: 'greet\ndescription: two # greet", Array(2).fill("zero-workflow-comments")],
  ["one\n'a # b': two", []],
]) {
  test(`the name ${value} has ${rules.length} comments`, () => {
    assert.deepEqual(blockingRules(`name: ${value}`), rules);
  });
}

for (const line of [
  "if: a && b # c && d && fromJSON(e)",
  `name: \${{ a }} # \${{ b && c && d && fromJSON(e) }}`,
]) {
  test(`only the comment is blocked in ${line}`, () => {
    assert.deepEqual(blockingRules(...inSteps(`      - ${line}`)), ["zero-workflow-comments"]);
  });
}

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
  ["a && b && c && d && e && f", "max-if-operators"],
  ["format('{0}{1}', a, b) == 'xy'", "ban-if-format-packing"],
]) {
  test(`${rule} blocks a quoted if key`, () => {
    for (const key of ["if", "'if'", '"if"']) {
      assert.deepEqual(blockingRules(...inSteps(`      - ${key}: ${value}`)), [rule], key);
    }
  });
}

test("too many operators under a quoted key are blocked", () => {
  const line = `  "group": \${{ a && b && c && d && e && f }}`;
  assert.deepEqual(blockingRules("concurrency:", line), ["max-if-operators"]);
});

for (const [call, inputs, quote] of [
  ["workflow_call:", "inputs:", ""],
  ["workflow_call:", "inputs:", '"'],
  ['"workflow_call":', "inputs:", ""],
  ["workflow_call: &call", "'inputs':", "'"],
]) {
  test(`too many inputs are blocked under ${call} ${inputs} with ${quote || "no"} quotes`, () => {
    const names = Array.from({ length: 8 }, (_, index) => `      ${quote}in-${index}${quote}: {}`);
    assert.deepEqual(blockingRules("on:", `  ${call}`, `    ${inputs}`, ...names), [
      "max-workflow-inputs",
    ]);
  });
}

for (const lines of [
  ['  "build":', "    steps: []"],
  ["  'build':", "    steps: []"],
  ["  build: &build", "    steps: []"],
  ["  build:", "    timeout-minutes:", "    steps: []"],
  ["  build:", "    timeout-minutes: 0", "    steps: []"],
  ...["0.0", '"0"', "-1", "''", '""', "~", "null", "false", "0x0", "!!int 0", "&t 0", "*t"].map(
    (value) => ["  build:", `    timeout-minutes: ${value}`, "    steps: []"],
  ),
  ["  build:", "    timeout-minutes:", "      0", "    steps: []"],
  ["  build: { runs-on: ubuntu-24.04, steps: [] }"],
]) {
  test(`a job without a positive timeout is blocked when written as ${lines.join(" ")}`, () => {
    assert.deepEqual(blockingRules("jobs:", ...lines), ["require-job-timeout"]);
  });
}

for (const lines of [
  ["jobs: &jobs", "  build:", "    steps: []"],
  ["jobs: { build: { steps: [] } }"],
]) {
  test(`a missing timeout is blocked under ${lines[0]}`, () => {
    assert.deepEqual(blockingRules(...lines), ["require-job-timeout"]);
  });
}

for (const lines of [
  ["    timeout-minutes: 0.5"],
  ["    timeout-minutes: '10'"],
  ["    timeout-minutes: &limit 10"],
  ["    timeout-minutes:", "      10"],
  ["    timeout-minutes: >-", `      \${{ inputs.timeout }}`],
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
