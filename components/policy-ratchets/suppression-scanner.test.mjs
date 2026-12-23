import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { scanConfigSuppressions } from "./lib/suppression-configs.mjs";
import { SUPPRESSION_CATEGORIES, scanInlineSuppressions } from "./lib/suppression-scanner.mjs";

const summarize = ({ line, tool, rule, isExplained }) =>
  `${String(line)} ${tool} ${rule || "-"}${isExplained ? " explained" : ""}`;
const inline = (file, ...lines) =>
  scanInlineSuppressions(file, `${lines.join("\n")}\n`).map(summarize);
const config = (file, ...lines) =>
  scanConfigSuppressions(file, `${lines.join("\n")}\n`).map(summarize);

const DIRECTIVES = [
  ["a.js", "x(); // eslint-disable-line no-console, no-eval -- reason", "eslint no-console"],
  ["a.js", "/* eslint-disable */", "eslint -"],
  ["a.ts", "// @ts-expect-error a string on purpose", "typescript -"],
  ["a.ts", "// biome-ignore lint/suspicious/noConsole: output", "biome lint/suspicious/noConsole"],
  ["a.css", "/* biome-ignore lint/style/noX: y */", "biome lint/style/noX"],
  ["a.js", "/* istanbul ignore next */", "istanbul -"],
  ["a.js", "/* c8 ignore next */", "c8 -"],
  ["a.js", "// Stryker disable next-line BooleanLiteral", "stryker BooleanLiteral"],
  ["a.py", "x = 1  # noqa: E501 S603", "noqa E501"],
  ["a.py", "# ruff: noqa: F401", "ruff file F401"],
  ["a.py", "import x  # type: ignore[import-untyped]", "type: ignore import-untyped"],
  ["a.py", "x = y  # ty: ignore[unresolved-reference]", "ty unresolved-reference"],
  ["a.py", "x = y  # pyright: ignore", "pyright -"],
  ["a.py", "def f():  # pylint: disable=too-many-lines", "pylint too-many-lines"],
  ["a.py", "if x:  # pragma: no cover", "coverage.py -"],
  ["a.py", "run(x)  # nosec B602", "bandit B602"],
  ["a.sh", "# shellcheck disable=SC2086 # reason", "shellcheck SC2086"],
  ["a.go", "f() //nolint:errcheck // reason", "golangci-lint errcheck"],
  ["a.go", "f() // #nosec G204", "gosec G204"],
  ["a.cs", "#pragma warning disable CA1822 // reason", "#pragma warning CA1822"],
  ["a.cs", '[SuppressMessage("Design", "CA1031:Name")]', "SuppressMessage CA1031"],
  ["a.ps1", "[SuppressMessageAttribute('PSAvoidX', '')]", "PSScriptAnalyzer PSAvoidX"],
  ["A.java", '@SuppressWarnings("unchecked")', "SuppressWarnings unchecked"],
  ["a.rb", "x # rubocop:disable Metrics/MethodLength", "rubocop Metrics/MethodLength"],
  ["a.lua", "-- selene: allow(unused_variable)", "selene unused_variable"],
  ["a.md", "<!-- markdownlint-disable-next-line MD013 -->", "markdownlint MD013"],
  ["a.yml", "a: b # yamllint disable-line rule:line-length", "yamllint line-length"],
  ["a.yml", "uses: x # zizmor: ignore[unpinned-uses]", "zizmor unpinned-uses"],
  ["a.tf", "# checkov:skip=CKV_AWS_1: reason", "checkov CKV_AWS_1"],
  ["a.tf", "# trivy:ignore:AVD-1", "trivy AVD-1"],
  ["a.tf", "# tfsec:ignore:aws-1", "tfsec aws-1"],
  ["Dockerfile", "# hadolint ignore=DL3008", "hadolint DL3008"],
  ["a.py", "eval(x)  # nosemgrep: rules.eval", "semgrep rules.eval"],
  ["a.ts", "// ast-grep-ignore: no-x", "ast-grep no-x"],
  ["a.toml", 'key = "x" # gitleaks:allow', "gitleaks -"],
  ["a.sh", "x # spellchecker:disable-line", "typos -"],
  ["a.sh", "x # editorconfig-checker-disable-line", "editorconfig-checker -"],
];

