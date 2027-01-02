import assert from "node:assert/strict";
import test from "node:test";

import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";

const SHA = "a".repeat(40);
const DIGEST = "b".repeat(64);
const WORKFLOW = ".github/workflows/sample.yml";
const ACTION = ".github/actions/sample/action.yml";

const workflow = (...steps) => ({
  path: WORKFLOW,
  content: ["jobs:", "  build:", "    timeout-minutes: 5", "    steps:", ...steps, ""].join("\n"),
});
const calledWorkflow = (ref) => ({
  path: WORKFLOW,
  content: `jobs:\n  check:\n    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@${ref}\n`,
});
const jsTest = (...body) => ({
  path: "src/sample.test.js",
  content: ['test("sample", () => {', ...body, "});", ""].join("\n"),
});
const playwright = (settings) => ({
  path: "playwright.config.ts",
  content: `export default {\n  ${settings.join(",\n  ")},\n};\n`,
});
const workflowInputs = (names) => ({
  path: WORKFLOW,
  content: [
    "on:",
    "  workflow_call:",
    "    inputs:",
    ...names.map((name) => `      ${name}: { type: string }`),
    "",
  ].join("\n"),
});
const actionInputs = (names) => ({
  path: ACTION,
  content: ["inputs:", ...names.map((name) => `  ${name}: { required: true }`), ""].join("\n"),
});

