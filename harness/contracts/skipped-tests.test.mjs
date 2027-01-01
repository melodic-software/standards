import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { checkSkippedTestsFailInCi } from "./skipped-tests.mjs";

const NODE_TEST = "node --test --config-file=harness/node-test.config.json";

const CASES = [
  [
    "package.json",
    "node-test-without-config",
    [
      '{ "scripts": { "test:a": "node --test a.test.mjs" } }',
      '{ "scripts": { "test:a": "node --test --test-reporter=./harness/test-reporter.mjs a.test.mjs" } }',
    ],
    `{ "scripts": { "test:a": "${NODE_TEST} a.test.mjs" } }`,
  ],
  [
    ".github/workflows/ci.yml",
    "node-test-without-config",
    ["run: node --test a.test.mjs\n", "run: node a.test.mjs\n"],
    `run: ${NODE_TEST} a.test.mjs\n`,
  ],
  [
    ".github/run.ts",
    "node-test-without-config",
    ['run("node", [\n  "--test",\n  "a.test.mjs",\n]);\n'],
    'run("node", [\n  "--test",\n  "--config-file=harness/node-test.config.json",\n  "a.test.mjs",\n]);\n',
  ],
  [
    ".github/run.ts",
    "python-test-without-runner",
    ['run("python3", ["-m", "unittest", "discover"]);\n', 'run("python3", ["-m", "pytest"]);\n'],
    'run("python3", ["harness/run-unittest.py", "discover"]);\n',
  ],
  [
    "tool.test.sh",
    "python-test-without-runner",
    ['python3 -I "$here/test_tool.py"\n'],
    'python3 -I harness/run-unittest.py discover -s "$here" -p test_tool.py\n',
  ],
  [
    "tool.test.sh",
    "silent-tool-guard",
    [
      "if command -v tool >/dev/null 2>&1; then\n  tool\nfi\n",
      "if command -v tool; then\n  if x; then\n    a\n  else\n    b\n  fi\nfi\n",
      "if command -v a; then\n  if command -v b; then\n    b\n  fi\nelse\n  skip_case 'a not installed'\nfi\n",
    ],
    "if command -v tool; then\n  tool\nelse\n  skip_case 'tool not installed'\nfi\nif ! command -v tool; then\n  skip_suite 'tool not installed'\nfi\n",
  ],
];

for (const [file, rule, planted, valid] of CASES) {
  test(`${rule} names a planted command in ${file} and accepts the fixed one`, async (t) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "skipped-tests-contract-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    execFileSync("git", ["init", "-q", root]);
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    for (const content of planted) {
      writeFileSync(path.join(root, file), content);
      const findings = await checkSkippedTestsFailInCi(root);
      assert.deepEqual(
        findings.map((finding) => finding.rule),
        [rule],
        content,
      );
      assert.ok(findings[0].file.startsWith(`${file}:`));
    }
    writeFileSync(path.join(root, file), valid);
    assert.deepEqual(await checkSkippedTestsFailInCi(root), []);
  });
}
