import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { runPolicyRatchets } from "./check-policy-ratchets.mjs";
import {
  CODEPOINT_RULES,
  DEFAULT_RATCHETS,
  evaluateBannedGdtoolkitConfigs,
  evaluateBidiUnicode,
  evaluateCantFailTests,
  evaluateContextBudgets,
  evaluateDeepParentTraversals,
  evaluateDiffMutationReport,
  evaluateInlineRunLines,
  evaluateInlineScriptLines,
  scanBytesForBidiUnicode,
  scanRepositoryEntriesForBidiUnicode,
} from "./lib/code-scanners.mjs";
import { evaluatePolicyRatchets, resolvePolicyRatchetSettings } from "./lib/evaluator.mjs";
import { commitFiles, git, useRepository, writeFiles } from "./test-repository.mjs";

test("bidi-unicode covers all 10 standards codepoint rules, UTF-16, invalid UTF-8, and binary exclusions", () => {
  assert.equal(CODEPOINT_RULES.length, 10);
  const sampleCodePoints = [
    0x0000, 0x061c, 0x200b, 0x202e, 0x2060, 0x2066, 0xfe0f, 0xfeff, 0xe0001, 0xe0100,
  ];
  const content = sampleCodePoints.map((cp) => String.fromCodePoint(cp)).join("\n");
  const findings = evaluateBidiUnicode([{ path: "src/sample.ts", content }]);
  assert.equal(findings.length, 10);
  assert.deepEqual(
    findings.map((f) => f.category),
    CODEPOINT_RULES.map((r) => r.category),
  );

  const binarySkipped = scanRepositoryEntriesForBidiUnicode(
    [
      { path: "assets/logo.png", bytes: new Uint8Array([0x00, 0xff, 0xfe, 0x00]) },
      { path: "vendor/custom.binblob", bytes: new Uint8Array([0x00, 0xff]) },
      { path: "notes/raw.data", bytes: new Uint8Array([0xff, 0xfe]) },
    ],
    "error",
    new Set(["vendor/custom.binblob"]),
  );
  assert.equal(binarySkipped.skippedBinaryCount, 2);
  assert.equal(binarySkipped.scannedCount, 1);

  const invalidUtf8 = scanBytesForBidiUnicode(
    new Uint8Array([0x80, 0x81]),
    "unclassified/blob.xyz",
  );
  assert.equal(invalidUtf8.skipped, false);
  assert.equal(invalidUtf8.findings[0]?.category, "unclassified-non-utf8");

  const excludedScan = scanRepositoryEntriesForBidiUnicode(
    [
      { path: "sources/video/info.json", content: "hi\u200B\uFE0F" },
      { path: "courses/mod/a.json", content: "ok\u200C" },
      { path: "scripts/check.ts", content: "const x = '\u200B';\n" },
    ],
    "error",
    undefined,
    ["courses/**", "sources/**"],
  );
  assert.equal(excludedScan.scannedCount, 1);
  assert.equal(excludedScan.skippedBinaryCount, 0);
  assert.deepEqual(
    excludedScan.findings.map((f) => f.file),
    ["scripts/check.ts"],
  );
});