for (const [file, line, expected] of DIRECTIVES) {
  test(`${file} reads ${line}`, () => {
    const [first] = inline(file, line);
    assert.equal(first, `1 ${expected}`);
  });
}

test("each rule that one directive names is one suppression", () => {
  assert.deepEqual(inline("a.sh", "# shellcheck disable=SC2034,SC2154"), [
    "1 shellcheck SC2034",
    "1 shellcheck SC2154",
  ]);
  assert.deepEqual(inline("a.py", "x = y  # type: ignore[arg-type]  # noqa: S603"), [
    "1 type: ignore arg-type",
    "1 noqa S603",
  ]);
});

test("a script without an extension is read by its first line", () => {
  assert.deepEqual(inline("bin/tool", "#!/usr/bin/env bash", "# shellcheck disable=SC2086"), [
    "2 shellcheck SC2086",
  ]);
  assert.deepEqual(inline("bin/tool", "# shellcheck disable=SC2086"), []);
});

const NOT_A_DIRECTIVE = {
  "a JavaScript string": ["a.js", 'const s = "// eslint-disable-line no-console";'],
  "a template over two lines": ["a.js", "const s = `", "// @ts-ignore", "`;"],
  "a Python docstring": ["a.py", '"""', "# noqa: E501", '"""'],
  "a shell heredoc": ["a.sh", "cat <<'EOF'", "# shellcheck disable=SC2086", "EOF"],
  "an indented shell heredoc": ["a.sh", "cat <<-EOF", "\t# shellcheck disable=SC2086", "\tEOF"],
  "a PowerShell here-string": ["a.ps1", '$s = @"', "# gitleaks:allow", '"@'],
  "a PowerShell string": ["a.ps1", "Write-Output \"SuppressMessageAttribute('PSAvoidX', '')\""],
  "a Markdown code span": ["a.md", "Use `<!-- markdownlint-disable MD013 -->`."],
  "a Markdown fence": ["a.md", "```html", "<!-- markdownlint-disable MD013 -->", "```"],
  "prose about a directive": ["a.sh", "# a shellcheck disable=SC2086 would hide this"],
  "a spaced nolint, which golangci-lint ignores": ["a.go", "f() // nolint:errcheck"],
};
for (const [name, lines] of Object.entries(NOT_A_DIRECTIVE)) {
  test(`${name} holds no suppression`, () => {
    assert.deepEqual(inline(...lines), []);
  });
}

const AFTER_TRICKY_CODE = {
  "a regular expression with a backtick": ["a.js", "const r = /`/u;", "// @ts-ignore"],
  "a PowerShell path that ends in a backslash": ["a.ps1", "$p = 'C:\\'", "# gitleaks:allow"],
  "a shift that looks like a heredoc": [
    "a.sh",
    "(( x = 1 << bits ))",
    "# shellcheck disable=SC2086",
  ],
  "a closed heredoc": ["a.sh", "cat <<EOF", "EOF", "# shellcheck disable=SC2086"],
};
for (const [name, [file, ...lines]] of Object.entries(AFTER_TRICKY_CODE)) {
  test(`${name} does not hide the suppression below it`, () => {
    assert.equal(inline(file, ...lines).length, 1);
  });
}

const EXPLAINED = [
  ["a.sh", "# shellcheck disable=SC2086 # false-positive: the words are split on purpose"],
  ["a.sh", "# false-positive: the words are split", "# shellcheck disable=SC2086"],
  ["a.sh", "# false-positive: the words", "# are split", "# shellcheck disable=SC2086"],
  ["a.js", "// eslint-disable-next-line no-eval -- outside-limit: the vendor API takes code"],
  ["a.ts", "// @ts-expect-error false-positive: the fixture passes a string"],
  ["a.ts", "// biome-ignore lint/style/noX: owner-keep: https://example.com/issues/1"],
  ["a.py", "x = 1  # noqa: E501  # false-positive: a URL cannot wrap"],
  ["a.go", "f() //nolint:errcheck // false-positive: nothing to flush"],
  ["a.cs", "#pragma warning disable CA1822 // outside-limit: the framework calls it"],
  ["a.cs", "[SuppressMessage(", '"Style", "IDE0060",', 'Justification = "outside-limit: host")]'],
  ["a.ps1", "[SuppressMessage('PSAvoidX', '', Justification = 'false-positive: a stub')]"],
  ["a.md", "<!-- markdownlint-disable-next-line MD034 -- false-positive: an example -->"],
  ["a.md", "<!-- markdownlint-disable-next-line MD034 false-positive: an example -->"],
  ["a.yml", "uses: x # zizmor: ignore[unpinned-uses] outside-limit: the host sets it"],
  ["a.py", 'key = "x"  # gitleaks:allow false-positive: a made-up key'],
];
for (const [file, ...lines] of EXPLAINED) {
  test(`${file} accepts the category and reason in ${lines.join(" | ")}`, () => {
    const found = inline(file, ...lines);
    assert.equal(found.length, 1);
    assert.match(found[0], / explained$/u);
  });
}

