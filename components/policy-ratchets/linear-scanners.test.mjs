import assert from "node:assert/strict";
import test from "node:test";

import { evaluateCantFailTests } from "./lib/cant-fail-scanners.mjs";
import { evaluateFunctionParams } from "./lib/code-scanners.mjs";
import { evaluateJobTimeouts } from "./lib/job-timeouts.mjs";
import { evaluateActionShaPins } from "./lib/sha-pins.mjs";
import { scanConfigSuppressions } from "./lib/suppression-configs.mjs";
import { scanInlineSuppressions } from "./lib/suppression-scanner.mjs";
import { evaluateHermeticTestCommits } from "./lib/test-commits.mjs";
import {
  evaluateEnvScripts,
  evaluateIfFormatPacking,
  evaluateInlineRunLines,
  evaluateInlineScriptLines,
  evaluateWorkflowAndActionInputs,
  evaluateWorkflowComments,
  evaluateWorkflowIfComplexity,
} from "./lib/workflow-scanners.mjs";
import { readSteps } from "./lib/workflow-steps.mjs";
import { assertLinearGrowth } from "./linear-growth.mjs";

const LINE_SEPARATOR = "\u2028";
const LONG_LINE = 60_000;
const WORKFLOW = ".github/workflows/ci.yml";
const PROJECT = "App.csproj";
const GOLANGCI = ".golangci.yml";
const tabsBeforeValue = (size) => `${"\t".repeat(size)}a${LINE_SEPARATOR}b`;
const anchorOfHashes = (size) => `&${"!#".repeat(size)}${LINE_SEPARATOR}x`;
const inFile = (path, scanner, ...options) => ({
  scanner,
  scan: (content) => scanner([{ path, content }], ...options),
});
const inWorkflow = (scanner, ...options) => inFile(WORKFLOW, scanner, ...options);
const inConfig = (file) => ({
  scanner: scanConfigSuppressions,
  scan: (content) => scanConfigSuppressions(file, content),
});
const inLineOf = (file) => ({
  scanner: scanInlineSuppressions,
  scan: (content) => scanInlineSuppressions(file, content),
});
const inTypeScript = inFile("a.ts", evaluateFunctionParams);
const inGoTest = inFile("a_test.go", evaluateCantFailTests);
const inShellTest = inFile("a.test.sh", evaluateHermeticTestCommits, "error");
const inSteps = { scanner: readSteps };

const REPEATED_TEXTS = [
  [PROJECT, 5_000, "", ["<a ", "<NoWarn ", '<a "', "<Rule Action='None' ", "NoWarn ", "<a>b;c\n"]],
  [PROJECT, 3_000, "<NoWarn>", ["$(("]],
  [PROJECT, 100_000, "<", ["a"]],
  [".editorconfig", 10_000, "", ["[a]] ", "[\\#", "[*.cs]\n"]],
  [GOLANGCI, 2_000, "a: [", ["b,\n", "a: [b]\n", "a: |\n", "a ", "a:", "'"]],
  [
    GOLANGCI,
    2_000,
    "linters:\n  exclusions:\n    rules:\n",
    ["      - path: a.go\n        linters: [mnd]\n"],
  ],
].flatMap(([file, size, start, texts]) =>
  texts.map((text) => [
    `${JSON.stringify(start)} and many ${JSON.stringify(text)} in ${file}`,
    inConfig(file),
    (repeats) => start + text.repeat(repeats),
    size,
  ]),
);