test("cant-fail-scanner detects weak tests across all 6 languages and runner configs", () => {
  const files = [
    {
      path: "src/a.test.ts",
      content: [
        'test("zero", () => { const a = 1; });',
        'test("inert", () => { expect(true).toBe(true); expect(x).toBe(x); });',
        'test("recomputed", () => { expect(sum(1, 2)).toBe(sum(1, 2)); });',
        'test("conditional", () => { if (ok) { expect(1).toBe(2); } });',
        'test("mockOnly", () => { expect(fn).toHaveBeenCalledWith(1); });',
        'it.only("focused", () => { expect(1).toBe(1); });',
        "function assertValid(v: number) { expect(v).toBeGreaterThan(0); }",
        'test("usesHelper", () => { assertValid(5); });',
        'test("mockCallbackEarlyReturn", async () => {\n  const fetchPage = async (n: number) => {\n    if (n === 0) {\n      return 1;\n    }\n    return 2;\n  };\n  expect(await fetchPage(0)).toBe(1);\n});',
        'test("outerEarlyReturn", () => {\n  if (!ready) {\n    return;\n  }\n  expect(ready).toBe(true);\n});',
      ].join("\n"),
    },
    {
      path: "tests/test_sample.py",
      content: [
        "def test_empty():",
        "    x = 1",
        "",
        "def test_ok_after_if():",
        "    if True:",
        "        x = 2",
        "    assert x == 2",
      ].join("\n"),
    },
    { path: "tests/SampleTests.cs", content: "[Fact]\npublic void EmptyTest() { var x = 1; }" },
    { path: "pkg/sample_test.go", content: "func TestEmpty(t *testing.T) { _ = 1 }" },
    { path: "tests/sample_test.sh", content: "test_empty() {\n  echo hi\n}" },
    { path: "tests/Sample.Tests.ps1", content: 'It "does nothing" {\n  $a = 1\n}' },
    { path: "playwright.config.ts", content: "export default { retries: 2 };" },
  ];
  const findings = evaluateCantFailTests(files, "error");
  const kinds = new Set(findings.map((f) => f.kind));
  const languages = new Set(findings.map((f) => f.language));
  assert.ok(kinds.has("zero-assertion"));
  assert.ok(kinds.has("inert-assertion"));
  assert.ok(kinds.has("recomputed-expectation"));
  assert.ok(kinds.has("conditional-assertion"));
  assert.ok(kinds.has("mock-only-oracle"));
  assert.ok(kinds.has("flaky-passes-suite"));
  assert.ok(kinds.has("only-not-forbidden"));
  const missingLanguages = [
    "bash",
    "config",
    "csharp",
    "go",
    "js-ts",
    "python",
    "powershell",
  ].filter((language) => !languages.has(language));
  assert.deepEqual(missingLanguages, []);
  const names = findings.map((f) => f.name);
  assert.ok(!names.includes("usesHelper"));
  assert.ok(!names.includes("test_ok_after_if"));
  assert.ok(!names.includes("mockCallbackEarlyReturn"));
  assert.ok(
    findings.some((f) => f.name === "outerEarlyReturn" && f.kind === "conditional-assertion"),
  );
});

function namesAndKinds(path, content) {
  return evaluateCantFailTests([{ path, content }], "error").map(({ name, kind }) => [name, kind]);
}

test("evaluateCantFailTests allows returned assertions in JS/TS and Bats assert_success", () => {
  const jsFindings = namesAndKinds(
    "src/async.test.ts",
    [
      "function verifyResult(value: number) { expect(value).toBe(42); }",
      'test("returns promise assertion", () => {',
      "  return expect(load()).rejects.toThrow();",
      "});",
      'test("returns helper assertion", () => {',
      "  return verifyResult(42);",
      "});",
      'test("returns early before assertion", () => {',
      "  if (!ready) return;",
      "  return expect(load()).rejects.toThrow();",
      "});",
    ].join("\n"),
  );
  assert.deepEqual(jsFindings, [["returns early before assertion", "conditional-assertion"]]);

  const batsFindings = namesAndKinds(
    "tests/cli.bats",
    ['@test "exits zero on valid input" {', "  run my_cli --valid", "  assert_success", "}"].join(
      "\n",
    ),
  );
  assert.deepEqual(batsFindings, []);
});

test("evaluateCantFailTests scans JS/TS test bodies past destructured params and options objects", () => {
  const content = [
    'import { expect, test as it } from "@playwright/test";',
    "function verifyDestructured({ value }: { value: number }) {",
    "  expect(value).toBe(1);",
    "}",
    'it("destructured fixture asserts", async ({ page: browserPage }) => {',
    '  await browserPage.goto("/login");',
    '  await expect(browserPage).toHaveScreenshot("login.png");',
    "});",
    'it("options object and destructured fixture", { tag: "@smoke" }, async ({ page }) => {',
    '  await expect(page).toHaveTitle("Home");',
    "});",
    'it("function expression with destructured fixture", async function ({ page }) {',
    "  verifyDestructured({ value: 1 });",
    "});",
    'it("empty destructured fixture still fails", async ({ page }) => {',
    '  await page.goto("/empty");',
    "});",
  ].join("\n");
  const findings = namesAndKinds("tests/e2e/specs/identity-pages.spec.ts", content);
  assert.deepEqual(findings, [["empty destructured fixture still fails", "zero-assertion"]]);
});

