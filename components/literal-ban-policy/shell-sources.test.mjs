import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { LineCounter, parseDocument } from "yaml";

import { assertLinearGrowth } from "../policy-ratchets/linear-growth.mjs";
import { compileRules, scanFileContent } from "./check-literal-bans.mjs";
import { DEFAULT_POLICY_PATH } from "./lib/exceptions.mjs";
import { readShellScripts } from "./lib/shell-sources.mjs";
import { SourceText } from "./lib/source-text.mjs";
import { readYaml } from "./lib/yaml-reader.mjs";

const WORKFLOW = ".github/workflows/sample.yml";
const STEPS = "jobs:\n  build:\n    steps:\n";
const RULES = compileRules(JSON.parse(await readFile(DEFAULT_POLICY_PATH, "utf8")));
const linesOf = (ruleId, content) =>
  scanFileContent(content, WORKFLOW, RULES).flatMap(({ rule, line }) =>
    rule === ruleId ? [line] : [],
  );

test("the YAML reader yields the text and the first line that the yaml package yields", () => {
  const values = [
    "a # b",
    "a#b 'c' \"d\" https://e.f/g",
    "a\n          b # c\n",
    "\n          a\n\n          b",
    "'a ''b''\n\n          c' # d",
    '"a \\"b\\" \\x41\\u00e9\\t\\\n          c\\\\\n\n          d" # e',
    "!!str a",
    "&a 'b'",
    ...["|", "|-", "|+", ">", ">-", ">+", ">2", "|2- # a"].map(
      (header) =>
        `${header}\n\n            a\n            b\n              c\n\n\n            d # e\n          # f\n`,
    ),
    ...["|", ">-"].map((header) => `${header}\n          a\n         # b\n`),
  ];
  const steps = values.map((value) => `      - name: a\n        run: ${value}\n`);
  const flows = [
    "{ run: a b, name: c }",
    '{"run":"a, b","env":{"run":"c"}}',
    "{ run: a\n         b }",
    "{ run: a\n\n         b\n         c\n\n\n         d }",
    "{ run: a\n   \n         b, name: c }",
  ];
  const text = `${STEPS}${steps.join("")}${flows.map((flow) => `      - ${flow}\n`).join("")}`;
  const counter = new LineCounter();
  const document = parseDocument(text, { lineCounter: counter });
  assert.deepEqual(document.errors, []);
  const expected = document.getIn(["jobs", "build", "steps"]).items.map((step) => {
    const run = step.get("run", true);
    const { line } = counter.linePos(run.range[0]);
    return [run.value.trimEnd(), run.type.startsWith("BLOCK") ? line + 1 : line];
  });
  const actual = readShellScripts(text, WORKFLOW).map(({ source }) => [
    source.text.trimEnd(),
    source.lineAt(0),
  ]);
  assert.equal(actual.length, values.length + flows.length);
  assert.deepEqual(actual, expected);
});

test("a flow sequence holds a single pair as a mapping, as the yaml package reads it", () => {
  const toPlain = (node) => {
    if (node instanceof SourceText) return node.text;
    if (Array.isArray(node)) return node.map(toPlain);
    if (!(node instanceof Map)) return node;
    return Object.fromEntries([...node].map(([key, value]) => [key, toPlain(value)]));
  };
  for (const text of [
    "[run: echo hello]",
    "[run: a, b, {run: c}, name: d]",
    `["run": a, 'run':b, "run"]`,
    "[run: [a, b], run: {c: d}, run: ]",
    "[a:b, https://c.d/e, f: g:h]",
    "[run: a\n\n  b, c\n\n\n  d\n  e]",
    "[&x run: a, *x , &y b, *y ]",
    `[run: rm -rf\n  "$a/x" 'b'\n  &c *d\n  !e, f]`,
  ]) {
    assert.deepEqual(toPlain(readYaml(text)), parseDocument(text).toJS(), text);
  }
  const [rule, command] = ["rm-unguarded-variable-path", "rm -rf $work/x"];
  assert.deepEqual(linesOf(rule, `jobs:\n  a:\n    steps: [run: ${command}]\n`), [3]);
  const folded = `jobs:\n  a:\n    steps: [{ run: echo\n\n      ${command} }]\n`;
  assert.deepEqual(linesOf(rule, folded), [5]);
});