for (const [name, reader, contentOfSize, size = LONG_LINE] of [
  ...REPEATED_TEXTS,
  ...[
    ["a.ts", "/* biome-ignore lint/a/b: x */ "],
    ["a.java", '@SuppressWarnings("a") /* x */ '],
  ].map(([file, text]) => [
    `${JSON.stringify(text)} many times on one line of ${file}`,
    inLineOf(file),
    (repeats) => text.repeat(repeats),
    4_000,
  ]),
  ["tabs after function", inTypeScript, (n) => `function${"\t".repeat(n)}!`, 20_000],
  [
    "tabs after if in an env script",
    inWorkflow(evaluateEnvScripts),
    (n) => `env:\n  SCRIPT: |\n    if${"\t".repeat(n)}!\n`,
    10_000,
  ],
  [
    "tabs after an if key and unclosed expressions",
    inWorkflow(evaluateWorkflowIfComplexity, 2),
    (n) => `if:${"\t".repeat(2 * n)}\nrun: ${"${{{{a".repeat(n)}\nvalue: ${"${{{{a".repeat(n)}\n`,
    5_000,
  ],
  [
    "unclosed format calls and many format fields",
    inWorkflow(evaluateIfFormatPacking, "error"),
    (n) => `if: ${"format('".repeat(n)}\nif: format('${"{0}".repeat(n)}')\n`,
    5_000,
  ],
  [
    "a long version comment",
    inWorkflow(evaluateWorkflowComments, "error"),
    (n) => `uses: a/b@${"a".repeat(40)} # v1${".0".repeat(n)}!\n`,
    5_000,
  ],
  ["a run key", inWorkflow(evaluateInlineRunLines), (n) => `run:${tabsBeforeValue(n)}\n`],
  ["a script key", inWorkflow(evaluateInlineScriptLines), (n) => `script:${tabsBeforeValue(n)}\n`],
  ["a uses key", inWorkflow(evaluateActionShaPins), (n) => `uses:${tabsBeforeValue(n)}\n`],
  [
    "a comment in a flow collection",
    inWorkflow(evaluateActionShaPins),
    (n) => `- { name: a${" #".repeat(n)}${LINE_SEPARATOR}x }\n`,
  ],
  ["the jobs key", inWorkflow(evaluateJobTimeouts), (n) => `jobs:${anchorOfHashes(n)}\n`],
  ["the env key", inWorkflow(evaluateEnvScripts), (n) => `env:${anchorOfHashes(n)}\n`],
  ["a job key", inWorkflow(evaluateJobTimeouts), (n) => `jobs:\n  build:${anchorOfHashes(n)}\n`],
  [
    "a timeout key",
    inWorkflow(evaluateJobTimeouts),
    (n) => `jobs:\n  build:\n    timeout-minutes:${tabsBeforeValue(n)}\n`,
  ],
  [
    "a timeout expression",
    inWorkflow(evaluateJobTimeouts),
    (n) =>
      `jobs:\n  build:\n    timeout-minutes:\n      \${{ a${"}} #".repeat(n)}${LINE_SEPARATOR}x\n`,
  ],
  ["a step key", inSteps, (n) => `run:${tabsBeforeValue(n)}\n`],
  ["a list item", inSteps, (n) => `-${tabsBeforeValue(n)}\n`],
  [
    "a Go condition",
    inGoTest,
    (n) => `func TestA(t *testing.T) {\n\tif x != 1 {${tabsBeforeValue(n)} }\n\tt.Fatal(1)\n}\n`,
  ],
  [
    "a comment in a Gitleaks ignore file",
    inConfig(".gitleaksignore"),
    (n) => `a:rule:1${" #".repeat(n)}${LINE_SEPARATOR}x\n`,
  ],
  [
    "many repeated global git flags without commit",
    inShellTest,
    (n) => `git${" --a".repeat(n)}\n`,
    10_000,
  ],
  [
    "many repeated -c flags without commit",
    inShellTest,
    (n) => `git${" -c x=1".repeat(n)}\n`,
    10_000,
  ],
  ["repeated git -c git without commit", inShellTest, (n) => `git${" -c git".repeat(n)}\n`, 10_000],
  [
    "import followed by many spaces in a JS test",
    inFile("a.test.mjs", evaluateHermeticTestCommits, "error"),
    (n) => `import${" ".repeat(n)}!\ngit(dir, ${JSON.stringify("com" + "mit")}, "-m", "x");\n`,
    20_000,
  ],
]) {
  test(`${reader.scanner.name} reads text with ${name} in linear time`, () => {
    assertLinearGrowth(name, { ...reader, contentOfSize, size });
  });
}

test("a scanner with a quadratic regular expression is refused", () => {
  const findsMark = (content) => /\t+!/u.test(content);
  const contentOfSize = (n) => "\t".repeat(n);
  const options = { scanner: findsMark, contentOfSize, size: 4_000 };
  assert.throws(() => assertLinearGrowth("tabs", options), {
    message: /^findsMark, tabs: 4 times the input took/u,
  });
});

test("an input that does not grow with its size is refused", () => {
  const options = { scanner: readSteps, contentOfSize: () => "\t".repeat(4_000), size: 4_000 };
  assert.throws(() => assertLinearGrowth("tabs", options), {
    message: /^readSteps, tabs: contentOfSize\(size\) is 1\.00 times as long/u,
  });
});

const summarize = (findings) => findings.map(({ rule, line }) => `${String(line)} ${rule}`);

for (const [name, separator] of [
  ["a carriage return", "\r"],
  ["U+2028", "\u2028"],
  ["U+2029", "\u2029"],
]) {
  test(`${name} inside a value does not hide its key`, () => {
    const content = `uses: third-party/action@v1${separator}x\n`;
    assert.deepEqual(summarize(inWorkflow(evaluateActionShaPins).scan(content)), [
      "1 require-sha-pins",
    ]);
  });

  test(`${name} in the comment of the jobs key does not hide the jobs`, () => {
    const content = `jobs: #${separator}x\n  build:\n    runs-on: x\n`;
    assert.deepEqual(summarize(inWorkflow(evaluateJobTimeouts).scan(content)), [
      "2 require-job-timeout",
    ]);
  });

  test(`an action after a comment and ${name} is reported`, () => {
    const content = `- { name: a #${separator}, uses: third-party/action@v1 }\n`;
    assert.deepEqual(summarize(inWorkflow(evaluateActionShaPins).scan(content)), [
      "1 require-sha-pins",
    ]);
  });

  for (const [place, value] of [
    ["the line of its key", `5 #${separator}x`],
    ["the next line", `\n      5 #${separator}x`],
  ]) {
    test(`a timeout with ${name} in its comment on ${place} is reported`, () => {
      const content = `jobs:\n  build:\n    timeout-minutes: ${value}\n`;
      assert.deepEqual(summarize(inWorkflow(evaluateJobTimeouts).scan(content)), [
        "2 require-job-timeout",
      ]);
    });
  }

  test(`a variable named env with ${name} in its comment does not hide the next script`, () => {
    const content = `env:\n  env: #${separator}x\n  SCRIPT: |\n    set -e\n`;
    assert.deepEqual(summarize(inWorkflow(evaluateEnvScripts).scan(content)), [
      "3 ban-env-scripts",
    ]);
  });

  test(`an inputs key with ${name} in its comment does not end the search for inputs`, () => {
    const names = Array.from({ length: 30 }, (_, index) => `        i${String(index)}:\n`).join("");
    const content = `on:\n  workflow_call:\n    inputs: #${separator}x\n    secrets:\n      inputs:\n${names}`;
    assert.deepEqual(summarize(inWorkflow(evaluateWorkflowAndActionInputs).scan(content)), [
      "5 max-workflow-inputs",
    ]);
  });
}