test("evaluateCantFailTests reads a PowerShell pipeline that goes on after a line break", () => {
  const content = [
    'It "asserts on the next line" {',
    "  Get-Thing |",
    "    Should -Be 1",
    "}",
    'It "asserts at the end of a longer pipeline" {',
    "  Get-Thing |",
    "    Select-Object -First 1 |",
    "    Should -Be 1",
    "}",
    'It "compares a value with itself" {',
    "  $actual |",
    "    Should -Be $actual",
    "}",
    'It "compares two literals" { 1 |',
    "    Should -Be 1",
    "}",
    'It "asserts nothing" {',
    "  # Get-Thing |",
    "  Should-Run",
    "}",
  ].join("\n");
  const findings = evaluateCantFailTests([{ path: "modules/Sample.Tests.ps1", content }], "error");
  assert.deepEqual(
    findings.map(({ name, kind, line }) => [name, kind, line]),
    [
      ["compares a value with itself", "inert-assertion", 11],
      ["compares two literals", "inert-assertion", 14],
      ["asserts nothing", "zero-assertion", 17],
    ],
  );
});

const EXEMPT = ["cant-fail-ok", ""].join(":");
const pesterKinds = (...lines) =>
  evaluateCantFailTests(
    [{ path: "modules/Sample.Tests.ps1", content: ['It "a" {', ...lines, "}"].join("\n") }],
    "error",
  ).map(({ kind }) => kind);

test("evaluateCantFailTests follows a PowerShell pipeline past comments and blank lines", () => {
  for (const between of [
    ["2 | # note"],
    ["2 |", "# note"],
    ["2 |", ""],
    ["2 | # a", "", "# b |"],
  ]) {
    assert.deepEqual(pesterKinds(...between, "Should -Be 1"), [], between.join("\n"));
  }
  assert.deepEqual(pesterKinds("'a |'", "Should-Run"), ["zero-assertion"]);
  assert.deepEqual(pesterKinds(`1 | # ${EXEMPT} smoke run`, "Should -Be 1"), []);
});

test("evaluateCantFailTests compares a Pester value only with the start of its pipeline", () => {
  for (const line of [
    "1 | Should -Be 1",
    "(1 | Should -Be 1)",
    "$null = 1 | Should -Be 1",
    "return 1 | Should -Be 1",
    "[int]1 | Should -Be 1",
    "$true | Should -BeExactly $true",
    "$a = $x | Should -Be $x -Because 'no'",
  ]) {
    assert.deepEqual(pesterKinds(line), ["inert-assertion"], line);
  }
  for (const line of [
    "Get-Thing -First 1 | Should -Be 1",
    "11 | Should -Be 1",
    "Get-Thing -Fixture $x | Should -Be $x",
    "Get-Thing -Force $true | Should -Be $true",
    "tool --name=$x | Should -Be $x",
    "$x | Should -Be $x.Value",
    "$x | Should -Be $x[0]",
  ]) {
    assert.deepEqual(pesterKinds(line), [], line);
  }
  assert.deepEqual(pesterKinds("Get-Thing -Fixture $x |", "  Should -BeExactly $x.Value"), []);
});

test("evaluateCantFailTests joins the lines of a command that a backtick continues", () => {
  for (const lines of [
    ["Get-Thing -First `", "  1 | Should -Be 1"],
    ["Get-Thing -Fixture `", "  $x |", "  Should -Be $x"],
    ["Get-Thing | `", "  Should -Be 1"],
  ]) {
    assert.deepEqual(pesterKinds(...lines), [], lines.join("\n"));
  }
  for (const lines of [
    ["$x `", "  | Should -Be $x"],
    ["$x | Should `", "  -Be $x"],
    ["Get-Thing `", "", "1 | Should -Be 1"],
    ["Get-Thing `", "# note", "1 | Should -Be 1"],
    ["Get-Thing ``", "1 | Should -Be 1"],
    ["Get-Thing # note `", "1 | Should -Be 1"],
    ['$text = "a `', '"', "1 | Should -Be 1"],
  ]) {
    assert.deepEqual(pesterKinds(...lines), ["inert-assertion"], lines.join("\n"));
  }
  for (const lines of [
    ["if ($a) { `", "return", "}", "$x | Should -Be 3"],
    ["Get-Thing; `", "if ($a) {", "$x | Should -Be 3", "}"],
  ]) {
    assert.deepEqual(pesterKinds(...lines), ["conditional-assertion"], lines.join("\n"));
  }
});

