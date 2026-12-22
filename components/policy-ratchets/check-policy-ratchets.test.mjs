import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  ConfigurationError,
  DEFAULT_RATCHETS,
  evaluatePolicyRatchets,
  parseArguments,
  runPolicyRatchets,
} from "./check-policy-ratchets.mjs";
import { evaluateIfFormatPacking } from "./lib/workflow-scanners.mjs";

const HERE = import.meta.dirname;
const CLI_PATH = path.join(HERE, "check-policy-ratchets.mjs");

function makeGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "policy-ratchets-test-"));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env });
  return { dir, env };
}

function commitAll(dir, env, message) {
  execFileSync("git", ["add", "-A"], { cwd: dir, env });
  execFileSync("git", ["commit", "-q", "-m", message], { cwd: dir, env });
}

test("policy.json validates against policy.schema.json", () => {
  const ajv = new Ajv2020({ strict: true, validateFormats: false });
  const schema = JSON.parse(fs.readFileSync(path.join(HERE, "policy.schema.json"), "utf8"));
  const validate = ajv.compile(schema);
  assert.equal(validate(DEFAULT_RATCHETS), true, ajv.errorsText(validate.errors));
});

test("ratchet-overrides.schema.json has 1:1 key parity with policy.schema.json and enforces bounds", () => {
  const policySchema = JSON.parse(fs.readFileSync(path.join(HERE, "policy.schema.json"), "utf8"));
  const overridesSchema = JSON.parse(
    fs.readFileSync(path.join(HERE, "ratchet-overrides.schema.json"), "utf8"),
  );

  const policyKeys = Object.keys(policySchema.properties)
    .filter((key) => key !== "$schema" && key !== "schemaVersion")
    .sort((a, b) => a.localeCompare(b));
  const overrideKeys = Object.keys(overridesSchema.properties).sort((a, b) => a.localeCompare(b));
  assert.deepEqual(
    overrideKeys,
    policyKeys,
    "ratchet-overrides.schema.json must expose the exact ratchet key set of policy.schema.json",
  );
  assert.equal(overridesSchema.additionalProperties, false);

  const ajv = new Ajv2020({ strict: true, validateFormats: false });
  const validate = ajv.compile(overridesSchema);

  const { $schema: _schema, schemaVersion: _version, ...defaultOverrides } = DEFAULT_RATCHETS;
  assert.equal(validate(defaultOverrides), true, ajv.errorsText(validate.errors));
  assert.equal(validate({}), true, ajv.errorsText(validate.errors));
  assert.equal(
    validate({
      banIfFormatPacking: true,
      requireShaPins: false,
      contextBudgets: {
        "AGENTS.md": { maxBytes: 4096, maxLines: 80 },
      },
      maxWorkflowInputsByFile: {
        ".github/workflows/pr-check.yml": 10,
      },
    }),
    true,
    ajv.errorsText(validate.errors),
  );

  assert.equal(validate({ unknownRatchet: "error" }), false);
  assert.equal(validate({ contextBudgets: { "AGENTS.md": {} } }), false);
  assert.equal(validate({ contextBudgets: { "AGENTS.md": { unknown: 1 } } }), false);
  assert.equal(validate({ maxInlineRunLines: 0 }), false);
  assert.equal(validate({ maxWorkflowInputsByFile: { "not-a-workflow.yml": 5 } }), false);
});

