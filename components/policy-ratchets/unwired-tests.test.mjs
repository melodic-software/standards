import assert from "node:assert/strict";
import test from "node:test";

import { runPolicyRatchets } from "./check-policy-ratchets.mjs";
import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";
import { evaluateUnwiredTests } from "./lib/unwired-tests.mjs";
import { automation, commitFiles, git, usePullRequest, useRepository } from "./test-repository.mjs";

const WORKFLOW = ".github/workflows/checks.yml";

const workflow = (...steps) =>
  ["jobs:", "  check:", "    timeout-minutes: 5", "    steps:", ...steps, ""].join("\n");
const expression = (name) => `\${{ ${name} }}`;
const runs = (command) => ({ [WORKFLOW]: workflow(`      - run: ${command}`) });
const emptyFiles = (...paths) => Object.fromEntries(paths.map((path) => [path, ""]));
const packageJson = (scripts) => JSON.stringify({ scripts });
const TESTS_SRC = packageJson({ test: "node --test 'src/*.test.ts'" });
const toFiles = (contents) =>
  Object.entries(contents).map(([path, content]) => ({ path, content }));
const unwiredFiles = (findings) =>
  findings.filter(({ rule }) => rule === "unwired-test").map(({ file }) => file);

function unwired(contents, settings) {
  return evaluateUnwiredTests(toFiles(contents), settings).map(({ file }) => file);
}