test("evaluateCantFailTests joins a pipeline whose next line starts with a pipe", () => {
  for (const lines of [
    ["$x", "| Should -Be $x"],
    ["$x # note", "  | Should -Be $x"],
    ["$x", "# note", "| Should -Be $x"],
    ["$x `", "# note", "| Should -Be $x"],
    ["$x", "| Should `", "  -Be $x"],
  ]) {
    assert.deepEqual(pesterKinds(...lines), ["inert-assertion"], lines.join("\n"));
  }
  for (const lines of [
    ["Get-Thing", "| Select-Object -First 1", "| Should -Be 1"],
    ["Get-Thing -Fixture $x", "| Should -Be $x"],
    ["$x", "", "| Should -Be $x"],
    ["$x", "|| Get-Thing | Should -Be $x"],
    ["$x", "$text = 'a", "| b'", "$text | Should -Be $x"],
  ]) {
    assert.deepEqual(pesterKinds(...lines), [], lines.join("\n"));
  }
});

test("evaluateCantFailTests treats PowerShell backticks as continuations and escapes while preserving JS template literals", () => {
  const psContent = [
    'It "asserts after backtick continuation" {',
    "  $out = Invoke-Thing `",
    '    -Path "C:\\dir\\" `',
    '    -Label "ok"',
    '  $out | Should -Be "ok"',
    "}",
    'It "asserts before backtick continuation" {',
    "  $actual | Should -Be 1",
    "  $cleanup = Remove-Thing `",
    '    -Path "C:\\tmp\\file"',
    "}",
    'It "empty block after backtick block still fails" {',
    "  $x = 1 `",
    "    + 2",
    "}",
    'It "handles backtick escapes and comments" {',
    "  # don't treat apostrophe in comment as quote",
    "  $raw = Write-Output `{not-a-brace`}",
    '  $quoted = "say `"hi`" {still-in-string}"',
    "  $single = 'don''t {close}'",
    "  $quoted | Should -Be $single",
    "}",
    'It "empty with mid-token hash" { Write-Output foo#bar }',
    'It "empty with mid-token block opener" { Write-Output foo<#bar }',
  ].join("\n");
  const psFindings = namesAndKinds("modules/Sample.Tests.ps1", psContent);
  assert.deepEqual(psFindings, [
    ["empty block after backtick block still fails", "zero-assertion"],
    ["empty with mid-token hash", "zero-assertion"],
    ["empty with mid-token block opener", "zero-assertion"],
  ]);

  const jsContent = [
    'test("template literal braces stay quoted", () => {',
    "  const text = `unbalanced } brace`;",
    '  expect(text).toContain("brace");',
    "});",
    'test("empty after template literal still fails", () => {',
    "  const x = `still } quoted`;",
    "});",
  ].join("\n");
  const jsFindings = namesAndKinds("src/template.test.ts", jsContent);
  assert.deepEqual(jsFindings, [["empty after template literal still fails", "zero-assertion"]]);
});

const bashKinds = (...lines) =>
  evaluateCantFailTests(
    [{ path: "tests/sample_test.sh", content: ["test_a() {", ...lines, "}"].join("\n") }],
    "error",
  ).map(({ kind }) => kind);

test("evaluateCantFailTests ends a Bash conditional at its own fi", () => {
  const nested = ["if a; then", "if b; then", "run", "fi", '[ "$x" = 1 ]', "fi"];
  assert.deepEqual(bashKinds(...nested), ["conditional-assertion"]);
  assert.deepEqual(bashKinds(...nested, '[ "$y" = 2 ]'), []);
  assert.deepEqual(bashKinds("if a; then run; fi", '[ "$x" = 1 ]'), []);
  assert.deepEqual(bashKinds("if a; then run; fi; [ 1 = 2 ]"), []);
  assert.deepEqual(bashKinds("if a; then", "run", '[ "$x" = 1 ]; fi'), ["conditional-assertion"]);
  assert.deepEqual(bashKinds("if [ -f x ]; then run; fi"), ["conditional-assertion"]);
  for (const pattern of ["if)", "if | other)", "other | if)"]) {
    const lines = ["if a; then", '[ "$x" = 1 ]', `case "$m" in ${pattern} run ;; esac`, "fi"];
    assert.deepEqual(bashKinds(...lines), ["conditional-assertion"]);
  }
  assert.deepEqual(bashKinds("for f in *; do if a; then", '[ "$x" = 1 ]', "fi", "done"), [
    "conditional-assertion",
  ]);
});