test("evaluates workflow structural, code, cant-fail, and exact context-budget rules", () => {
  const workflowContent = `name: Sample
# forbidden comment
on:
  workflow_call:
    inputs:
      a: { type: string }
      b: { type: string }
      c: { type: string }
      d: { type: string }
jobs:
  build:
    runs-on: ubuntu-24.04
    if: \${{ a && b && c && fromJSON(d) }}
    env:
      RUN_ME: |
        #!/usr/bin/env bash
        set -euo pipefail
        echo hi
    steps:
      - uses: third-party/action@v1
      - run: |
          echo 1
          echo 2
          echo 3
          echo 4
`;
  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: {
      maxInlineRunLines: 3,
      maxIfOperators: 1,
      maxWorkflowInputs: 3,
      zeroWorkflowComments: "error",
      requireJobTimeout: "error",
      requireShaPins: "error",
      banEnvScripts: "error",
      banLegacyGithubJs: "error",
      maxParams: 3,
      noDeepParentTraversal: "error",
      cantFailTests: "error",
      contextBudgets: {
        "AGENTS.md": { maxBytes: 20, maxLines: 2 },
      },
    },
    files: [
      { path: ".github/workflows/pr-check.yml", content: workflowContent },
      { path: ".github/scripts/legacy.mjs", content: "export const x = 1;\n" },
      {
        path: "src/app.ts",
        content: `import x from "${["..", "..", "..", "outside.ts"].join("/")}";\nexport function many(a: number, b: number, c: number, d: number) { return a + b + c + d; }\n`,
      },
      {
        path: "src/app.test.ts",
        content: `test("empty", () => {\n  const x = 1;\n});\n`,
      },
      {
        path: "AGENTS.md",
        content: "line 1\nline 2\nline 3 exceeding byte cap\n",
      },
    ],
  });

  assert.equal(result.ok, false);
  const rules = new Set(result.blockingFindings.map((item) => item.rule));
  for (const expectedRule of [
    "max-inline-run-lines",
    "ban-env-scripts",
    "max-if-operators",
    "ban-if-fromjson",
    "max-workflow-inputs",
    "zero-workflow-comments",
    "require-job-timeout",
    "require-sha-pins",
    "ban-legacy-github-js",
    "max-params",
    "no-deep-parent-traversal",
    "cant-fail-test",
    "context-budget",
  ]) {
    assert.ok(rules.has(expectedRule), `expected blocking rule ${expectedRule}`);
  }
  const budgetMessages = result.blockingFindings
    .filter((f) => f.rule === "context-budget")
    .map((f) => f.message);
  assert.ok(budgetMessages.some((m) => m.includes("bytes > 20 bytes")));
  assert.ok(budgetMessages.some((m) => m.includes("lines > 2 lines")));
});

