import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

const NODE_TEST = ["--test", "--config-file=harness/node-test.config.json"];
const REPOSITORY = path.resolve(import.meta.dirname, "..");

const RUNNERS = {
  "node --test": {
    file: "planted.test.mjs",
    command: (folder) => [process.execPath, ...NODE_TEST, path.join(folder, "planted.test.mjs")],
    suite: (body) => `import assert from "node:assert/strict";
import test from "node:test";
test("runs", () => assert.equal(1, 1));
${body}`,
    passing: 'test("not skipped", { skip: false }, () => assert.equal(1, 1));\n',
    failing: 'test("breaks", () => assert.equal(1, 2));\n',
    left: {
      "an option": 'test("planted", { skip: "sample is not installed" }, () => {});\n',
      "a call": 'test("planted", (t) => t.skip("sample is not installed"));\n',
      "a subtest":
        'test("outer", (t) => t.test("planted", { skip: "sample is not installed" }, () => {}));\n',
      "a todo": 'test("planted", { todo: "sample is not installed" }, () => assert.equal(1, 2));\n',
    },
  },
  unittest: {
    file: "test_planted.py",
    command: (folder) => ["python3", "-B", "harness/run-unittest.py", "discover", "-s", folder],
    suite: (body) => `import unittest


class Sample(unittest.TestCase):
    def test_runs(self):
        self.assertEqual(1, 1)

${body}`,
    passing: "",
    failing: "    def test_breaks(self):\n        self.assertEqual(1, 2)\n",
    left: {
      "a decorator":
        '    @unittest.skipUnless(False, "sample is not installed")\n    def test_planted(self):\n        self.fail()\n',
      "a call": '    def test_planted(self):\n        self.skipTest("sample is not installed")\n',
      setUpClass:
        '    @classmethod\n    def setUpClass(cls):\n        raise unittest.SkipTest("sample is not installed")\n',
      setUpModule: '\ndef setUpModule():\n    raise unittest.SkipTest("sample is not installed")\n',
    },
  },
};

for (const [name, { file, command, suite, passing, failing, left }] of Object.entries(RUNNERS)) {
  const run = (t, body, CI) => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "skipped-tests-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(path.join(folder, file), suite(body));
    // Why: with NODE_TEST_CONTEXT of this test, a nested `node --test` reports no failure.
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
    const [program, ...args] = command(folder);
    const options = { cwd: REPOSITORY, encoding: "utf8", env: { ...env, CI } };
    const { status, stdout, stderr } = spawnSync(program, args, options);
    return { status, output: stdout + stderr };
  };

  for (const [form, body] of Object.entries(left)) {
    test(`${name}: a test that ${form} leaves out fails in CI and passes elsewhere`, (t) => {
      const inCi = run(t, body, "true");
      assert.equal(inCi.status, 1, inCi.output);
      assert.match(inCi.output, /^FAIL {2}CI installs every tool/mu);
      assert.match(inCi.output, /^ {6}\| .*planted.*: sample is not installed$/mu);

      const elsewhere = run(t, body, "");
      assert.equal(elsewhere.status, 0, elsewhere.output);
      assert.match(elsewhere.output, /sample is not installed|skipped=1/u);
    });
  }

  test(`${name}: a suite that runs every test keeps its result in CI`, (t) => {
    const good = run(t, passing, "true");
    assert.equal(good.status, 0, good.output);
    assert.doesNotMatch(good.output, /^FAIL/mu);
    assert.equal(run(t, failing, "true").status, 1);
    assert.equal(run(t, failing, "").status, 1);
  });
}

test("unittest: a run that finds no test fails", () => {
  const { status, stderr } = spawnSync(
    "python3",
    ["-B", "harness/run-unittest.py", "discover", "-s", "harness", "-p", "no-such-test.py"],
    { cwd: REPOSITORY, encoding: "utf8", env: { ...process.env, CI: "" } },
  );
  assert.match(stderr, /Ran 0 tests/u);
  assert.equal(status, 1, stderr);
});