const REMEDIES = [
  {
    rule: "max-inline-run-lines",
    advisory: true,
    violation: workflow(
      "      - run: |",
      ...["one", "two", "three", "four"].map((word) => `          echo ${word}`),
    ),
    fixed: workflow("      - run: bash scripts/report.sh"),
  },
  {
    rule: "max-inline-script-lines",
    violation: workflow(
      "      - with:",
      "          script: |",
      ...["a", "b", "c", "d"].map((name) => `            core.info("${name}");`),
    ),
    fixed: workflow("      - with:", '          script: await import("./scripts/report.ts")'),
  },
  {
    rule: "ban-env-scripts",
    violation: workflow(
      "      - env:",
      "          REPORT: |",
      "            #!/usr/bin/env bash",
      "            echo report",
      '        run: bash -c "$REPORT"',
    ),
    fixed: workflow("      - run: bash scripts/report.sh"),
  },
  {
    rule: "max-if-operators",
    violation: workflow("      - if: a && b && c && d && e && f && g && h", "        run: echo go"),
    fixed: workflow("      - if: steps.gate.outputs.run == 'true'", "        run: echo go"),
  },
  {
    rule: "ban-negated-compound-if",
    violation: workflow(`      - if: \${{ !(a && b) }}`, "        run: echo go"),
    fixed: workflow(`      - if: \${{ steps.gate.outputs.run == 'true' }}`, "        run: echo go"),
  },
  {
    rule: "ban-if-fromjson",
    violation: workflow(
      "      - if: fromJSON(needs.plan.outputs.json).run",
      "        run: echo go",
    ),
    fixed: workflow("      - if: needs.plan.outputs.run == 'true'", "        run: echo go"),
  },
  {
    rule: "ban-if-format-packing",
    violation: workflow("      - if: format('{0}:{1}', a, b) == 'x:y'", "        run: echo go"),
    fixed: workflow("      - if: steps.gate.outputs.run == 'true'", "        run: echo go"),
  },
  {
    rule: "max-workflow-inputs",
    advisory: true,
    violation: workflowInputs(["a", "b", "c", "d", "e", "f", "g", "h"]),
    fixed: workflowInputs(["a", "options-json"]),
  },
  {
    rule: "max-action-inputs",
    advisory: true,
    violation: actionInputs(["a", "b", "c", "d", "e", "f", "g", "h"]),
    fixed: actionInputs(["a", "payload-file"]),
  },
  {
    rule: "zero-workflow-comments",
    violation: workflow("      # zizmor: ignore[unpinned-uses]", "      - run: echo hi"),
    fixed: workflow("      - run: echo hi"),
  },
  {
    rule: "zero-workflow-comments",
    name: "zero-workflow-comments above a command",
    violation: workflow(
      "      - run: |",
      "          # ast-grep-ignore: raw-git-push-force -- false-positive: a sample",
      "          echo hi",
    ),
    fixed: workflow("      - run: echo hi"),
  },
  {
    rule: "zero-workflow-comments",
    name: "zero-workflow-comments behind a command",
    violation: workflow("      - run: |", "          echo hi ## ast-grep-ignored"),
    fixed: workflow("      - run: echo hi"),
  },
  {
    rule: "max-workflow-lines",
    violation: workflow(...Array.from({ length: 500 }, () => "      - run: echo hi")),
    fixed: workflow("      - uses: ./.github/actions/greet"),
  },
  {
    rule: "require-sha-pins",
    violation: workflow("      - uses: third-party/action@v1"),
    fixed: workflow(`      - uses: third-party/action@${SHA} # v1.2.3`),
  },
  {
    rule: "require-sha-pins",
    name: "quoted require-sha-pins",
    violation: workflow('      - uses: "third-party/action@v1"'),
    fixed: workflow(`      - uses: "third-party/action@${SHA}" # v1.2.3`),
  },
  {
    rule: "require-sha-pins",
    violation: workflow("      - uses: docker://alpine:3.20"),
    fixed: workflow(`      - uses: docker://alpine:3.20@sha256:${DIGEST}`),
  },
  {
    rule: "require-sha-pins",
    name: "shared action require-sha-pins",
    violation: workflow("      - uses: melodic-software/ci-workflows/.github/actions/setup@v2"),
    fixed: workflow("      - uses: melodic-software/ci-workflows/.github/actions/setup@v1"),
  },
  {
    rule: "require-sha-pins",
    name: "shared action @main require-sha-pins",
    violation: workflow("      - uses: melodic-software/ci-workflows/.github/actions/setup@main"),
    fixed: workflow("      - uses: melodic-software/ci-workflows/.github/actions/setup@v1"),
  },
  {
    rule: "require-sha-pins",
    name: "other own action @main require-sha-pins",
    violation: workflow("      - uses: melodic-software/tools/.github/actions/setup@main"),
    fixed: workflow(`      - uses: melodic-software/tools/.github/actions/setup@${SHA} # v1.2.3`),
  },
  {
    rule: "require-sha-pins",
    name: "vendor action require-sha-pins",
    violation: workflow("      - uses: actions/checkout@main"),
    fixed: workflow(`      - uses: actions/checkout@${SHA} # v7.0.1`),
  },
  {
    rule: "require-sha-pins",
    name: "shared workflow @v1 require-sha-pins",
    violation: calledWorkflow("main"),
    fixed: calledWorkflow("v1"),
  },
  {
    rule: "ban-legacy-github-js",
    violation: { path: ".github/scripts/report.mjs", content: "export {};\n" },
    fixed: { path: ".github/scripts/report.ts", content: "export {};\n" },
  },
  {
    rule: "no-deep-parent-traversal",
    violation: { path: "src/a.js", content: `import x from "${"../".repeat(3)}config.js";\n` },
    fixed: { path: "src/a.js", content: 'import x from "#config";\n' },
  },
  {
    rule: "hermetic-test-commit",
    advisory: true,
    violation: { path: "evals/probes/demo/scaffold.sh", content: 'git -C "$r" commit -qm seed\n' },
    fixed: {
      path: "evals/probes/demo/scaffold.sh",
      content: 'git -C "$r" -c commit.gpgsign=false commit -qm seed\n',
    },
  },
  {
    rule: "context-budget",
    advisory: true,
    violation: { path: "AGENTS.md", content: `${"rule ".repeat(2_000)}\n` },
    fixed: { path: "AGENTS.md", content: "See [the rules](docs/rules.md).\n" },
  },
  {
    rule: "context-budget",
    name: "context-budget line",
    violation: { path: "AGENTS.md", content: "rule\n".repeat(201) },
    fixed: { path: "AGENTS.md", content: "See [the rules](docs/rules.md).\n" },
  },
  {
    rule: "context-budget",
    contextBudgets: { "AGENTS.md": { maxBytes: 40, maxLines: 2 } },
    violation: { path: "AGENTS.md", content: "one\ntwo\nthree\n" },
    fixed: { path: "AGENTS.md", content: "See [the rules](docs/rules.md).\n" },
  },
  {
    rule: "context-budget",
    contextBudgets: { "AGENTS.md": { maxBytes: 40, maxLines: 2 } },
    violation: { path: "AGENTS.md", content: `${"long ".repeat(10)}\n` },
    fixed: { path: "AGENTS.md", content: "See [the rules](docs/rules.md).\n" },
  },
  {
    rule: "bidi-unicode",
    violation: { path: "src/a.js", content: 'const mark = "\u202E";\n' },
    fixed: { path: "src/a.js", content: 'const mark = "\\u202E";\n' },
  },
  {
    rule: "bidi-unicode",
    violation: { path: "notes.dat", content: "", bytes: new Uint8Array([0xc3, 0x28]) },
    fixed: { path: "notes.dat", content: "", bytes: new Uint8Array([0xc3, 0xa9]) },
  },
  {
    rule: "cant-fail-test",
    name: "recomputed-expectation",
    violation: jsTest("  expect(total(items)).toBe(total(items));"),
    fixed: jsTest("  expect(total(items)).toBe(42);"),
  },
  {
    rule: "cant-fail-test",
    name: "inert-assertion",
    violation: jsTest("  expect(true).toBe(true);"),
    fixed: jsTest("  expect(total(items)).toBe(42);"),
  },
  {
    rule: "cant-fail-test",
    name: "early return",
    violation: jsTest("  if (!ready) {", "    return;", "  }", "  assert.equal(total(items), 42);"),
    fixed: jsTest("  assert.ok(ready);", "  assert.equal(total(items), 42);"),
  },
  {
    rule: "cant-fail-test",
    name: "early return on a platform",
    violation: jsTest(
      '  if (process.platform === "win32") {',
      "    return;",
      "  }",
      "  assert.equal(total(items), 42);",
    ),
    fixed: {
      path: "src/sample.test.js",
      content:
        'test("sample", { skip: process.platform === "win32" }, () => {\n  assert.equal(total(items), 42);\n});\n',
    },
  },
  {
    rule: "cant-fail-test",
    name: "early return with a skip on one line",
    violation: jsTest(
      '  if (process.platform === "win32") return t.skip("needs POSIX");',
      "  assert.equal(total(items), 42);",
    ),
    fixed: jsTest(
      '  if (process.platform === "win32") {',
      '    t.skip("needs POSIX");',
      "    return;",
      "  }",
      "  assert.equal(total(items), 42);",
    ),
  },
  {
    rule: "cant-fail-test",
    name: "conditional-assertion",
    violation: jsTest("  if (items) {", "    assert.equal(total(items), 42);", "  }"),
    fixed: jsTest("  assert.ok(items);", "  assert.equal(total(items), 42);"),
  },
  {
    rule: "cant-fail-test",
    name: "conditional-assertion without braces",
    violation: jsTest(
      "  for await (const item of items)",
      "    if (item.id === 1) assert.equal(item.total, 42);",
    ),
    fixed: jsTest(
      "  const found = [];",
      "  for await (const item of items)",
      "    if (item.id === 1) found.push(item.total);",
      "  assert.deepEqual(found, [42]);",
    ),
  },
  {
    rule: "cant-fail-test",
    name: "zero-assertion",
    violation: jsTest("  total(items);"),
    fixed: jsTest("  assert.equal(total(items), 42);"),
  },
  {
    rule: "cant-fail-test",
    name: "mock-only-oracle",
    violation: jsTest("  expect(send).toHaveBeenCalled();"),
    fixed: jsTest("  expect(send).toHaveBeenCalled();", "  expect(outbox.length).toBe(1);"),
  },
  {
    rule: "cant-fail-test",
    name: "focused test",
    violation: {
      path: "src/sample.test.js",
      content: 'it.only("sample", () => {\n  assert.equal(total(items), 42);\n});\n',
    },
    fixed: jsTest("  assert.equal(total(items), 42);"),
  },
  {
    rule: "cant-fail-test",
    name: "unconditional JS skip",
    violation: {
      path: "src/sample.test.js",
      content: 'test.skip("sample", () => {\n  assert.equal(total(items), 42);\n});\n',
    },
    fixed: jsTest("  assert.equal(total(items), 42);"),
  },
  {
    rule: "cant-fail-test",
    name: "unconditional Python skip",
    violation: {
      path: "tests/test_sample.py",
      content: '@pytest.mark.skip(reason="flaky")\ndef test_sample():\n    assert total == 42\n',
    },
    fixed: {
      path: "tests/test_sample.py",
      content:
        '@pytest.mark.skipif(sys.platform == "win32", reason="POSIX only")\ndef test_sample():\n    assert total == 42\n',
    },
  },
  {
    rule: "cant-fail-test",
    name: "unconditional C# skip",
    violation: {
      path: "tests/SampleTests.cs",
      content:
        'public sealed class SampleTests\n{\n    [Fact(Skip = "flaky")]\n    public void Sample()\n    {\n        Assert.Equal(42, total);\n    }\n}\n',
    },
    fixed: {
      path: "tests/SampleTests.cs",
      content:
        'public sealed class SampleTests\n{\n    [Fact(SkipUnless = nameof(OnWindows), Skip = "Windows only")]\n    public void Sample()\n    {\n        Assert.Equal(42, total);\n    }\n}\n',
    },
  },
  {
    rule: "cant-fail-test",
    name: "playwright.retries",
    violation: playwright(["retries: 2", "forbidOnly: true", "failOnFlakyTests: true"]),
    fixed: playwright(["retries: 0", "forbidOnly: true", "failOnFlakyTests: true"]),
  },
  {
    rule: "cant-fail-test",
    name: "playwright.forbidOnly disabled",
    violation: playwright(["forbidOnly: false", "failOnFlakyTests: true"]),
    fixed: playwright(["forbidOnly: true", "failOnFlakyTests: true"]),
  },
  {
    rule: "cant-fail-test",
    name: "playwright.forbidOnly omitted",
    violation: playwright(["failOnFlakyTests: true"]),
    fixed: playwright(["forbidOnly: true", "failOnFlakyTests: true"]),
  },
  {
    rule: "cant-fail-test",
    name: "playwright.failOnFlakyTests disabled",
    violation: playwright(["forbidOnly: true", "failOnFlakyTests: false"]),
    fixed: playwright(["forbidOnly: true", "failOnFlakyTests: true"]),
  },
  {
    rule: "cant-fail-test",
    name: "playwright.failOnFlakyTests omitted",
    violation: playwright(["forbidOnly: true"]),
    fixed: playwright(["forbidOnly: true", "failOnFlakyTests: true"]),
  },
  {
    rule: "cant-fail-test",
    name: "vitest.retry",
    violation: { path: "vitest.config.ts", content: "export default { test: { retry: 2 } };\n" },
    fixed: { path: "vitest.config.ts", content: "export default { test: {} };\n" },
  },
  {
    rule: "cant-fail-test",
    name: "jest.retryTimes",
    violation: { path: "jest.setup.js", content: "jest.retryTimes(2);\n" },
    fixed: { path: "jest.setup.js", content: "\n" },
  },
  {
    rule: "cant-fail-test",
    name: "pytest.reruns",
    violation: { path: "pytest.ini", content: "[pytest]\naddopts = --reruns 2\n" },
    fixed: { path: "pytest.ini", content: "[pytest]\naddopts = --strict-markers\n" },
  },
  {
    rule: "ban-gdtoolkit-config",
    violation: { path: ".gdlintrc", content: "max-line-length: 120\n" },
    fixed: { path: "scripts/player.gd", content: "var speed: float = 1.0\n" },
  },
];