test("reads .gitattributes from --base-ref (--source) and scans .github/{workflows,actions}/**/fixtures for BiDi", () => {
  const { dir, env } = makeGitRepo();
  try {
    fs.writeFileSync(
      path.join(dir, "automation.json"),
      JSON.stringify({ schemaVersion: 1, checks: { ratchets: { mode: "enforcing" } } }),
    );
    fs.mkdirSync(path.join(dir, ".github/actions/sample/fixtures"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".github/actions/sample/fixtures/clean.txt"), "hello\n");
    commitAll(dir, env, "base");

    execFileSync("git", ["checkout", "-q", "-b", "pr-branch"], { cwd: dir, env });
    fs.writeFileSync(path.join(dir, ".gitattributes"), "*.dat -text\n");
    fs.writeFileSync(path.join(dir, "payload.dat"), Buffer.from([0xff, 0xfe, 0x00, 0x2e, 0x20]));
    fs.writeFileSync(path.join(dir, "unclassified.dat"), Buffer.from([0xc3, 0x28]));
    fs.writeFileSync(
      path.join(dir, ".github/actions/sample/fixtures/bidi.txt"),
      "safe \u202E reversed\n",
      "utf8",
    );
    fs.mkdirSync(path.join(dir, ".github/scripts/sample/fixtures"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".github/scripts/sample/fixtures/emoji.json"),
      '{"emoji":"\u2600\uFE0F"}\n',
      "utf8",
    );
    commitAll(dir, env, "add tampered gitattributes and bidi fixture");

    const result = runPolicyRatchets({ rootDir: dir, baseRef: "main" });
    assert.equal(result.ok, false);
    const bidiFiles = result.blockingFindings
      .filter((item) => item.rule === "bidi-unicode")
      .map((item) => item.file);
    assert.ok(
      bidiFiles.includes(".github/actions/sample/fixtures/bidi.txt"),
      ".github/{workflows,actions}/**/fixtures/ must be scanned for BiDi",
    );
    assert.ok(
      !bidiFiles.includes(".github/scripts/sample/fixtures/emoji.json"),
      ".github/scripts/**/fixtures/ must be skipped for BiDi",
    );
    assert.ok(
      bidiFiles.includes("unclassified.dat"),
      "PR-branch .gitattributes -text must not bypass base-ref --source check-attr",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("monotonic --base-ref ratcheting allows unchanged legacy debt, blocks regressions, and prevents config loosening", () => {
  const { dir, env } = makeGitRepo();
  try {
    fs.writeFileSync(
      path.join(dir, "automation.json"),
      JSON.stringify({
        schemaVersion: 1,
        checks: { ratchets: { mode: "auto", maxParams: 3 } },
      }),
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "src/legacy.js"),
      "export function legacy(a, b, c, d) { return a + b + c + d; }\n",
    );
    commitAll(dir, env, "base");

    execFileSync("git", ["checkout", "-q", "-b", "feat"], { cwd: dir, env });
    fs.writeFileSync(
      path.join(dir, "src/legacy.js"),
      "export function legacy(a, b, c, d) { return a + b + c + d; }\nexport const ok = 1;\n",
    );
    commitAll(dir, env, "touch legacy without regression");

    const cleanResult = runPolicyRatchets({ rootDir: dir, baseRef: "main" });
    assert.equal(cleanResult.ok, true);
    assert.equal(cleanResult.advisoryFindings.length, 1);

    fs.writeFileSync(
      path.join(dir, "automation.json"),
      JSON.stringify({
        schemaVersion: 1,
        checks: { ratchets: { mode: "auto", maxParams: 10 } },
      }),
    );
    fs.writeFileSync(
      path.join(dir, "src/legacy.js"),
      "export function legacy(a, b, c, d, e) { return a + b + c + d + e; }\n",
    );
    commitAll(dir, env, "try to loosen config and regress");

    const regressed = runPolicyRatchets({ rootDir: dir, baseRef: "main" });
    assert.equal(regressed.ok, false, "base config prevents PR from loosening maxParams");
    assert.ok(regressed.blockingFindings.some((f) => f.rule === "max-params"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI supports --root, --config, --mode, --files, --changed, and --json", () => {
  const { dir, env } = makeGitRepo();
  try {
    fs.mkdirSync(path.join(dir, "custom"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "custom/automation.json"),
      JSON.stringify({
        schemaVersion: 1,
        checks: { ratchets: { mode: "enforcing", maxParams: 2 } },
      }),
    );
    fs.writeFileSync(path.join(dir, "good.js"), "export function ok(a, b) { return a + b; }\n");
    commitAll(dir, env, "init");

    fs.writeFileSync(
      path.join(dir, "good.js"),
      "export function bad(a, b, c) { return a + b + c; }\n",
    );

    const jsonFail = spawnSync(
      process.execPath,
      [CLI_PATH, "--root", dir, "--config", "custom/automation.json", "--changed", "--json"],
      { encoding: "utf8" },
    );
    assert.equal(jsonFail.status, 1, jsonFail.stderr);
    const parsedFail = JSON.parse(jsonFail.stdout);
    assert.equal(parsedFail.ok, false);
    assert.equal(parsedFail.blockingFindings[0].rule, "max-params");

    const advisoryPass = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        "--root",
        dir,
        "--config",
        "custom/automation.json",
        "--mode",
        "advisory",
        "--files",
        "good.js",
        "--json",
      ],
      { encoding: "utf8" },
    );
    assert.equal(advisoryPass.status, 0, advisoryPass.stderr);
    assert.equal(JSON.parse(advisoryPass.stdout).ok, true);

    assert.throws(() => parseArguments(["--mode", "invalid"]), ConfigurationError);
    assert.throws(() => parseArguments(["--unknown"]), ConfigurationError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cant-fail scanner parses Playwright destructured callback params and function-expression callbacks", () => {
  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { cantFailTests: "error" },
    files: [
      {
        path: "e2e/login.spec.ts",
        content: [
          'test("logs in", async ({ page }) => {',
          '  await page.goto("/login");',
          "  await expect(page).toHaveTitle(/Dashboard/);",
          "});",
          "test(",
          '  "logs in with destructured fixture",',
          '  { tag: "@smoke" },',
          "  async ({",
          "    page,",
          "    context,",
          "  }) => {",
          '    await page.goto("/login");',
          "    await expect(page).toHaveTitle(/Dashboard/);",
          "    assert.ok(context);",
          "  },",
          ");",
          'test("function callback with destructured arg", async function ({ page }) {',
          "  await expect(page).toBeVisible();",
          "});",
          'test("destructured callback missing assertions", async ({ page }) => {',
          '  await page.goto("/noop");',
          "});",
          "",
        ].join("\n"),
      },
    ],
  });

  assert.equal(result.ok, false);
  const cantFail = result.blockingFindings.filter((item) => item.rule === "cant-fail-test");
  assert.equal(cantFail.length, 1, JSON.stringify(cantFail));
  assert.match(cantFail[0].message, /destructured callback missing assertions/u);
});

test("auto-mode context-budget compares growth strictly in the violated dimension", () => {
  const ratchets = {
    mode: "auto",
    contextBudgets: {
      "AGENTS.md": { maxBytes: 500, maxLines: 2 },
    },
  };
  const baseFiles = [{ path: "AGENTS.md", content: "line 1\nline 2\nline 3\n" }];

  const longerLineSameLineCount = evaluatePolicyRatchets({
    mode: "auto",
    ratchets,
    baseFiles,
    files: [
      { path: "AGENTS.md", content: "line 1 with extra explanatory words\nline 2\nline 3\n" },
    ],
  });
  assert.equal(
    longerLineSameLineCount.ok,
    true,
    `lengthening an existing line without adding lines must stay advisory: ${JSON.stringify(longerLineSameLineCount.blockingFindings)}`,
  );
  assert.equal(longerLineSameLineCount.advisoryFindings.length, 1);

  const addedLine = evaluatePolicyRatchets({
    mode: "auto",
    ratchets,
    baseFiles,
    files: [{ path: "AGENTS.md", content: "line 1\nline 2\nline 3\nline 4\n" }],
  });
  assert.equal(addedLine.ok, false, "adding a line above legacy line debt must block");
  assert.equal(addedLine.blockingFindings.length, 1);
  assert.match(addedLine.blockingFindings[0].message, /line budget exceeded/u);
});

test("cant-fail scanner handles Python triple-quoted strings with column-0 lines and helpers", () => {
  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { cantFailTests: "error" },
    files: [
      {
        path: "tests/test_sources.py",
        content: [
          "def _assert_registered(result):",
          "    assert result is not None",
          "",
          "class TestSources:",
          "    def test_triple_quoted_column_zero_with_real_assertion(self) -> None:",
          '        module_code = \'\'\'"""Synthetic module."""',
          "",
          "from __future__ import annotations",
          "",
          "def helper():",
          "    return 1",
          "'''",
          "        self.assertIn('annotations', module_code)",
          "",
          "    def test_triple_quoted_fake_assert_only(self) -> None:",
          "        module_code = '''",
          "from __future__ import annotations",
          "assert True",
          "'''",
          "        _ = len(module_code)",
          "",
          "    def test_uses_python_helper(self) -> None:",
          "        _assert_registered('ok')",
          "",
        ].join("\n"),
      },
    ],
  });

  assert.equal(result.ok, false);
  const cantFail = result.blockingFindings.filter((item) => item.rule === "cant-fail-test");
  assert.equal(cantFail.length, 1, JSON.stringify(cantFail));
  assert.match(cantFail[0].message, /test_triple_quoted_fake_assert_only.*zero assertions/u);
});

test("cant-fail scanner tracks JS nested template literals, multiline strings, and block comments", () => {
  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { cantFailTests: "error" },
    files: [
      {
        path: "scripts/lock-changes.test.cjs",
        content: [
          'test("nested template literal with braces and quotes", (t) => {',
          "  /* stray closing brace in block comment: } */",
          "  const after = `${committed.replace(",
          '    "dependencies:\\n",',
          `    \`$&    { a/b@\${a}: {commit: sha1-\${a}, ref: a"}, c/d@\${b}: {commit: sha1-\${b}, ref: "c}\\n\`,`,
          `  )}    # "}, 'actions/checkout@v7': {ref: 'v7', commit: 'sha1-\${NEW}', repo_id: 7}}\\n\`;`,
          "  assert.equal(after.length > 0, true);",
          "});",
          'test("nested template literal missing assertions", (t) => {',
          "  const after = `${committed.replace(",
          '    "dependencies:\\n",',
          '    `$& { ref: "c}\\n`,',
          '  )} # "}}`;',
          "  void after;",
          "});",
          "",
        ].join("\n"),
      },
    ],
  });

  assert.equal(result.ok, false);
  const cantFail = result.blockingFindings.filter((item) => item.rule === "cant-fail-test");
  assert.equal(cantFail.length, 1, JSON.stringify(cantFail));
  assert.match(cantFail[0].message, /nested template literal missing assertions.*zero assertions/u);
});