for (const [name, ...lines] of [
  ["a here-document with if", "cat > s.py <<'P-Y'", "if a:", "  b()", "P-Y"],
  ["quoted code with if", "node -e '", "if (a) b();", "'"],
  ["a fi after a command", "if a; then", "run; fi"],
  ["a fi after a continued line", "if a; then run \\", "--x; fi"],
  ["a fi after an ampersand", "if a; then run & fi"],
  ["a fi after a brace", "if a; then { run; } fi"],
  ["a case pattern named if", "case $a in", "if) run ;;", "esac"],
]) {
  test(`a Bash assertion after ${name} is unconditional`, () => {
    assert.deepEqual(bashKinds(...lines, "if c; then", "run", "fi", '[ "$x" = 1 ]'), []);
  });
}

test("evaluateCantFailTests reads a test of more than 240 lines", () => {
  const content = ['test("long", () => {', ...Array(300).fill("  run();"), "});"].join("\n");
  const findings = evaluateCantFailTests([{ path: "src/long.test.ts", content }], "error");
  assert.deepEqual(
    findings.map(({ name, kind }) => [name, kind]),
    [["long", "zero-assertion"]],
  );
});

test("Go failure guards check the result even when the failure call is skipped", () => {
  const checks = {
    Compare: 'if got != want { t.Errorf("got %v", got) }',
    Error: 'if err := run(); err != nil {\n    t.Fatalf("run: %v", err)\n  }',
    Predicate: 'if !bytes.Equal(a, b) {\n    t.Fatal("mismatch")\n  }',
    Bounds: "if len(out) < 2 {\n    t.FailNow()\n  }",
    Nested: 'if enabled {\n    if got != want { t.Error("bad") }\n  }',
    Optional: "if enabled {\n    require.Equal(t, want, got)\n  }",
    Constant: "if false { t.Fail() }",
    InlineNested: 'if false { if got != want { t.Error("bad") } }',
    Never: "if false && got != want { t.Fatal(got) }",
    Self: "if got != got { t.Fail() }",
    Static: "if 1 != 2 { t.FailNow() }",
    Negative: "if !true { t.Fail() }",
    InlineReturn: "if skip { return }\n  if got != want { t.Fail() }",
    Composite: "if x != y { t.Error([]int{1, 2}) }",
    String: 'if got == "bad" { t.Fail() }',
    Gated: 'if enabled && got != want { t.Fatal("bad") }',
    Blocked: "if got != want && false { t.Fail() }",
    Callback: "handler := func() {\n    if ready { return }\n  }\n  require.Equal(t, want, got)",
    CallbackReturn: "handler := func() bool {\n    return true\n  }\n  if !handler() { t.Fatal() }",
    AfterCallback: "handler := func() {}\n  if skip { return }\n  if got != want { t.Fail() }",
    Early: "if skip {\n    return\n  }\n  if got != want { t.Fail() }",
    Empty: "_ = got",
  };
  const content = Object.entries(checks)
    .map(([name, body]) => `func Test${name}(t *testing.T) {\n  ${body}\n}`)
    .join("\n");
  const findings = namesAndKinds("guards_test.go", content);
  assert.deepEqual(findings, [
    ["TestNested", "conditional-assertion"],
    ["TestOptional", "conditional-assertion"],
    ["TestConstant", "conditional-assertion"],
    ["TestInlineNested", "conditional-assertion"],
    ["TestNever", "conditional-assertion"],
    ["TestSelf", "conditional-assertion"],
    ["TestStatic", "conditional-assertion"],
    ["TestNegative", "conditional-assertion"],
    ["TestInlineReturn", "conditional-assertion"],
    ["TestGated", "conditional-assertion"],
    ["TestBlocked", "conditional-assertion"],
    ["TestAfterCallback", "conditional-assertion"],
    ["TestEarly", "conditional-assertion"],
    ["TestEmpty", "zero-assertion"],
  ]);
});