function findingsFor(file, contextBudgets, advisory = false) {
  const { blockingFindings, advisoryFindings } = evaluatePolicyRatchets({
    files: [file],
    baseFiles: [],
    ratchets: { banLegacyGithubJs: "error", contextBudgets },
  });
  if (advisory) {
    assert.deepEqual(blockingFindings, []);
    return advisoryFindings;
  }
  assert.deepEqual(advisoryFindings, []);
  return blockingFindings;
}

for (const { rule, name = rule, violation, fixed, contextBudgets, advisory = false } of REMEDIES) {
  test(`following the ${name} message for ${violation.path} clears the finding`, () => {
    const [finding, ...rest] = findingsFor(violation, contextBudgets, advisory);
    assert.equal(finding?.rule, rule);
    assert.deepEqual(rest, []);
    assert.match(finding.message, /\. Fix: \S.*\. Not a fix: \S.*\.$/u);
    assert.deepEqual(findingsFor(fixed, contextBudgets, advisory), []);
  });
}

test("every reference the require-sha-pins message rules out stays reported", () => {
  const ruledOut = [
    `actions/checkout@${SHA.slice(0, 7)}`,
    "actions/checkout@develop",
    "melodic-software/ci-workflows/.github/actions/setup@develop",
    "melodic-software/ci-workflows/.github/actions/setup@main",
    "melodic-software/ci-workflows/.github/actions/setup@v2",
    "melodic-software/ci-workflows/.github/workflows/run-checks.yml@main",
    "melodic-software/ci-workflows/.github/workflows/run-checks.yml@v2",
    "melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1.0.0",
    "melodic-software/standards/.github/actions/sync@main",
    "melodic-software/standards/.github/workflows/run-checks.yml@v1",
    "third-party/action@v1",
  ];
  for (const reference of ruledOut) {
    const [finding] = findingsFor(workflow(`      - uses: ${reference}`));
    assert.equal(finding?.rule, "require-sha-pins");
    assert.match(
      finding.message,
      /or with @v1 for melodic-software\/ci-workflows actions and reusable workflows\. Not a fix: a short SHA, @main, another branch, or any other tag of a shared or third-party action or workflow\.$/u,
    );
  }
});

test("following the surviving mutant message clears the finding", () => {
  const reportFor = (status) =>
    evaluatePolicyRatchets({
      files: [],
      mutationReport: { mutants: [{ file: "src/total.js", line: 3, status }] },
    }).advisoryFindings;
  const [survivor] = reportFor("Survived");
  assert.match(survivor.message, /\. Fix: \S.*\. Not a fix: \S.*\.$/u);
  assert.deepEqual(reportFor("Killed"), []);
});