test("cant-fail scanner masks JS string literals and comments before focused-test and inert-assertion checks", () => {
  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { cantFailTests: "error" },
    files: [
      {
        path: "src/repository-checks.test.ts",
        content: [
          'test("scanner fixture strings do not trigger false positives", () => {',
          "  const fixtures = [",
          "    'test(\"inert\", () => { expect(true).toBe(true); expect(x).toBe(x); });',",
          "    'it.only(\"focused\", () => { expect(1).toBe(1); });',",
          "  ];",
          '  // it.only("commented", () => { expect(true).toBe(true); });',
          "  assert.equal(fixtures.length, 2);",
          "});",
          'it.only("real focused test", () => {',
          "  expect(actual).toBe(expected);",
          "});",
          'test("real inert test", () => {',
          "  expect(true).toBe(true);",
          "});",
          "",
        ].join("\n"),
      },
    ],
  });

  assert.equal(result.ok, false);
  const cantFail = result.blockingFindings.filter((item) => item.rule === "cant-fail-test");
  assert.equal(cantFail.length, 2, JSON.stringify(cantFail));
  assert.ok(
    cantFail.some((f) => /focused test modifier/u.test(f.message) && f.line === 9),
    JSON.stringify(cantFail),
  );
  assert.ok(
    cantFail.some(
      (f) => /real inert test.*inert constant or self-comparison/u.test(f.message) && f.line === 13,
    ),
    JSON.stringify(cantFail),
  );
});