test("diff mutation report reports surviving mutants advisory-only without percentage gate", () => {
  const report = evaluateDiffMutationReport({
    changedFiles: ["src/changed.ts"],
    mutationReport: {
      files: [
        {
          path: "src/changed.ts",
          killed: 0,
          survived: 2,
          survivingMutants: [
            { mutator: "ConditionalExpression", line: 12 },
            { mutator: "ArithmeticOperator", line: 15 },
          ],
        },
        { path: "src/untouched.ts", killed: 0, survived: 10 },
      ],
    },
  });
  assert.equal(report.status, "reported");
  assert.equal(report.survived, 2);
  assert.equal(report.findings.length, 2);

  const policy = evaluatePolicyRatchets({
    files: [{ path: "src/changed.ts", content: "export const ok = 1;\n" }],
    changedFiles: ["src/changed.ts"],
    mutationReport: { files: [{ path: "src/changed.ts", killed: 0, survived: 3 }] },
    mode: "enforcing",
  });
  assert.equal(policy.ok, true);
  assert.equal(policy.blockingFindings.length, 0);
  assert.equal(policy.advisoryFindings.length, 1);
});

test("monotonic ratchets block regressions against base while allowing existing baseline", () => {
  const baseFiles = [
    { path: ".github/workflows/release.yml", content: "      - uses: a/build@v1\n" },
    {
      path: ".github/workflows/ci.yml",
      content: "steps:\n  - run: |\n      echo 1\n      echo 2\n",
    },
  ];
  const headFiles = [
    {
      path: ".github/workflows/release.yml",
      content: "      - uses: a/build@v1\n      - uses: b/publish@v1\n",
    },
    {
      path: ".github/workflows/ci.yml",
      content: "steps:\n  - run: |\n      echo 1\n      echo 2\n",
    },
    {
      path: "packages/automation-core/src/capabilities/repository-checks/README.md",
      content: "x".repeat(6000),
    },
  ];
  const result = evaluatePolicyRatchets({ files: headFiles, baseFiles, mode: "auto" });
  assert.equal(result.ok, false);
  assert.ok(result.blockingFindings.some((f) => f.rule === "require-sha-pins"));
  assert.ok(result.advisoryFindings.some((f) => f.rule === "context-budget"));
  assert.equal(evaluateContextBudgets(headFiles).length, 1);
  assert.equal(evaluateInlineRunLines(baseFiles, 1).length, 1);
  assert.equal(
    evaluateInlineScriptLines(
      [
        {
          path: ".github/workflows/ci.yml",
          content:
            "steps:\n  - uses: actions/github-script@v7\n    with:\n      script: |\n        const a = 1;\n        const b = 2;\n",
        },
      ],
      1,
    ).length,
    1,
  );
  const deepTraversal = ["..", "..", "..", "..", "lib", "media-render"].join("/");
  assert.equal(
    evaluateDeepParentTraversals([
      {
        path: "packages/a/b/c/d/package-lock.json",
        content: JSON.stringify({ packages: { [deepTraversal]: {} } }),
      },
      {
        path: "npm-shrinkwrap.json",
        content: JSON.stringify({ packages: { [deepTraversal]: {} } }),
      },
      {
        path: "sub/pnpm-lock.yaml",
        content: `importers:\n  ${deepTraversal}:\n    dependencies: {}\n`,
      },
      {
        path: "src/packages.lock.json",
        content: JSON.stringify({ dependencies: { path: deepTraversal } }),
      },
    ]).length,
    0,
  );
  assert.equal(
    evaluateDeepParentTraversals([
      {
        path: "plugins/example/package.json",
        content: JSON.stringify({ dependencies: { local: `file:${deepTraversal}` } }),
      },
    ]).length,
    1,
  );
});

test("resolvePolicyRatchetSettings defaults banIfFormatPacking to error and respects explicit off override", () => {
  assert.equal(DEFAULT_RATCHETS.banIfFormatPacking, "error");
  assert.equal(resolvePolicyRatchetSettings(undefined).banIfFormatPacking, "error");
  assert.equal(
    resolvePolicyRatchetSettings({ banIfFormatPacking: "off" }).banIfFormatPacking,
    "off",
  );
});

const MORE_THAN_THE_STACK_HOLDS = 200_000;
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);