const UNEXPLAINED = {
  "a reason without a category": ["a.sh", "# shellcheck disable=SC2086 # split on purpose"],
  "a category without a reason": ["a.sh", "# shellcheck disable=SC2086 # false-positive:"],
  "an unknown category": ["a.sh", "# shellcheck disable=SC2086 # because: it is fine"],
  "a suppression of every rule": ["a.py", "x = 1  # noqa  # false-positive: a long URL"],
  "a category before the directive with no reason": [
    "a.py",
    "x = 1  # false-positive: # noqa: E501",
  ],
  "a comment above a blank line": [
    "a.sh",
    "# false-positive: the words are split",
    "",
    "# shellcheck disable=SC2086",
  ],
};
for (const [name, lines] of Object.entries(UNEXPLAINED)) {
  test(`${name} does not explain a suppression`, () => {
    const found = inline(...lines);
    assert.equal(found.length, 1);
    assert.doesNotMatch(found[0], / explained$/u);
  });
}

test("a comment above one directive does not explain the next", () => {
  assert.deepEqual(
    inline(
      "a.sh",
      "# false-positive: the words are split",
      "# shellcheck disable=SC2086",
      "# shellcheck disable=SC2034",
    ),
    ["2 shellcheck SC2086 explained", "3 shellcheck SC2034"],
  );
});

test("the review rules name every category that explains a suppression", () => {
  const reviewRules = readFileSync(
    path.resolve(import.meta.dirname, "../../standards/review/code-quality.md"),
    "utf8",
  );
  const exclusionRule = reviewRules.slice(
    reviewRules.indexOf("- **Lint exclusions instead of fixes**"),
    reviewRules.indexOf("- **Comment lint entries without a category**"),
  );
  for (const category of Object.keys(SUPPRESSION_CATEGORIES)) {
    assert.ok(exclusionRule.includes(`\`${category}\``), category);
  }
});

test("zizmor.yaml counts each ignored place and each disabled audit", () => {
  assert.deepEqual(
    config(
      ".github/zizmor.yaml",
      "rules:",
      "  dangerous-triggers:",
      "    ignore:",
      "      # false-positive: the job reads no head code",
      "      - on-a.yml:4",
      "      - on-b.yml",
      "  github-app:",
      "    ignore: [c.yml, d.yml:50] # outside-limit: the host mints it",
      "  unpinned-uses:",
      "    config:",
      "      policies:",
      '        "*": hash-pin',
      "  undocumented-permissions:",
      "    disable: true",
      "  excessive-permissions:",
      "    disable: false",
    ),
    [
      "5 zizmor config dangerous-triggers explained",
      "6 zizmor config dangerous-triggers explained",
      "8 zizmor config github-app explained",
      "8 zizmor config github-app explained",
      "14 zizmor config undocumented-permissions",
    ],
  );
  assert.deepEqual(config("zizmor.yml", "rules: {template-injection: {disable: true}}"), [
    "1 zizmor config template-injection",
  ]);
  assert.deepEqual(config("zizmor.yml", "rules:", "  x:", "    ignore:", "    - a.yml"), [
    "4 zizmor config x",
  ]);
});