test("cant-fail scanner preserves dynamic and tagged JS template literals during inert-assertion checks", () => {
  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { cantFailTests: "error" },
    files: [
      {
        path: "src/dynamic-templates.test.ts",
        content: [
          'test("interpolated and tagged templates are dynamic", () => {',
          `  expect(\`\${next()}\`).toBe(\`\${next()}\`);`,
          "  expect(tag`value`).toBe(tag`value`);",
          "  expect(getTag()`value`).toBe(getTag()`value`);",
          `  const sample = \`\${x} it.only("f", () => { expect(true).toBe(true); })\`;`,
          "  assert.ok(sample);",
          "});",
          'test("untagged constant template self-compare is still inert", () => {',
          "  expect(`constant`).toBe(`constant`);",
          "});",
          "",
        ].join("\n"),
      },
    ],
  });

  assert.equal(result.ok, false);
  const cantFail = result.blockingFindings.filter((item) => item.rule === "cant-fail-test");
  assert.equal(cantFail.length, 1, JSON.stringify(cantFail));
  assert.match(
    cantFail[0].message,
    /untagged constant template self-compare is still inert.*inert constant or self-comparison/u,
  );
});

test("cant-fail scanner excludes Python string fixtures from helper discovery", () => {
  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { cantFailTests: "error" },
    files: [
      {
        path: "tests/test_helper_fixtures.py",
        content: [
          'FIXTURE = """',
          "def helper():",
          "    assert False",
          '"""',
          "",
          "def helper():",
          "    return 1",
          "",
          "def helper_with_string_assert():",
          '    return """',
          "    assert False",
          '    """',
          "",
          "def test_calls_non_asserting_helper():",
          "    helper()",
          "",
          "def test_calls_string_assert_helper():",
          "    helper_with_string_assert()",
          "",
        ].join("\n"),
      },
    ],
  });

  assert.equal(result.ok, false);
  const cantFail = result.blockingFindings.filter((item) => item.rule === "cant-fail-test");
  assert.equal(cantFail.length, 2, JSON.stringify(cantFail));
  assert.ok(
    cantFail.some((f) => /test_calls_non_asserting_helper.*zero assertions/u.test(f.message)),
    JSON.stringify(cantFail),
  );
  assert.ok(
    cantFail.some((f) => /test_calls_string_assert_helper.*zero assertions/u.test(f.message)),
    JSON.stringify(cantFail),
  );
});