for (const [name, evaluate, file] of [
  [
    "bidi, text",
    evaluateBidiUnicode,
    { path: "notes.md", content: ZERO_WIDTH_SPACE.repeat(MORE_THAN_THE_STACK_HOLDS) },
  ],
  [
    "bidi, bytes",
    evaluateBidiUnicode,
    {
      path: "data.npz",
      bytes: Buffer.from(ZERO_WIDTH_SPACE.repeat(MORE_THAN_THE_STACK_HOLDS)),
    },
  ],
  [
    "cant-fail",
    evaluateCantFailTests,
    { path: "a.test.js", content: "it.only();\n".repeat(MORE_THAN_THE_STACK_HOLDS) },
  ],
  [
    "cant-fail, one test",
    evaluateCantFailTests,
    {
      path: "test_a.py",
      content: `def test_a():\n${" assert 1\n".repeat(MORE_THAN_THE_STACK_HOLDS)}`,
    },
  ],
]) {
  test(`a large file reports each of its findings (${name})`, () => {
    const { length } = evaluate([file]);
    assert.equal(length, MORE_THAN_THE_STACK_HOLDS);
  });
}

test("a file that is not text gets one finding, and the same file as UTF-8 gets one per character", () => {
  const categoriesOf = (bytes) =>
    evaluateBidiUnicode([{ path: "model.glb", bytes }]).map(({ category }) => category);
  const hidden = Buffer.from(ZERO_WIDTH_SPACE.repeat(2));
  assert.deepEqual(categoriesOf(Buffer.concat([hidden, Buffer.from([0xff])])), [
    "unclassified-non-utf8",
  ]);
  assert.deepEqual(categoriesOf(hidden), ["zero-width-mark", "zero-width-mark"]);
  assert.deepEqual(categoriesOf(Buffer.from("plain text")), []);
});

test("a Pester test after a line with very many comments is scanned", () => {
  const comments = "<#a#>".repeat(MORE_THAN_THE_STACK_HOLDS);
  const content = `It "a" {\n $a | ${comments}\n Should -Be 1\n}\nIt "b" {\n $a = 1\n}\n`;
  const findings = evaluateCantFailTests([{ path: "Sample.Tests.ps1", content }]);
  assert.deepEqual(
    findings.map(({ line }) => line),
    [5],
  );
});

const GLTF_HEADER = Buffer.from("glTF\x02\0\0\0\x64\0\0\0");

for (const [name, path, bytes, place] of [
  ["zero bytes", "data.npz", Buffer.alloc(100), [1, 1]],
  ["a glTF header", "model.glb", GLTF_HEADER, [1, 6]],
  ["text and then zero bytes", "data.npz", Buffer.from(`${"a\n".repeat(9000)}b\0\0`), [9001, 2]],
  ["a text file with zero bytes", "notes.md", Buffer.from(`a\n${ZERO_WIDTH_SPACE}é\0\0`), [2, 3]],
  ["UTF-16", "notes.md", Buffer.from("\u{feff}hi", "utf16le"), [1, 2]],
]) {
  test(`a file with NUL bytes gets one finding: ${name}`, () => {
    const findings = evaluateBidiUnicode([{ path, bytes }]);
    assert.deepEqual(
      findings.map(({ category, line, column }) => [category, line, column]),
      [["nul-byte", ...place]],
    );
  });
}

test("the NUL message names the line, and .gitattributes only where it has an effect", () => {
  const messageFor = (path) =>
    evaluateBidiUnicode([{ path, bytes: Buffer.from("a\nb\0") }])[0].message;
  for (const path of ["notes.md", "model.glb"]) {
    assert.match(messageFor(path), /NUL bytes, the first at line 2\. Fix: delete them/u);
  }
  assert.match(messageFor("model.glb"), /mark it binary in \.gitattributes/u);
  assert.doesNotMatch(messageFor("notes.md"), /gitattributes/u);
});

test("a file with NUL bytes that is marked binary gets no finding", () => {
  const files = [{ path: "model.glb", bytes: GLTF_HEADER }];
  assert.deepEqual(evaluateBidiUnicode(files, "error", new Set(["model.glb"])), []);
});