const cases = [
  {
    name: "a step names",
    contents: runs("bash ./a/one.test.sh"),
    run: ["a/one.test.sh"],
    unwired: ["a/two.test.sh", "b/one.test.sh"],
  },
  {
    name: "a step reaches from its working directory",
    contents: {
      [WORKFLOW]: workflow("      - working-directory: web", "        run: npm test"),
      "web/package.json": packageJson({ test: "node --test 'tests/*.test.{js,mjs}'" }),
    },
    run: ["web/tests/a.test.mjs", "web/tests/b.test.js"],
    unwired: ["api/tests/a.test.mjs", "web/tests/deep/a.test.mjs"],
  },
  {
    name: "a glob in a called package script matches",
    contents: {
      ...runs("npm run test:outer"),
      "package.json": packageJson({
        "test:outer": "npm run test:inner",
        "test:inner": 'node --test "src/**/*.test.ts"',
        "test:manual": "node --test tools/*.test.ts",
      }),
    },
    run: ["src/a.test.ts", "src/deep/b.test.ts"],
    unwired: ["tools/c.test.ts"],
  },
  {
    name: "a composite action names",
    contents: {
      ".github/actions/verify/action.yml": [
        "runs:",
        "  using: composite",
        "  steps:",
        "    - shell: bash",
        '      run: bash "$GITHUB_ACTION_PATH/verify.test.sh"',
      ].join("\n"),
      [WORKFLOW]: workflow("      - uses: ./.github/actions/verify"),
    },
    run: [".github/actions/verify/verify.test.sh"],
    unwired: [".github/actions/other/verify.test.sh"],
  },
  {
    name: "a Lefthook job names",
    contents: {
      ...runs("echo ok"),
      "lefthook.yml": "pre-push:\n  jobs:\n    - run: |\n        bash hooks/push.test.sh\n",
    },
    run: ["hooks/push.test.sh"],
    unwired: ["hooks/pull.test.sh"],
  },
  {
    name: "a job of the repository's own hook file runs from the root, but not one that its path filter names,",
    contents: {
      ...runs("echo ok"),
      ".lefthook/repository.yml":
        'pre-push:\n  jobs:\n    - glob: "hooks/pull.test.sh"\n      run: npm test\n',
      "package.json": packageJson({ test: "bash hooks/push.test.sh" }),
    },
    run: ["hooks/push.test.sh"],
    unwired: ["hooks/pull.test.sh"],
  },
  {
    name: "a Lefthook job names from its root",
    contents: {
      ...runs("echo ok"),
      "lefthook.yml": "pre-push:\n  jobs:\n    - root: web/\n      run: bash push.test.sh\n",
    },
    run: ["web/push.test.sh"],
    unwired: ["push.test.sh"],
  },
  {
    name: "a step written on one line names",
    contents: { [WORKFLOW]: "jobs: \n  a:\n    steps: [{ run: bash a/one.test.sh }]\n" },
    run: ["a/one.test.sh"],
    unwired: ["a/two.test.sh"],
  },
  {
    name: "another test that runs calls",
    contents: {
      ...runs("bash a/outer.test.sh"),
      "a/outer.test.sh": 'node --test "$(dirname "$0")/inner.test.mjs"\n',
      "a/inner.test.mjs": 'const suite = path.join(root, "cases/deep.test.sh");\n',
    },
    run: ["a/outer.test.sh", "a/inner.test.mjs", "b/cases/deep.test.sh"],
    unwired: ["b/inner.test.mjs"],
  },
  {
    name: "a listing in a called script finds",
    contents: {
      ...runs("bash ci/run.sh"),
      "ci/run.sh": "find \"$root\" -name '*.test.sh' -not -name '*.test.ps1'\n",
    },
    run: ["a/one.test.sh", ".github/scripts/two.test.sh"],
    unwired: ["a/one.test.ps1"],
  },
  {
    name: "a runner gets as an argument, although it could list every test",
    contents: {
      [WORKFLOW]: workflow("      - run: node ci/lanes.ts"),
      "ci/lanes.ts": 'run("bash", [\n  "ci/run.sh",\n  "a/one.test.sh",\n  "a/two.test.sh",\n]);\n',
      "ci/run.sh": "find . -name '*.test.sh'\n",
    },
    run: ["a/one.test.sh", "a/two.test.sh"],
    unwired: ["a/three.test.sh", "ci/four.test.sh"],
  },
  {
    name: "unittest discovers",
    contents: runs("python3 -m unittest discover -s scripts -p 'test_*.py'"),
    run: ["scripts/test_a.py"],
    unwired: ["tools/test_b.py"],
  },
  {
    name: "pytest finds in its testpaths",
    contents: {
      ...runs("uv run pytest"),
      "pyproject.toml": '[tool.pytest.ini_options]\ntestpaths = ["tests"]\n',
    },
    run: ["tests/test_a.py", "tests/unit/b_test.py"],
    unwired: ["tools/test_b.py"],
  },
  {
    name: "go test covers from the folder of its script",
    contents: {
      ...runs("bash ci/go.sh"),
      "ci/go.sh": 'cd "$root/tools/line"\ngo test ./...\n',
      "tools/line/main.go": "",
    },
    run: ["tools/line/main_test.go"],
    unwired: ["other/main_test.go"],
  },
  {
    name: "dotnet test covers through its project",
    contents: {
      ...runs("dotnet test --project tests/App.Tests/App.Tests.csproj"),
      "tests/App.Tests/App.Tests.csproj": "<Project />",
    },
    run: ["tests/App.Tests/MainTests.cs"],
    unwired: ["tests/Lost.Tests/MainTests.cs"],
  },
  {
    name: "Invoke-Pester covers under the folder that its script names",
    contents: {
      ...runs("pwsh -File ci/pester.ps1"),
      "ci/pester.ps1":
        "$path = Join-Path $root 'tests\\pester'\nInvoke-Pester -Configuration $config\n",
    },
    run: ["tests/pester/A.Tests.ps1"],
    unwired: ["tools/B.Tests.ps1"],
  },
  {
    name: "bats runs from a folder",
    contents: runs("bats suites"),
    run: ["suites/a.bats"],
    unwired: ["other/b.bats"],
  },
  {
    name: "a glob finds from the working directory of its step",
    contents: {
      [WORKFLOW]: workflow(
        "      - working-directory: web",
        "        run: node --test 'tests/*.test.mjs'",
      ),
    },
    run: ["web/tests/a.test.mjs"],
    unwired: ["tests/lost.test.mjs", "api/tests/a.test.mjs"],
  },
  {
    name: "a bare name or glob finds from the default working directory of its job",
    contents: {
      [WORKFLOW]: [
        "jobs:",
        "  check:",
        "    defaults:",
        "      run:",
        "        working-directory: web",
        "    steps:",
        "      - run: ./one.test.sh",
        "      - run: node --test *.test.mjs",
        "      - working-directory: api",
        "        run: bash two.test.sh",
        "  other:",
        "    steps:",
        "      - run: bash three.test.sh",
      ].join("\n"),
    },
    run: ["web/one.test.sh", "web/a.test.mjs", "api/two.test.sh", "three.test.sh"],
    unwired: ["one.test.sh", "a.test.mjs", "web/two.test.sh", "web/three.test.sh"],
  },
  {
    name: "a command finds after cd",
    contents: {
      [WORKFLOW]: workflow(
        "      - run: cd web && node --test 'tests/*.test.mjs' && bash ../tools/a.test.sh",
        "      - run: bash ci/run.sh",
      ),
      "ci/run.sh": "cd api\nfor suite in *.test.sh; do bash $suite; done\n",
    },
    run: ["web/tests/a.test.mjs", "tools/a.test.sh", "api/b.test.sh"],
    unwired: ["docs/tests/a.test.mjs", "web/tools/a.test.sh", "docs/b.test.sh"],
  },
  {
    name: "a glob without a folder finds",
    contents: {
      ...runs("npm run test:unit && node --test ./*.test.ts"),
      "package.json": packageJson({ "test:unit": "node --test *.test.mjs" }),
    },
    run: ["a.test.mjs", "a.test.ts"],
    unwired: ["web/a.test.mjs", "web/a.test.ts"],
  },
  {
    name: "a script finds beside itself",
    contents: {
      ...runs("bash ci/run.sh"),
      "ci/run.sh":
        'cd "$(dirname "$0")"\nnpm test\nfor suite in *.test.sh; do bash "$suite"; done\n',
      "ci/package.json": packageJson({ test: "node --test src/*.test.mjs" }),
    },
    run: ["ci/a.test.sh", "ci/src/a.test.mjs"],
    unwired: ["web/a.test.sh", "src/a.test.mjs"],
  },
  {
    name: "a shared script finds from the folder of its callers",
    contents: {
      [WORKFLOW]: workflow(
        "      - run: bash ci/run.sh",
        "      - working-directory: web",
        "        run: bash ../ci/run.sh",
        "      - run: cd api && bash ../ci/run.sh",
      ),
      "ci/run.sh": "bash tests/*.test.sh\n",
    },
    run: ["tests/a.test.sh", "web/tests/a.test.sh", "api/tests/a.test.sh"],
    unwired: ["docs/tests/a.test.sh"],
  },
  ...[
    "bash ci/run.sh && bash a/one.test.sh",
    "|\n          bash ci/run.sh\n          bash a/one.test.sh",
  ].map((command) => ({
    name: `a script discovers when ${JSON.stringify(command)} runs a test after it`,
    contents: { ...runs(command), "ci/run.sh": "node --test\n" },
    run: ["a/one.test.sh", "a/two.test.mjs"],
    unwired: ["a/three.test.sh"],
  })),
  {
    name: "a composite action finds beside itself",
    contents: {
      ...runs("echo ok"),
      ".github/actions/verify/action.yml":
        'runs:\n  steps:\n    - run: cd "$GITHUB_ACTION_PATH" && node --test *.test.mjs\n',
    },
    run: [".github/actions/verify/a.test.mjs"],
    unwired: [".github/actions/other/a.test.mjs"],
  },
  {
    name: "a run block names after a quoted number sign",
    contents: {
      [WORKFLOW]: workflow("      - run: |", '          echo "part # 1" && bash a/one.test.sh'),
    },
    run: ["a/one.test.sh"],
    unwired: ["a/two.test.sh"],
  },
  {
    name: "a step gets from env, a matrix or an action input",
    contents: {
      [WORKFLOW]: [
        "env:",
        "  FIRST: a/workflow.test.sh # a/note.test.sh",
        "jobs:",
        "  check:",
        "    env:",
        "      SECOND: a/job.test.sh",
        "    strategy:",
        "      matrix:",
        "        suite: [a/flow.test.sh]",
        "        listed:",
        "        - a/list.test.sh # a/remark.test.sh",
        "        include:",
        "          - extra: a/include.test.sh",
        "        exclude:",
        "          - suite: a/exclude.test.sh",
        "    steps:",
        "      - env:",
        "          THIRD: a/step.test.sh",
        `        run: bash ${expression("matrix.suite")}`,
        "      - uses: some/retry@v1",
        "        with:",
        "          command: bash a/input.test.sh",
        "          filters: a/filter.test.sh",
      ].join("\n"),
    },
    run: ["workflow", "job", "flow", "list", "include", "step", "input"].map(
      (name) => `a/${name}.test.sh`,
    ),
    unwired: ["a/note.test.sh", "a/remark.test.sh", "a/exclude.test.sh", "a/filter.test.sh"],
  },
  {
    name: "a matrix folder holds",
    contents: {
      [WORKFLOW]: [
        "jobs:",
        "  check:",
        "    strategy:",
        "      matrix:",
        "        package: [web, api]",
        "    steps:",
        `      - working-directory: ${expression("matrix.package")}`,
        "        run: node --test 'tests/*.test.mjs'",
      ].join("\n"),
    },
    run: ["web/tests/a.test.mjs", "api/tests/a.test.mjs"],
    unwired: ["docs/tests/a.test.mjs"],
  },
  {
    name: "an unknown working directory could hold",
    contents: {
      [WORKFLOW]: workflow(
        "      - env:",
        "          FOLDER: web",
        "        run: echo ok",
        `      - working-directory: ${expression("inputs.folder")}`,
        "        run: npm test && node --test 'tests/*.test.mjs' && bash one.test.sh",
      ),
      "web/package.json": packageJson({ test: "bash suites/a.test.sh" }),
    },
    run: ["web/suites/a.test.sh", "api/tests/a.test.mjs", "docs/one.test.sh"],
    unwired: ["api/suites/a.test.sh"],
  },
  {
    name: "a name with a variable part could mean",
    contents: runs('bash "suites/$NAME/run.test.sh"'),
    run: ["suites/a/run.test.sh"],
    unwired: ["suites/a/lost.test.sh", "other/a/run.test.sh"],
  },
  ...[
    "npm run test --workspaces --if-present",
    "npm test -ws",
    "yarn workspaces foreach -A run test",
  ].map((command) => ({
    name: `${command} reaches in every workspace`,
    contents: {
      ...runs("npm test"),
      "package.json": JSON.stringify({ workspaces: ["packages/*"], scripts: { test: command } }),
      "packages/a/package.json": TESTS_SRC,
      "packages/b/package.json": packageJson({ pretest: "node --test src/b.test.ts", test: "" }),
      "tools/c/package.json": TESTS_SRC,
    },
    run: ["packages/a/src/a.test.ts", "packages/b/src/b.test.ts"],
    unwired: ["packages/b/src/lost.test.ts", "tools/c/src/c.test.ts"],
  })),
  ...[
    "pnpm -r test",
    "pnpm --recursive test",
    "pnpm --filter './packages/*' test",
    "pnpm -F '...[origin/main]' test",
  ].map((command) => ({
    name: `${command} reaches in the pnpm workspace`,
    contents: {
      ...runs(command),
      "package.json": "{}",
      "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
      "packages/a/package.json": TESTS_SRC,
      "tools/c/package.json": TESTS_SRC,
    },
    run: ["packages/a/src/a.test.ts"],
    unwired: ["tools/c/src/c.test.ts"],
  })),
  {
    name: "npm reaches in a workspace that it calls by name",
    contents: {
      ...runs("npm test -w @scope/a"),
      "package.json": JSON.stringify({ workspaces: { packages: ["packages/*"] } }),
      "packages/a/package.json": JSON.stringify({
        name: "@scope/a",
        scripts: { test: "node --test 'src/*.test.ts'" },
      }),
      "packages/b/package.json": TESTS_SRC,
    },
    run: ["packages/a/src/a.test.ts"],
    unwired: ["packages/b/src/b.test.ts"],
  },
  {
    name: "a command continued on the next line names",
    contents: { ...runs("bash ci/run.sh"), "ci/run.sh": "node --test \\\n  a/one.test.mjs\n" },
    run: ["a/one.test.mjs"],
    unwired: ["a/two.test.mjs"],
  },
  {
    name: "a workflow with Windows line endings names",
    contents: {
      [WORKFLOW]: workflow(
        "      - run: |",
        "          bash a/one.test.sh",
        "      - run: x",
      ).replaceAll("\n", "\r\n"),
    },
    run: ["a/one.test.sh"],
    unwired: ["a/two.test.sh"],
  },
];