test("cant-fail scanner skips expression-bodied JS arrow callbacks and detects generic TS helpers", () => {
  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { cantFailTests: "error" },
    files: [
      {
        path: "test/cli.test.ts",
        content: [
          "async function signalWhile<T extends { dir: string; reached: (parent: string) => boolean }>(",
          "  signal: string,",
          "  setup: (fakes: string) => T & { java?: string },",
          ") {",
          "  const phase = setup(signal);",
          "  assert.ok(phase.dir.length > 0);",
          "  return phase;",
          "}",
          "test(",
          '  "expression-bodied arrow calling helper with nested callback",',
          "  { timeout: 60_000 },",
          "  () =>",
          "    signalWhile(signal, (fakes) => {",
          "      const drawing = fakes;",
          "      return { dir: drawing, reached: () => true };",
          "    }),",
          ");",
          "test(",
          '  "expression-bodied arrow calling helper with nested object literal",',
          "  { timeout: 60_000 },",
          "  () =>",
          "    signalWhile(signal, () => ({",
          '      dir: "grid",',
          "      reached: (parent) => {",
          "        return parent.length > 0;",
          "      },",
          "    })),",
          ");",
          'test("expression-bodied arrow with ternary object literal", () => (ok) ? { a: 1 } : { b: 2 });',
          "test(",
          '  "block-bodied arrow calling generic TS helper",',
          "  { timeout: 30_000 },",
          "  async () => {",
          '    await signalWhile(signal, () => ({ dir: "ok", reached: () => true }));',
          "  },",
          ");",
          'test("block body with default arrow param missing assertions", (fn = () => { return 1; }) => {',
          "  const x = fn();",
          "  void x;",
          "});",
          'test("block body with comment between arrow and brace missing assertions", () => /* comment */ {',
          "  const x = 1;",
          "  void x;",
          "});",
          "",
        ].join("\n"),
      },
    ],
  });

  assert.equal(result.ok, false);
  const cantFail = result.blockingFindings.filter((item) => item.rule === "cant-fail-test");
  assert.equal(cantFail.length, 2, JSON.stringify(cantFail));
  assert.ok(
    cantFail.some((f) =>
      /block body with default arrow param missing assertions.*zero assertions/u.test(f.message),
    ),
    JSON.stringify(cantFail),
  );
  assert.ok(
    cantFail.some((f) =>
      /block body with comment between arrow and brace missing assertions.*zero assertions/u.test(
        f.message,
      ),
    ),
    JSON.stringify(cantFail),
  );
});

test("cant-fail scanner scans parenthesized block-bodied JS callbacks while skipping wrapper calls", () => {
  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { cantFailTests: "error" },
    files: [
      {
        path: "test/parenthesized.test.ts",
        content: [
          'test("parenthesized arrow missing assertions", (() => {',
          "  const x = 1;",
          "  void x;",
          "}));",
          'test("parenthesized async arrow with destructured arg missing assertions", (async ({ page }) => {',
          '  await page.goto("/empty");',
          "}));",
          'test("parenthesized function expression missing assertions", (function () {',
          "  const x = 1;",
          "  void x;",
          "}));",
          'test("parenthesized arrow with typed param and return type missing assertions", ((a: () => void): Promise<void> => {',
          "  void a;",
          "}));",
          'test("parenthesized arrow with real assertion", (() => {',
          "  assert.equal(1 + 1, 2);",
          "}));",
          'test("parenthesized expression-bodied arrow calling helper", (() =>',
          "  runHelper(() => {",
          "    return 1;",
          "  })),",
          ");",
          'test("higher-order wrapper call returning test fn", wrapTest(() => {',
          "  const x = 1;",
          "  void x;",
          "}));",
          "",
        ].join("\n"),
      },
    ],
  });

  assert.equal(result.ok, false);
  const cantFail = result.blockingFindings.filter((item) => item.rule === "cant-fail-test");
  assert.equal(cantFail.length, 4, JSON.stringify(cantFail));
  for (const expected of [
    /parenthesized arrow missing assertions.*zero assertions/u,
    /parenthesized async arrow with destructured arg missing assertions.*zero assertions/u,
    /parenthesized function expression missing assertions.*zero assertions/u,
    /parenthesized arrow with typed param and return type missing assertions.*zero assertions/u,
  ]) {
    assert.ok(
      cantFail.some((f) => expected.test(f.message)),
      `missing finding matching ${String(expected)} in ${JSON.stringify(cantFail)}`,
    );
  }
});