test(".gitleaksignore counts each fingerprint under its rule", () => {
  assert.deepEqual(
    config(
      ".gitleaksignore",
      "# false-positive: role identifiers",
      "36bf9d89:a/b.cs:generic-api-key:24",
      "36bf9d89:a/b.cs:generic-api-key:25",
      "a/c.json:jwt:3",
      "",
    ),
    [
      "2 gitleaks generic-api-key explained",
      "3 gitleaks generic-api-key explained",
      "4 gitleaks jwt",
    ],
  );
});

test("Ruff config counts per-file, whole-config and path entries", () => {
  assert.deepEqual(
    config(
      "ruff.toml",
      'extend-exclude = ["gen.py"]',
      "[lint]",
      'select = ["E", "S"]',
      "ignore = [",
      "  # outside-limit: the formatter may exceed the length",
      '  "E501",',
      "]",
      "[lint.per-file-ignores]",
      '"tests/**" = ["S101", "S603"] # false-positive: tests assert',
      '"a.py" = ["S101"]',
      "[lint.mccabe]",
      "max-complexity = 12",
    ),
    [
      "1 ruff excluded paths",
      "6 ruff ignore E501 explained",
      "9 ruff per-file-ignores S101 explained",
      "9 ruff per-file-ignores S603 explained",
      "10 ruff per-file-ignores S101",
    ],
  );
  assert.deepEqual(
    config(
      "pyproject.toml",
      "[tool.other]",
      'ignore = ["X"]',
      "[tool.ruff.lint]",
      'per-file-ignores = { "a.py" = ["S101"], "b.py" = ["S102"] }',
    ),
    ["4 ruff per-file-ignores S101", "4 ruff per-file-ignores S102"],
  );
});

test("Biome config counts rules that are off and paths that are left out", () => {
  assert.deepEqual(
    config(
      "biome.jsonc",
      "{",
      '  "files": { "includes": ["**", "!dist"] },',
      '  "linter": { "rules": { "style": {',
      '    "useConst": "off", // outside-limit: the host rewrites it',
      '    "noX": { "level": "off", "options": { "mode": "off" } },',
      '    "noY": "error" } } },',
      '  "yaml": { "linter": { "enabled": false } },',
      '  "overrides": [',
      '    { "includes": ["a.js", "!b.js"], "linter": { "rules": { "style": { "noY": "off" } } } },',
      '    { "includes": ["c.js"], "linter": { "enabled": false } }',
      "  ]",
      "}",
    ),
    [
      "2 biome excluded paths",
      "4 biome config style/useConst explained",
      "5 biome config style/noX",
      "9 biome override style/noY",
      "10 biome override linter",
    ],
  );
});

test("markdownlint config counts rules that are off and paths that are left out", () => {
  const expected = ["2 markdownlint config MD013", "3 markdownlint excluded paths"];
  assert.deepEqual(
    config(
      ".markdownlint-cli2.jsonc",
      "{",
      '  "config": { "MD013": false, "MD033": true },',
      '  "ignores": ["vendor/**"]',
      "}",
    ),
    expected,
  );
  assert.deepEqual(
    config(".markdownlint-cli2.yaml", "config:", "  MD013: false", "ignores: [vendor/**]"),
    expected,
  );
  assert.deepEqual(config(".markdownlint.json", '{ "MD013": false }'), [
    "1 markdownlint config MD013",
  ]);
});

test("a config file that is not valid does not stop the check", () => {
  assert.deepEqual(config("biome.jsonc", '{ "linter": { "rules": ['), []);
  assert.deepEqual(config("ruff.toml", "[lint", "ignore ="), []);
  assert.deepEqual(config("zizmor.yaml", "rules:", "  x:", "    ignore: ["), []);
});

const LONG_LINES = {
  "spaces in a comment": ["a.js", `// ${" ".repeat(100_000)}eslint-disable-x`],
  "slashes in minified code": ["a.js", `${"a/b;".repeat(50_000)} // eslint-disable-x`],
  "hash marks": ["a.sh", `${"a#".repeat(50_000)} # shellcheck disable-x`],
  "quotes in YAML": ["a.yml", `${"a' ".repeat(50_000)} # zizmor: ignored`],
};
for (const [name, [file, line]] of Object.entries(LONG_LINES)) {
  test(`a long line of ${name} is read in linear time`, () => {
    const started = performance.now();
    assert.deepEqual(inline(file, line), []);
    assert.ok(performance.now() - started < 3000);
  });
}