for (const { name, contents, run, unwired: expected } of cases) {
  test(`the tests that ${name} count as run, and no others`, () => {
    const all = { ...emptyFiles(...run, ...expected), ...contents };
    assert.deepEqual(new Set(unwired(all)), new Set(expected));
  });
}

test("a mention that runs nothing does not wire a test", () => {
  const mentioned = [
    "a/filter.test.sh",
    "a/disabled.test.sh",
    "a/comment.test.sh",
    "a/excluded.test.sh",
    "a/excluded.test.mjs",
    "a/documented.test.sh",
  ];
  const contents = {
    [WORKFLOW]: [
      "on:",
      "  pull_request:",
      '    paths: ["a/filter.test.sh"]',
      workflow("      # - run: bash a/disabled.test.sh", "      - run: bash ci/run.sh"),
    ].join("\n"),
    "ci/run.sh": "# a/comment.test.sh covers this\nls ':!a/excluded.test.sh' ':!a/*.test.mjs'\n",
    "README.md": "Run `a/documented.test.sh`.\n",
    ...emptyFiles(...mentioned),
  };
  assert.deepEqual(new Set(unwired(contents)), new Set(mentioned));
});

for (const [place, contents] of [
  ["a run step", runs("echo ok # a/b.test.sh")],
  ["a uses step", { [WORKFLOW]: workflow("      - uses: some/action@v4 # a/b.test.sh") }],
  ["a run block", { [WORKFLOW]: workflow("      - run: |", "          echo ok # a/b.test.sh") }],
  [
    "a PowerShell step",
    {
      [WORKFLOW]: workflow(
        "      - shell: pwsh",
        "        run: |",
        "          <# first",
        "          a/b.test.sh #>",
      ),
    },
  ],
  [
    "a package script",
    { ...runs("npm test"), "package.json": packageJson({ test: "x # a/b.test.sh" }) },
  ],
  ["a shell script", { ...runs("bash ci/run.sh"), "ci/run.sh": "echo ok # a/b.test.sh\n" }],
  ["a Python script", { ...runs("python ci/run.py"), "ci/run.py": 'print("ok")  # a/b.test.sh\n' }],
  [
    "a PowerShell script",
    { ...runs("./ci/run.ps1"), "ci/run.ps1": "x <# a/b.test.sh #> # a/b.test.sh\n" },
  ],
  ["a JavaScript file", { ...runs("node ci/run.mjs"), "ci/run.mjs": "run(); // a/b.test.sh\n" }],
  [
    "a JavaScript block",
    { ...runs("node ci/run.mjs"), "ci/run.mjs": "run(); /* one\na/b.test.sh\n*/ run();\n" },
  ],
  [
    "a test that runs",
    { ...runs("node --test a/a.test.mjs"), "a/a.test.mjs": "run(); // see b.test.sh\n" },
  ],
]) {
  test(`a comment in ${place} does not wire the test that it names`, () => {
    assert.deepEqual(unwired({ ...contents, "a/b.test.sh": "" }), ["a/b.test.sh"]);
  });
}