test("text with other control characters keeps a finding for each blocked one", () => {
  const bytes = Buffer.from(`a\x01\x1b${String.fromCodePoint(0x202e)}\n${ZERO_WIDTH_SPACE}`);
  assert.deepEqual(
    evaluateBidiUnicode([{ path: "data.npz", bytes }]).map(({ category, line }) => [
      category,
      line,
    ]),
    [
      ["bidi-override", 1],
      ["zero-width-mark", 2],
    ],
  );
});

test("ban-gdtoolkit-config blocks root and nested gdlintrc/gdformatrc files even when empty", () => {
  const banned = [
    ".gdlintrc",
    "gdlintrc",
    ".gdformatrc",
    "gdformatrc",
    "addons/demo/.gdlintrc",
    "sub/gdformatrc",
  ];
  const allowed = ["scripts/player.gd", "docs/gdlintrc.md", "tools/my-gdlintrc.yaml"];
  const findings = evaluateBannedGdtoolkitConfigs(
    [...banned, ...allowed].map((path) => ({ path, content: "" })),
  );
  assert.deepEqual(
    findings.map(({ rule, file, line }) => [rule, file, line]),
    banned.map((file) => ["ban-gdtoolkit-config", file, 1]),
  );
});

test("ban-gdtoolkit-config catches symlinked and fixture gdlintrc/gdformatrc paths end-to-end", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, {
    "automation.json": JSON.stringify({ checks: { ratchets: { mode: "enforcing" } } }),
    "target.txt": "max-line-length: 120\n",
  });
  writeFiles(rootDir, { "fixtures/.gdformatrc": "line-length: 100\n" });
  mkdirSync(path.join(rootDir, "addons/demo"), { recursive: true });
  symlinkSync("../../target.txt", path.join(rootDir, "addons/demo/.gdlintrc"));
  git(rootDir, "add", "addons/demo/.gdlintrc", "fixtures/.gdformatrc");

  const staged = runPolicyRatchets({ rootDir, staged: true });
  assert.equal(staged.ok, false);
  assert.deepEqual(
    staged.blockingFindings
      .filter(({ rule }) => rule === "ban-gdtoolkit-config")
      .map(({ file }) => file)
      .sort(),
    ["addons/demo/.gdlintrc", "fixtures/.gdformatrc"],
  );

  git(rootDir, "commit", "-q", "-m", "add banned configs");
  const tracked = runPolicyRatchets({ rootDir });
  assert.equal(tracked.ok, false);
  assert.deepEqual(
    tracked.blockingFindings
      .filter(({ rule }) => rule === "ban-gdtoolkit-config")
      .map(({ file }) => file)
      .sort(),
    ["addons/demo/.gdlintrc", "fixtures/.gdformatrc"],
  );

  git(rootDir, "rm", "-q", "addons/demo/.gdlintrc", "fixtures/.gdformatrc");
  const stagedRemoval = runPolicyRatchets({ rootDir, staged: true });
  assert.equal(
    stagedRemoval.blockingFindings.filter(({ rule }) => rule === "ban-gdtoolkit-config").length,
    0,
  );
  const changedRemoval = runPolicyRatchets({ rootDir, changedOnly: true });
  assert.equal(
    changedRemoval.blockingFindings.filter(({ rule }) => rule === "ban-gdtoolkit-config").length,
    0,
  );
  const fullAfterRemoval = runPolicyRatchets({ rootDir });
  assert.equal(
    fullAfterRemoval.blockingFindings.filter(({ rule }) => rule === "ban-gdtoolkit-config").length,
    0,
  );

  git(rootDir, "checkout", "HEAD", "--", "fixtures/.gdformatrc");
  rmSync(path.join(rootDir, "fixtures/.gdformatrc"));
  const unstagedRemoval = runPolicyRatchets({ rootDir });
  assert.equal(
    unstagedRemoval.blockingFindings.filter(({ rule }) => rule === "ban-gdtoolkit-config").length,
    0,
  );

  git(rootDir, "checkout", "HEAD", "--", "addons/demo/.gdlintrc");
  rmSync(path.join(rootDir, "addons"), { recursive: true, force: true });
  writeFiles(rootDir, { addons: "replaced directory with regular file\n" });
  for (const options of [{ rootDir }, { rootDir, changedOnly: true }]) {
    const replacedDir = runPolicyRatchets(options);
    assert.equal(
      replacedDir.blockingFindings.filter(({ rule }) => rule === "ban-gdtoolkit-config").length,
      0,
    );
  }
});