test("a step that jobs share is read once for each shell, in every order of the jobs", () => {
  const step = "x: &step\n  run: $r = irm x | iex; rm -rf $work/y\n";
  const list = "x: &steps\n  - run: $r = irm x | iex; rm -rf $work/y\n";
  const jobs = {
    linux: "    runs-on: ubuntu-24.04\n",
    windows: "    runs-on: windows-2025\n",
    python: "    defaults: { run: { shell: python } }\n",
  };
  const orders = [
    ["linux", "windows", "python"],
    ["windows", "python", "linux"],
    ["python", "linux", "windows"],
  ];
  for (const [shared, steps] of [
    [step, "    steps: [*step ]\n"],
    [list, "    steps: *steps\n"],
  ]) {
    for (const order of orders) {
      const text = `${shared}jobs:\n${order.map((name) => `  ${name}:\n${jobs[name]}${steps}`).join("")}`;
      const kinds = readShellScripts(text, WORKFLOW).map(({ isPowerShell }) => isPowerShell);
      assert.equal(kinds.length, 2, text);
      assert.deepEqual(new Set(kinds), new Set([false, true]), text);
      assert.deepEqual(linesOf("remote-script-pipe-shell", text), [2], text);
      assert.deepEqual(linesOf("rm-unguarded-variable-path", text), [2], text);
    }
  }
});

test("a runner label selects PowerShell as a scalar, in a list and in a mapping", () => {
  const isPowerShell = (runsOn) => {
    const text = `jobs:\n  a:\n    runs-on: ${runsOn}\n    steps:\n      - run: a\n`;
    return readShellScripts(text, WORKFLOW)[0].isPowerShell;
  };
  for (const runsOn of [
    "windows-2025",
    "[windows-2025]",
    "[self-hosted, Windows, x64]",
    "\n      - windows-2025",
    "{ labels: windows-2025 }",
    "{ group: big, labels: [windows-2025] }",
    "\n      labels:\n        - windows-2025",
  ]) {
    assert.equal(isPowerShell(runsOn), true, runsOn);
  }
  for (const runsOn of [
    "ubuntu-24.04",
    "[self-hosted, linux]",
    "{ group: windows-runners }",
    "{ group: windows, labels: [ubuntu-24.04] }",
    "[]",
  ]) {
    assert.equal(isPowerShell(runsOn), false, runsOn);
  }
});

test("a source text names the line of an offset before the last one", () => {
  const source = SourceText.fromLines("a\nb\n\nc\nd", 7);
  const lines = [0, 2, 4, 5, 7].map((offset) => [offset, source.lineAt(offset)]);
  for (const [offset, line] of [...lines, ...lines.toReversed(), lines[3], lines[1], lines[4]]) {
    assert.equal(source.lineAt(offset), line, String(offset));
  }
  assert.deepEqual(
    lines.map(([, line]) => line),
    [7, 8, 9, 10, 11],
  );
});

test("a default shell or a runner label list that many jobs or steps share is read once", () => {
  const half = (size, text) => text.repeat(Math.ceil(size / 2 / text.length));
  const step = "      - run: rm\n";
  const jobs = (size, job) => {
    let count = 0;
    const text = half(size, `  job:\n${job}    steps: [run: rm]\n`);
    return text.replaceAll("job:", () => {
      count += 1;
      return `${count}:`;
    });
  };
  const contents = {
    "default shell of a job": (size) =>
      `jobs:\n  a:\n    defaults: { run: { shell: "${half(size, "powershel ")}" } }\n    steps:\n${half(size, step)}`,
    "default shell of a workflow": (size) =>
      `defaults: { run: { shell: "${half(size, "powershel ")}" } }\njobs:\n${jobs(size, "")}`,
    "runner labels": (size) =>
      `x: &x [${half(size, "a, ")}]\njobs:\n${jobs(size, "    runs-on: { labels: *x }\n")}`,
  };
  for (const [label, contentOfSize] of Object.entries(contents)) {
    assertLinearGrowth(label, {
      scanner: readShellScripts,
      scan: (content) => readShellScripts(content, WORKFLOW),
      contentOfSize,
      size: 256 * 1024,
    });
  }
});