test("a comment mark inside a string hides nothing", () => {
  const contents = {
    ...runs("node ci/run.mjs"),
    "ci/run.mjs": 'open("https://example.com"); run("/* a/b.test.sh");\n',
    "a/b.test.sh": "",
  };
  assert.deepEqual(unwired(contents), []);
});

for (const [command, expected] of [
  ["bash ci/run.sh ci/one.test.mjs", ["ci/two.test.mjs"]],
  ["bash ci/run.sh", ["ci/one.test.mjs", "ci/two.test.mjs"]],
]) {
  test(`${command} runs no test that it does not name, when the script tests "$1"`, () => {
    const contents = {
      ...runs(command),
      "ci/run.sh": 'node --test "$1"\n',
      ...emptyFiles("ci/one.test.mjs", "ci/two.test.mjs"),
    };
    assert.deepEqual(unwired(contents), expected);
  });
}

test("a name that fits two tests in other folders wires neither", () => {
  const contents = {
    ...runs("bash ci/run.sh"),
    "ci/run.sh": 'bash "$HERE/cases/a.test.sh"\n',
    ...emptyFiles("one/cases/a.test.sh", "two/cases/a.test.sh"),
  };
  assert.deepEqual(unwired(contents), ["one/cases/a.test.sh", "two/cases/a.test.sh"]);
});