test("ban-if-format-packing flags multi-placeholder format() calls in YAML if: expressions", () => {
  const workflowContent = `name: Packed If Expressions
on: pull_request
jobs:
  simple:
    runs-on: ubuntu-24.04
    if: \${{ format('{0}:{1}', a, b) == 'true:true' }}
    steps:
      - if: \${{ contains(format('{0}:{1}', a, b), 'true') }}
        run: echo ok
  twelve:
    runs-on: ubuntu-24.04
    if: \${{ format('{0}:{1}:{2}:{3}:{4}:{5}:{6}:{7}:{8}:{9}:{10}:{11}', a, b, c, d, e, f, g, h, i, j, k, l) == 'true:true:true:true:true:true:true:true:true:true:true:true' }}
    steps:
      - run: echo ok
  nested:
    runs-on: ubuntu-24.04
    if: \${{ contains(',a:b,', format(',{0}:{1},', x, y)) }}
    steps:
      - run: echo ok
  folded:
    runs-on: ubuntu-24.04
    if: >-
      \${{ !cancelled()
      && format('{0}:{1}',
        needs.a.result,
        needs.b.result) == 'success:success' }}
    steps:
      - if: '\${{ format(''{0}:{1}'', a, b) == ''x:y'' }}'
        run: echo ok
  nested-format:
    runs-on: ubuntu-24.04
    if: \${{ format('prefix:{0}', FORMAT('{0}:{1}', x, y)) == 'prefix:a:b' }}
    steps:
      - run: echo ok
`;

  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { banIfFormatPacking: "error" },
    files: [{ path: ".github/workflows/packed.yml", content: workflowContent }],
  });

  assert.equal(result.ok, false);
  const packingFindings = result.blockingFindings.filter(
    (item) => item.rule === "ban-if-format-packing",
  );
  assert.equal(packingFindings.length, 7, JSON.stringify(packingFindings));
  assert.deepEqual(
    packingFindings.map((item) => item.line).sort((a, b) => a - b),
    [6, 8, 12, 17, 22, 28, 32],
  );
  for (const finding of packingFindings) {
    assert.equal(
      finding.message,
      "if: expression packs multiple conditions into format(...); evaluate compound routing in a typed gate job or step output.",
    );
  }
});