test("a configuration file is no test, and every C# test name is one", () => {
  const contents = {
    ...runs("echo ok"),
    ...emptyFiles("web/tsconfig.test.json", "docs/a.test.md", "app/FooTest.cs"),
  };
  assert.deepEqual(unwired(contents), ["app/FooTest.cs"]);
});

test("malformed input stops nothing", () => {
  const contents = {
    ...runs("npm test --workspaces && npm --prefix api test -ws && node ci/bundle.js"),
    "package.json": JSON.stringify({
      workspaces: [1, `${"a".repeat(70_000)}/*`],
      scripts: { test: 1 },
    }),
    "api/package.json": '{ "workspaces": {} }',
    "web/package.json": "null",
    "ci/bundle.js": `x("*/${"a".repeat(70_000)}/test");\n`,
    "a/b.test.sh": "",
  };
  assert.deepEqual(unwired(contents), ["a/b.test.sh"]);
});

test("fixtures are no tests, and a scan without a workflow reports nothing", () => {
  assert.deepEqual(unwired({ ...runs("echo ok"), ...emptyFiles("a/fixtures/b.test.sh") }), []);
  assert.deepEqual(unwired(emptyFiles("a/b.test.sh")), []);
});

test("a repository can add runner files and test globs, and except a path with a reason", () => {
  const contents = {
    ...runs("echo ok"),
    "tools/line/tool.json": '{ "test": ["node", "--test"] }\n',
    ...emptyFiles("tools/line/a.test.mjs", "checks/b.check.sh", "checks/c.test.sh", "d.test.mjs"),
  };
  assert.deepEqual(unwired(contents), ["tools/line/a.test.mjs", "checks/c.test.sh", "d.test.mjs"]);
  const settings = {
    testRunnerFiles: ["tools/*/tool.json"],
    testFileGlobs: ["checks/*.check.sh"],
    unwiredTestExceptions: { "checks/c.test.sh": "started by hand on a machine with a phone" },
  };
  assert.deepEqual(unwired(contents, settings), ["checks/b.check.sh", "d.test.mjs"]);
});

for (const [runner, contents] of [
  ["Taskfile.yml", { "Taskfile.yml": "tasks:\n  test:\n    cmds:\n      - bash a/b.test.sh\n" }],
  ["compose.yaml", { "compose.yaml": "services:\n  a:\n    command: bash a/b.test.sh\n" }],
  ["Makefile", { Makefile: "test:\n\tbash a/b.test.sh\n" }],
  ["docs/checks.md", { "docs/checks.md": "Run `a/b.test.sh` by hand.\n" }],
  [".github/workflows/lanes.yml", { ".github/workflows/lanes.yml": "x-lanes: [a/b.test.sh]\n" }],
]) {
  test(`a listed ${runner} counts as a runner in all its text`, () => {
    const all = { ...runs("echo ok"), ...contents, "a/b.test.sh": "" };
    assert.deepEqual(unwired(all), ["a/b.test.sh"]);
    assert.deepEqual(unwired(all, { testRunnerFiles: [runner] }), []);
  });
}

test("the shipped level blocks, warn is advisory and off is silent", () => {
  const files = toFiles({ ...runs("echo ok"), ...emptyFiles("a/b.test.sh") });
  const evaluate = (ratchets) => {
    const { blockingFindings, advisoryFindings } = evaluatePolicyRatchets({ files, ratchets });
    return [blockingFindings, advisoryFindings].map((list) => list.map(({ rule }) => rule));
  };
  assert.deepEqual(evaluate({}), [["unwired-test"], []]);
  assert.deepEqual(evaluate({ unwiredTests: "warn" }), [[], ["unwired-test"]]);
  assert.deepEqual(evaluate({ unwiredTests: false }), [[], []]);
});