test("ban-if-format-packing allows single-placeholder format(), non-if keys, and respects off/warn/auto modes", () => {
  const cleanWorkflow = `name: Clean Format Usage
on: pull_request
jobs:
  clean:
    runs-on: ubuntu-24.04
    if: \${{ github.ref == format('refs/heads/{0}', github.event.repository.default_branch) && !contains(',a,b,', format(',{0},', needs.a.result)) && format('{{"a":"{0}"}}', x) != '' && format('{{0}}:{0}', x) != '' }}
    env:
      PACKED_ENV: \${{ format('{0}:{1}', a, b) }}
    steps:
      - if: \${{ inputs.msg == 'format(''{0}:{1}'', a, b)' && inputs.format('{0}:{1}', a, b) == '' }}
        uses: melodic-software/ci-workflows/.github/actions/sample@main
        with:
          options-json: \${{ format('{{"a":"{0}","b":"{1}"}}', x, y) }}
      - run: |
          echo "if: \${{ format('{0}:{1}', a, b) }}"
`;

  const cleanResult = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { banIfFormatPacking: "error" },
    files: [{ path: ".github/workflows/clean.yml", content: cleanWorkflow }],
  });
  const cleanPacking = cleanResult.blockingFindings.filter(
    (item) => item.rule === "ban-if-format-packing",
  );
  assert.equal(cleanPacking.length, 0, JSON.stringify(cleanPacking));

  const packedWorkflow = `name: Mode Check
on: pull_request
jobs:
  check:
    runs-on: ubuntu-24.04
    if: \${{ format('{0}:{1}', a, b) == 'true:true' }}
    steps:
      - run: echo ok
`;

  assert.equal(DEFAULT_RATCHETS.banIfFormatPacking, "error");
  assert.equal(
    evaluateIfFormatPacking([{ path: ".github/workflows/mode.yml", content: packedWorkflow }])
      .length,
    1,
  );
  const defaultResult = evaluatePolicyRatchets({
    mode: "enforcing",
    files: [{ path: ".github/workflows/mode.yml", content: packedWorkflow }],
  });
  assert.equal(
    defaultResult.blockingFindings.filter((item) => item.rule === "ban-if-format-packing").length,
    1,
  );
  const offResult = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { banIfFormatPacking: "off" },
    files: [{ path: ".github/workflows/mode.yml", content: packedWorkflow }],
  });
  assert.equal(
    offResult.blockingFindings.filter((item) => item.rule === "ban-if-format-packing").length,
    0,
  );
  assert.equal(
    offResult.advisoryFindings.filter((item) => item.rule === "ban-if-format-packing").length,
    0,
  );

  const warnResult = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { banIfFormatPacking: "warn" },
    files: [{ path: ".github/workflows/mode.yml", content: packedWorkflow }],
  });
  assert.equal(
    warnResult.blockingFindings.filter((item) => item.rule === "ban-if-format-packing").length,
    0,
  );
  assert.equal(
    warnResult.advisoryFindings.filter((item) => item.rule === "ban-if-format-packing").length,
    1,
  );

  const grownWorkflow = packedWorkflow.replace(
    "format('{0}:{1}', a, b)",
    "format('{0}:{1}:{2}', a, b, c)",
  );
  const autoUnchanged = evaluatePolicyRatchets({
    mode: "auto",
    ratchets: { banIfFormatPacking: "error" },
    baseFiles: [{ path: ".github/workflows/mode.yml", content: packedWorkflow }],
    files: [{ path: ".github/workflows/mode.yml", content: packedWorkflow }],
  });
  assert.equal(
    autoUnchanged.blockingFindings.filter((item) => item.rule === "ban-if-format-packing").length,
    0,
  );
  assert.equal(
    autoUnchanged.advisoryFindings.filter((item) => item.rule === "ban-if-format-packing").length,
    1,
  );

  const autoRegressed = evaluatePolicyRatchets({
    mode: "auto",
    ratchets: { banIfFormatPacking: "error" },
    baseFiles: [{ path: ".github/workflows/mode.yml", content: packedWorkflow }],
    files: [{ path: ".github/workflows/mode.yml", content: grownWorkflow }],
  });
  assert.equal(
    autoRegressed.blockingFindings.filter((item) => item.rule === "ban-if-format-packing").length,
    1,
  );
});

test("ban-if-format-packing strips YAML comments outside quotes while preserving hashes inside strings", () => {
  const workflowContent = `name: Comment Handling
on: pull_request
jobs:
  commented-bypass-single:
    runs-on: ubuntu-24.04
    if: '\${{ format(''{0}:{1}'', true, false) == ''true:false'' }}' # routing
    steps:
      - run: echo ok
  commented-bypass-double:
    runs-on: ubuntu-24.04
    if: "\${{ contains(x, ' # hash') && format('{0}:{1}', a, b) == 'x:y' }}" # routing
    steps:
      - run: echo ok
  commented-out-plain:
    runs-on: ubuntu-24.04
    if: true # Previously format('{0}:{1}', true, false)
    steps:
      - if: \${{ contains(x, ' # format(''{0}:{1}'', a, b)') }} # format('{0}:{1}', c, d)
        run: echo ok
  multiline-plain-comment:
    runs-on: ubuntu-24.04
    if: \${{ a == 'foo'
      # format('{0}:{1}', a, b)
      && b == 'bar' }} # trailing format('{0}:{1}', c, d)
    steps:
      - run: echo ok
`;

  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    ratchets: { banIfFormatPacking: "error" },
    files: [{ path: ".github/workflows/comments.yml", content: workflowContent }],
  });

  assert.equal(result.ok, false);
  const findings = result.blockingFindings.filter((item) => item.rule === "ban-if-format-packing");
  assert.deepEqual(
    findings.map((item) => item.line).sort((a, b) => a - b),
    [6, 11],
    JSON.stringify(findings),
  );
});