for (const [fix, change] of [
  ["naming the file in a step", runs("bash a/b.test.sh")],
  ["a glob in a step", runs("bash a/*.test.sh")],
  [
    "naming the file in the code of a runner that finds it by itself",
    { ...runs("node ci/run.mjs"), "ci/run.mjs": 'const suites = ["a/b.test.sh"];\n' },
  ],
  [
    "passing the glob in the step that starts a Makefile",
    {
      ...runs("make test TESTS='a/*.test.sh'"),
      Makefile: "test:\n\tfor t in $(TESTS); do bash $$t; done\n",
    },
  ],
  [
    "a glob in a script that a step runs",
    { ...runs("bash ci/run.sh"), "ci/run.sh": "bash a/*.test.sh\n" },
  ],
  ["deleting the test", { "a/b.test.sh": undefined }],
]) {
  test(`${fix} clears the finding, as its message says`, () => {
    const before = { ...runs("echo ok"), "a/b.test.sh": "" };
    const [finding] = evaluateUnwiredTests(toFiles(before));
    assert.equal(finding.file, "a/b.test.sh");
    assert.match(finding.message, /\. Fix: \S.*\. Not a fix: \S.*\.$/u);
    const after = toFiles({ ...before, ...change }).filter(({ content }) => content !== undefined);
    assert.deepEqual(evaluateUnwiredTests(after), []);
  });
}

test("a glob without a test name does not count, so the message asks for one", () => {
  const contents = { ...runs("bash suites/*.sh"), "suites/a.test.sh": "" };
  const [finding] = evaluateUnwiredTests(toFiles(contents));
  assert.match(finding.message, /a glob for its test name such as dir\/\*\.test\.sh/u);
  assert.deepEqual(unwired({ ...contents, ...runs("bash suites/*.test.sh") }), []);
});

test("a scan of some files reads the runners of the whole repository and reports only those files", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, {
    ...runs("bash a/run.test.sh"),
    "automation.json": automation({ unwiredTests: "error" }),
    "a/run.test.sh": "test 1 = 1\n",
    "a/lost.test.sh": "test 1 = 1\n",
    "b/lost.test.sh": "test 1 = 1\n",
  });
  const { blockingFindings } = runPolicyRatchets({
    rootDir,
    files: ["a/run.test.sh", "a/lost.test.sh"],
  });
  assert.deepEqual(unwiredFiles(blockingFindings), ["a/lost.test.sh"]);
});

for (const [change, moveRunner] of [
  ["edited", (rootDir) => commitFiles(rootDir, { "ci/run.sh": "echo ok\n" })],
  ["deleted", (rootDir) => git(rootDir, "rm", "-q", "ci/run.sh")],
  ["renamed", (rootDir) => git(rootDir, "mv", "ci/run.sh", "ci/unused.sh")],
]) {
  test(`auto mode blocks a test whose runner was ${change}, and not one that never had any`, (t) => {
    const rootDir = usePullRequest(t, {
      base: {
        ...runs("bash ci/run.sh"),
        "ci/run.sh": "bash a/old.test.sh\n",
        "automation.json": automation({ mode: "auto", unwiredTests: "error" }),
        "a/old.test.sh": "test 1 = 1\n",
        "a/never.test.sh": "test 1 = 1\n",
      },
      head: {},
    });
    moveRunner(rootDir);
    commitFiles(rootDir, {});
    for (const files of [undefined, ["a/old.test.sh", "a/never.test.sh"]]) {
      const options = { rootDir, baseRef: "main", files };
      const { blockingFindings, advisoryFindings } = runPolicyRatchets(options);
      assert.deepEqual(unwiredFiles(blockingFindings), ["a/old.test.sh"]);
      assert.deepEqual(unwiredFiles(advisoryFindings), ["a/never.test.sh"]);
    }
  });
}

test("equal base and head settings report a repeated finding once", (t) => {
  const uses = "      - uses: some/action@v1";
  const settings = {
    [WORKFLOW]: workflow(uses, uses),
    "automation.json": automation({ requireShaPins: "error" }),
  };
  const rootDir = usePullRequest(t, { base: settings, head: {} });
  const { blockingFindings } = runPolicyRatchets({ rootDir, baseRef: "main" });
  const messages = blockingFindings.map(({ rule, line, message }) => `${rule}:${line}:${message}`);
  assert.equal(new Set(messages).size, messages.length);
});

test("a test that runs after a very long step is wired", () => {
  const longStep = `      - run: |${"\n          a".repeat(200_000)}`;
  const contents = {
    [WORKFLOW]: workflow(longStep, "      - run: bash a/one.test.sh"),
    ...emptyFiles("a/one.test.sh", "a/two.test.sh"),
  };
  assert.deepEqual(unwired(contents), ["a/two.test.sh"]);
});
