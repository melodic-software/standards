import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { SUPPRESSION_CATEGORIES } from "../literal-ban-policy/lib/exceptions.mjs";
import { scanInlineSuppressions } from "./lib/suppression-scanner.mjs";
import { assertLinearGrowth } from "./linear-growth.mjs";
import { CONFIG_REASON, summarizeInline as inline, LINK } from "./suppression-summaries.mjs";

const ALLOW = ["gitleaks", "allow"].join(":");
const EXEMPT = ["cant-fail-ok", ""].join(":");
const ALLOW_MODEL = ["literal-ban", " allow model-version"].join(":");

const DIRECTIVES = [
  ["a.js", "x(); // eslint-disable-line no-console, no-eval -- reason", "eslint no-console"],
  ["a.js", "/* eslint-disable */", "eslint - in the whole file"],
  ["a.ts", "// @ts-expect-error a string on purpose", "typescript -"],
  ["a.ts", "/// @ts-ignore", "typescript -"],
  ["a.ts", "// @ts-nocheck", "typescript - in the whole file"],
  ["a.ts", "// biome-ignore-all lint/style/noX: y", "biome lint/style/noX in the whole file"],
  ["a.ts", "// biome-ignore lint/suspicious/noConsole: output", "biome lint/suspicious/noConsole"],
  ["a.css", "/* biome-ignore lint/style/noX: y */", "biome lint/style/noX"],
  ["a.js", "/* istanbul ignore next */", "istanbul -"],
  ["a.js", "/* c8 ignore next */", "c8 -"],
  ["a.js", "// Stryker disable next-line BooleanLiteral", "stryker BooleanLiteral"],
  ["a.py", "x = 1  # noqa: E501 S603", "noqa E501"],
  ["a.py", "import os  # NOQA: F401", "noqa F401"],
  ["a.py", "# ruff: noqa: F401", "noqa F401 in the whole file"],
  ["a.py", "# flake8: noqa", "noqa - in the whole file"],
  ["a.py", "# flake8: noqa: F401", "noqa F401 in the whole file"],
  ["a.py", "# ruff: file-ignore[F401]", "noqa F401 in the whole file"],
  ["a.py", "# ruff: disable[F401]", "noqa F401 in the whole file"],
  ["a.py", "import os  # ruff: ignore[F401]", "noqa F401"],
  ["a.py", "def f():  # complexipy: ignore", "complexipy -"],
  ["a.py", "# COMPLEXIPY:IGNORE", "complexipy -"],
  ["a.py", "def f():  # noqa: complexipy", "noqa -"],
  ["a.py", "# mypy: ignore-errors", "mypy - in the whole file"],
  ["a.py", '# mypy: disable-error-code="misc"', "mypy misc in the whole file"],
  ["a.py", "import x  # type: ignore[import-untyped]", "type: ignore import-untyped"],
  ["a.py", "x = y  # ty: ignore[unresolved-reference]", "ty unresolved-reference"],
  ["a.py", "x = y  # pyright: ignore", "pyright -"],
  ["a.py", "# pyright: basic", "pyright basic in the whole file"],
  ["a.py", "#pyright:standard", "pyright standard in the whole file"],
  ["a.py", "# pyright: strict, reportX = none", "pyright reportX in the whole file"],
  ["a.py", "def f():  # pylint: disable=too-many-lines", "pylint too-many-lines"],
  ["a.py", "if x:  # pragma: no cover", "coverage.py -"],
  ["a.py", "run(x)  # nosec B602", "bandit B602"],
  ["a.sh", "# shellcheck disable=SC2086 # reason", "shellcheck SC2086 in the whole file"],
  ["a.go", "f() //nolint:errcheck // reason", "golangci-lint errcheck"],
  ["a.go", "f() // #nosec G204", "gosec G204"],
  ["a.go", "//gocognit:ignore", "gocognit -"],
  ["a.cs", "#pragma warning disable CA1822 // reason", "#pragma warning CA1822 in the whole file"],
  ["a.cs", '[SuppressMessage("Design", "CA1031:Name")]', "SuppressMessage CA1031"],
  [
    "a.cs",
    '[assembly: SuppressMessage("Design", "CA1031:Name")]',
    "SuppressMessage CA1031 in the whole assembly",
  ],
  ["a.ps1", "[SuppressMessageAttribute('PSAvoidX', '')]", "PSScriptAnalyzer PSAvoidX"],
  ["A.java", '@SuppressWarnings("unchecked")', "SuppressWarnings unchecked"],
  ["a.rb", "x # rubocop:disable Metrics/MethodLength", "rubocop Metrics/MethodLength"],
  ["a.lua", "-- selene: allow(unused_variable)", "selene unused_variable"],
  ["a.lua", "--# selene: allow(unused_variable)", "selene unused_variable in the whole file"],
  ["a.lua", "-- stylua: ignore", "stylua -"],
  ["a.lua", "--[[ stylua: ignore ]]", "stylua -"],
  ["a.lua", "-- stylua: ignore start", "stylua - in the whole file"],
  ["a.lua", "--[=[ stylua: ignore ]=]", "stylua -"],
  ["a.lua", "--[==[ stylua: ignore start ]==]", "stylua - in the whole file"],
  ["a.lua", "--[=[ selene: allow(unused_variable) ]=]", "selene unused_variable"],
  ["a.gd", "# gdlint: ignore=max-line-length", "gdlint max-line-length"],
  ["a.gd", "# gdlint: disable=unused-argument", "gdlint unused-argument in the whole file"],
  ["a.gd", "# gdlint-ignore: function-name", "gdlint function-name"],
  ["a.gd", "# gdformat: off", "gdformat - in the whole file"],
  ["a.gd", "# fmt: off", "gdformat - in the whole file"],
  ["a.gd", '@warning_ignore("unused_variable")', "gdscript unused_variable"],
  [
    "a.gd",
    '@warning_ignore_start("shadowed_variable")',
    "gdscript shadowed_variable in the whole file",
  ],
  ["a.sql", "SELECT 1 -- noqa: CP01", "sqruff CP01"],
  ["a.sql", "SELECT 1 /* noqa: LT01 */", "sqruff LT01"],
  ["a.sql", "-- noqa: disable=CP01", "sqruff CP01 in the whole file"],
  ["a.sql", "-- noqa", "sqruff -"],
  [
    "a.wgsl",
    "diagnostic(off, derivative_uniformity);",
    "wgsl derivative_uniformity in the whole file",
  ],
  ["a.wgsl", "@diagnostic(off, derivative_uniformity) fn main() {}", "wgsl derivative_uniformity"],
  ["a.md", "<!-- markdownlint-disable-next-line MD013 -->", "markdownlint MD013"],
  ["a.md", "<!-- MARKDOWNLINT-DISABLE MD034 -->", "markdownlint MD034 in the whole file"],
  ["a.yml", "a: b # yamllint disable-line rule:line-length", "yamllint line-length"],
  ["a.yml", "# yamllint disable rule:line-length", "yamllint line-length in the whole file"],
  ["a.yml", "uses: x # zizmor: ignore[unpinned-uses]", "zizmor unpinned-uses"],
  ["a.tf", "# checkov:skip=CKV_AWS_1: reason", "checkov CKV_AWS_1"],
  ["a.tf", "# trivy:ignore:AVD-1", "trivy AVD-1"],
  ["a.tf", "# tfsec:ignore:aws-1", "tfsec aws-1"],
  ["Dockerfile", "# hadolint ignore=DL3008", "hadolint DL3008"],
  ["Dockerfile", "# hadolint global ignore=DL3008", "hadolint DL3008 in the whole file"],
  ["a.py", "eval(x)  # nosemgrep: rules.eval", "semgrep rules.eval"],
  ["a.ts", "// ast-grep-ignore: no-x", "ast-grep no-x"],
  ["a.toml", `key = "x" # ${ALLOW}`, "gitleaks -"],
  ["a.sh", `# ${ALLOW_MODEL} x`, "literal-ban model-version"],
  ["a.txt", `named ${ALLOW_MODEL.toUpperCase()} x`, "literal-ban model-version"],
  [
    "a.md",
    `<!-- ${ALLOW_MODEL} false-positive: a sample -->`,
    "literal-ban model-version explained",
  ],
  ["a.sh", "x # spellchecker:disable-line", "typos -"],
  ["a.sh", "x # editorconfig-checker-disable-line", "editorconfig-checker -"],
  ["a.test.ts", `// ${EXEMPT} smoke run`, "cant-fail-ok -"],
  ["a.test.ts", `test("${EXEMPT} runs", () => {`, "cant-fail-ok -"],
  ["test_a.py", `    """${EXEMPT} smoke run."""`, "cant-fail-ok -"],
  ["a_test.go", `f() // ${["audit-ignore", ""].join(":")} smoke run`, "cant-fail-ok -"],
  ["pyproject.toml", `a = 1 # ${EXEMPT}smoke run`, "cant-fail-ok -"],
  ["pytest.ini", `addopts = --reruns 2 # ${EXEMPT} smoke run`, "cant-fail-ok -"],
];

for (const [file, line, expected] of DIRECTIVES) {
  test(`${file} reads ${line}`, () => {
    const [first] = inline(file, line);
    assert.equal(first, `1 ${expected}`);
  });
}

test("a literal-ban marker that the literal-ban check does not read is no suppression", () => {
  assert.deepEqual(inline("a.sh", `# ${ALLOW_MODEL}`), []);
  assert.deepEqual(inline(".github/workflows/a.yml", `# ${ALLOW_MODEL} x`), []);
});

test("GDScript, SQL, and WGSL ignore suppression text inside strings and ordinary comments", () => {
  assert.deepEqual(inline("a.gd", 'var s = "# gdlint: ignore=max-line-length"'), []);
  assert.deepEqual(inline("a.gd", 'var w = "@warning_ignore(\\"unused_variable\\")"'), []);
  assert.deepEqual(inline("a.gd", "# regular comment about gdlint"), []);
  assert.deepEqual(inline("a.sql", "SELECT '-- noqa: CP01' AS note;"), []);
  assert.deepEqual(inline("a.sql", "-- ordinary SQL comment"), []);
  assert.deepEqual(inline("a.wgsl", "// diagnostic(off, derivative_uniformity)"), []);
  assert.deepEqual(inline("a.wgsl", "diagnostic(warning, derivative_uniformity);"), []);
  assert.deepEqual(inline("a.sql", "-- noqa: disable=all"), ["1 sqruff - in the whole file"]);
  assert.deepEqual(inline("a.wgsl", "diagnostic(", "  off,", "  derivative_uniformity,", ");"), [
    "1 wgsl derivative_uniformity in the whole file",
  ]);
  assert.deepEqual(
    inline("a.wgsl", "@diagnostic(", "  off,", "  derivative_uniformity", ")", "fn main() {}"),
    ["1 wgsl derivative_uniformity"],
  );
});

test("a literal-ban marker counts only when it names a rule of the literal-ban policy", () => {
  const allow = ALLOW_MODEL.replace(/ model-version$/u, "");
  assert.deepEqual(
    inline("a.yaml", `fail_text: "Not a fix: a ${allow} comment without a reason."`),
    [],
  );
  assert.deepEqual(inline("a.sh", `# ${allow} actions-lock-narrow x`), [
    "1 literal-ban actions-lock-narrow",
  ]);
});

test("each rule that one directive names is one suppression", () => {
  assert.deepEqual(inline("a.sh", "true", "# shellcheck disable=SC2034,SC2154"), [
    "2 shellcheck SC2034",
    "2 shellcheck SC2154",
  ]);
  assert.deepEqual(inline("a.py", "x = y  # type: ignore[arg-type]  # noqa: S603"), [
    "1 type: ignore arg-type",
    "1 noqa S603",
  ]);
});

test("a cant-fail marker and a directive in one comment are two suppressions", () => {
  assert.deepEqual(inline("a.test.ts", `// nosemgrep ${EXEMPT} ${CONFIG_REASON}`), [
    "1 semgrep -",
    "1 cant-fail-ok - explained",
  ]);
  const eslint = "eslint-disable-line no-eval -- false-positive: some words,";
  assert.deepEqual(inline("a.test.ts", `f(); // ${eslint} ${EXEMPT} x`), [
    "1 eslint no-eval explained",
    "1 cant-fail-ok -",
  ]);
});

test("a reason in angle brackets is no reason, also with a link", () => {
  const withReason = (reason) =>
    inline("a.py", `run(x)  # noqa: S603  # false-positive: ${reason}`);
  const refused = [
    "<why>",
    "< why >",
    "<link to the evidence>",
    `<why <really>>: ${LINK}`,
    `<1. why>: ${LINK}`,
    `<_why_>: ${LINK}`,
    `<why>: ${LINK}`,
    `<why> (${LINK})`,
    `<why> - ${LINK}`,
    `<why> <${LINK}>`,
  ];
  for (const reason of refused) {
    assert.deepEqual(withReason(reason), ["1 noqa S603"], reason);
  }
  for (const reason of [
    "<br> stays allowed",
    "a List<string> is meant",

    LINK,
    `<${LINK}>`,
  ]) {
    assert.deepEqual(withReason(reason), ["1 noqa S603 explained"], reason);
  }
});

test("each Pyright setting that hides findings is one suppression", () => {
  const settings = "basic, reportA=false, reportB=true, reportC=warning, reportD=none";
  assert.deepEqual(inline("a.py", `# pyright: ${settings}`), [
    "1 pyright basic in the whole file",
    "1 pyright reportA in the whole file",
    "1 pyright reportD in the whole file",
  ]);
  assert.deepEqual(inline("a.py", "# pyright: strict, reportB=true"), []);
});

const COMBINED_SHELLCHECK = [
  "# shellcheck shell=bash disable=SC2086",
  "# shellcheck source=/dev/null disable=SC2086",
  '# shellcheck source="a b.sh" disable="SC2086"',
  "# shellcheck disable=SC2086 shell=bash",
];
for (const line of COMBINED_SHELLCHECK) {
  test(`${line} suppresses SC2086`, () => {
    assert.deepEqual(inline("a.sh", "true", line), ["2 shellcheck SC2086"]);
  });
}

test("every disable list of one ShellCheck directive counts", () => {
  const line = "# shellcheck disable=SC2154 source=/dev/null disable=SC2086,SC2034";
  assert.deepEqual(inline("a.sh", "true", line), [
    "2 shellcheck SC2154",
    "2 shellcheck SC2086",
    "2 shellcheck SC2034",
  ]);
  assert.deepEqual(inline("a.sh", "# shellcheck shell=bash source=disable"), []);
});

test("a directive above the first line of code covers the whole file", () => {
  const directives = {
    "a.sh": "# shellcheck disable=SC2086",
    "a.py": "# type: ignore",
    "a.go": "//nolint:errcheck",
  };
  for (const [file, line] of Object.entries(directives)) {
    const [atTop] = scanInlineSuppressions(file, `\n${line}\ncode\n`);
    const [lower] = scanInlineSuppressions(file, `code\n${line}\ncode\n`);
    assert.deepEqual([atTop.scope, lower.scope], ["the whole file", ""], file);
  }
});

test("a pragma that is restored covers only its block", () => {
  const block = ["#pragma warning disable CA1822", "class A {}", "#pragma warning restore CA1822"];
  assert.deepEqual(inline("a.cs", ...block), ["1 #pragma warning CA1822"]);
});

test("a Markdown file that configures rules off suppresses each of them", () => {
  const settings =
    '{ "MD013": { "tables": false }, "MD034": false, "MD033": { "enabled": false } }';
  assert.deepEqual(inline("a.md", "<!-- markdownlint-configure-file", settings, "-->"), [
    "1 markdownlint MD034 in the whole file",
    "1 markdownlint MD033 in the whole file",
  ]);
  assert.deepEqual(inline("a.md", "<!-- markdownlint-configure-file {"), []);
});

const HOMES_OF_ALLOW = {
  "a text file": ["a.txt", `k=1 # ${ALLOW}`],
  "a page": ["a.html", `<b>k</b> <!-- ${ALLOW} -->`],
  "an example environment file": [".env.example", `K=1 # ${ALLOW}`],
  "a Python string": ["a.py", `k = """`, `v ${ALLOW}`, `"""`],
  "a shell heredoc": ["a.sh", "cat <<EOF", `k ${ALLOW}`, "EOF"],
  "a comment after a string of two lines": ["a.sh", 'k="', `v=1" # ${ALLOW}`],
};
for (const [name, lines] of Object.entries(HOMES_OF_ALLOW)) {
  test(`the gitleaks marker counts in ${name}, where gitleaks honors it`, () => {
    assert.match(inline(...lines).join(), /^\d gitleaks -$/u);
  });
}

test("a reason above the gitleaks marker counts in a file of unknown type", () => {
  const lines = ["# false-positive: a made-up key", `k=1 # ${ALLOW}`];
  assert.deepEqual(inline("a.txt", ...lines), ["2 gitleaks - explained"]);
});

test("a script without an extension is read by its first line", () => {
  assert.deepEqual(
    inline("bin/tool", "#!/usr/bin/env bash", "true", "# shellcheck disable=SC2086"),
    ["3 shellcheck SC2086"],
  );
  assert.deepEqual(inline("bin/tool", "# shellcheck disable=SC2086"), []);
});

const NOT_A_DIRECTIVE = {
  "a JavaScript string": ["a.js", 'const s = "// eslint-disable-line no-console";'],
  "a template over two lines": ["a.js", "const s = `", "// @ts-ignore", "`;"],
  "a Python docstring": ["a.py", '"""', "# noqa: E501", '"""'],
  "a shell heredoc": ["a.sh", "cat <<'EOF'", "# shellcheck disable=SC2086", "EOF"],
  "a double-quoted shell string over lines": ["a.sh", 'echo "', "# shellcheck disable=SC2086", '"'],
  "a single-quoted shell string over lines": ["a.sh", "echo '", "# shellcheck disable=SC2086", "'"],
  "an indented shell heredoc": ["a.sh", "cat <<-EOF", "\t# shellcheck disable=SC2086", "\tEOF"],
  "a PowerShell here-string": ["a.ps1", '$s = @"', "# spellchecker:off", '"@'],
  "a PowerShell string": ["a.ps1", "Write-Output \"SuppressMessageAttribute('PSAvoidX', '')\""],
  "a Markdown code span": ["a.md", "Use `<!-- markdownlint-disable MD013 -->`."],
  "a Markdown fence": ["a.md", "```html", "<!-- markdownlint-disable MD013 -->", "```"],
  "prose about a directive": ["a.sh", "# a shellcheck disable=SC2086 would hide this"],
  "a spaced nolint, which golangci-lint ignores": ["a.go", "f() // nolint:errcheck"],
  "a spaced directive, which gocognit ignores": ["a.go", "// gocognit:ignore"],
  "a Lua comment that a lower level does not close": [
    "a.lua",
    "--[=[ a ]]",
    "-- stylua: ignore",
    "]=]",
  ],
  "the end of a StyLua range": ["a.lua", "-- stylua: ignore end"],
  "a Pyright setting with words after it, which Pyright refuses": [
    "a.py",
    "# pyright: reportX=false some words",
  ],
  "a cant-fail marker in a file that cant-fail-test does not read": ["a.ts", `// ${EXEMPT} x`],
  "words after a StyLua directive, which StyLua ignores": ["a.lua", "-- stylua: ignore this table"],
  "re-enabling a sqruff rule": ["a.sql", "-- noqa: enable=CP01"],
  "re-enabling all sqruff rules": ["a.sql", "-- noqa: enable=all"],
  "re-enabling a sqruff rule in a block comment": ["a.sql", "/* noqa: enable=CP01 */"],
  "a multiline SQL single-quoted string": ["a.sql", "SELECT '", "-- noqa: CP01", "';"],
  "a multiline SQL double-quoted identifier": ["a.sql", 'SELECT "', "-- noqa: CP01", '";'],
};
for (const [name, lines] of Object.entries(NOT_A_DIRECTIVE)) {
  test(`${name} holds no suppression`, () => {
    assert.deepEqual(inline(...lines), []);
  });
}

const AFTER_TRICKY_CODE = {
  "a regular expression with a backtick": ["a.js", "const r = /`/u;", "// @ts-ignore"],
  "a PowerShell path that ends in a backslash": ["a.ps1", "$p = 'C:\\'", "# spellchecker:off"],
  "an apostrophe in a nested template": [
    "a.js",
    "const a = `",
    `<ul>\${l.map((x) => \`it's \${{ x }.x}\`).join('')}</ul>`,
    "`;",
    "// @ts-ignore",
  ],
  "a shift that looks like a heredoc": [
    "a.sh",
    "(( x = 1 << bits ))",
    "# shellcheck disable=SC2086",
  ],
  "a closed heredoc": ["a.sh", "cat <<EOF", "EOF", "# shellcheck disable=SC2086"],
  "a command in a double-quoted shell string": [
    "a.sh",
    'x="$(',
    "# shellcheck disable=SC2086",
    'ls "$a" (b) )"',
  ],
  "a quoted command opener in a shell expansion": [
    "a.sh",
    `x="\${x%%'$('*}"`,
    "# shellcheck disable=SC2086",
  ],
  "a closed shell string over lines": ["a.sh", 'echo "', 'x"', "# shellcheck disable=SC2086"],
  "an escaped quote in a shell string": ["a.sh", "x=$'it\\'s'", "# shellcheck disable=SC2086"],
  "a SQL string ending in a backslash": ["a.sql", "SELECT 'C:\\' -- noqa: CP01"],
  "a SQL quoted identifier ending in a backslash": ["a.sql", 'SELECT "col\\" -- noqa: CP01'],
};
for (const [name, [file, ...lines]] of Object.entries(AFTER_TRICKY_CODE)) {
  test(`${name} does not hide the suppression below it`, () => {
    assert.equal(inline(file, ...lines).length, 1);
  });
}

const ATTRIBUTE_LINES = {
  "a Java string after the annotation": [
    ["A.java", '@SuppressWarnings("unchecked") String first = "x";'],
    ["1 SuppressWarnings unchecked"],
  ],
  "a Java string in a comment before the annotation": [
    ["A.java", '/* a "word" ( */ @SuppressWarnings("unchecked") String first;'],
    ["1 SuppressWarnings unchecked"],
  ],
  "a Java string after an annotation over several lines": [
    ["A.java", "@SuppressWarnings({", '  "unchecked", // (', '  "rawtypes" }) String first = "x";'],
    ["1 SuppressWarnings unchecked", "1 SuppressWarnings rawtypes"],
  ],
  "the string after a parenthesis in a Java rule name": [
    ["A.java", '@SuppressWarnings({"a)", "b"}) String first = "x";'],
    ["1 SuppressWarnings a)", "1 SuppressWarnings b"],
  ],
  "a second Java annotation on the line": [
    [
      "A.java",
      '@SuppressWarnings("unchecked") void run(@SuppressWarnings("rawtypes") List first) {',
    ],
    ["1 SuppressWarnings unchecked", "1 SuppressWarnings rawtypes"],
  ],
  "a second C# attribute on the line": [
    ["a.cs", '[SuppressMessage("Design", "CA1031"), SuppressMessage("Design", "CA1062")]'],
    ["1 SuppressMessage CA1031", "1 SuppressMessage CA1062"],
  ],
  "a C# string after an attribute with a constant": [
    ["a.cs", '[SuppressMessage(Category, "CA1031")] string first = "x";'],
    ["1 SuppressMessage -"],
  ],
  "the justification of another C# attribute": [
    [
      "a.cs",
      '[SuppressMessage("Design", "CA1031")] [Other(Justification = "false-positive: a stub")]',
    ],
    ["1 SuppressMessage CA1031"],
  ],
  "the string after a parenthesis in a Java rule name on the line above": [
    ["A.java", '@SuppressWarnings({"a)",', '  "b"}) String first = "x";'],
    ["1 SuppressWarnings a)", "1 SuppressWarnings b"],
  ],
  "a comment inside a Java annotation name": [
    ["A.java", '@/* a */java./* b */lang.SuppressWarnings("unchecked") String first = "x";'],
    ["1 SuppressWarnings unchecked"],
  ],
  "a space after the at sign of a Java annotation": [
    ["A.java", '@ SuppressWarnings("unchecked") String first = "x";'],
    ["1 SuppressWarnings unchecked"],
  ],
};
for (const [name, [lines, found]] of Object.entries(ATTRIBUTE_LINES)) {
  test(`${name} is not read as part of the attribute`, () => {
    assert.deepEqual(inline(...lines), found);
  });
}

const EXPLAINED = [
  ["a.sh", "# shellcheck disable=SC2086 # false-positive: the words are split on purpose"],
  ["a.sh", "# false-positive: the words are split", "# shellcheck disable=SC2086"],
  ["a.sh", "# false-positive: the words", "# are split", "# shellcheck disable=SC2086"],
  ["a.js", "// eslint-disable-next-line no-eval -- outside-limit: the vendor API takes code"],
  ["a.ts", "// @ts-expect-error false-positive: the fixture passes a string"],
  ["a.ts", `// biome-ignore lint/style/noX: owner-keep: ${LINK}`],
  ["a.py", "x = 1  # noqa: E501  # false-positive: a URL cannot wrap"],
  ["a.py", "def f():  # complexipy: ignore  # outside-limit: a generated table"],
  ["a.go", "f() //nolint:errcheck // false-positive: nothing to flush"],
  ["a.cs", "#pragma warning disable CA1822 // outside-limit: the framework calls it"],
  ["a.cs", "[SuppressMessage(", '"Style", "IDE0060",', 'Justification = "outside-limit: host")]'],
  ["a.ps1", "[SuppressMessage('PSAvoidX', '', Justification = 'false-positive: a stub')]"],
  ["a.md", "<!-- false-positive: an example -->", "<!-- markdownlint-disable-next-line MD034 -->"],
  ["a.lua", "-- outside-limit: the host reads these columns", "-- stylua: ignore"],
  ["a.yml", "# false-positive: a long URL", "a: b # yamllint disable-line rule:line-length"],
  ["a.txt.py", "# false-positive: a name", "x = 1  # spellchecker:disable-line"],
  ["a.yml", "uses: x # zizmor: ignore[unpinned-uses] outside-limit: the host sets it"],
  ["a.py", `# ${CONFIG_REASON}`, "# pyright: reportX=false"],
  ["a.test.ts", `// ${EXEMPT} ${CONFIG_REASON}`],
  ["a.test.ts", `f(); // ${CONFIG_REASON} ${EXEMPT} smoke run`],
  ["a.test.ts", `// ${CONFIG_REASON}`, `// ${EXEMPT} smoke run`],
  ["a.py", `key = "x"  # ${ALLOW} false-positive: a made-up key`],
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
  "a complexipy reason without a category": ["a.py", "def f():  # complexipy: ignore (legacy)"],
  "a bare noqa": ["a.py", "x = 1  # noqa  # false-positive: a long URL"],
  "ShellCheck all": ["a.sh", "# shellcheck disable=all # false-positive: some words"],
  "a ShellCheck range": ["a.sh", "# shellcheck disable=SC1000-SC9999 # false-positive: some words"],
  "every Biome lint rule": ["a.ts", "// biome-ignore-all lint: false-positive: some words"],
  "a Biome rule group": ["a.ts", "// biome-ignore lint/style: false-positive: some words"],
  "Pylint all": ["a.py", "# false-positive: some words", "# pylint: disable=all"],
  "golangci-lint all": ["a.go", "f() //nolint:all // false-positive: some words"],
  "Java all": ["A.java", '@SuppressWarnings("all") // false-positive: some words'],
  "every mypy error": ["a.py", "# false-positive: some words", "# mypy: ignore-errors"],
  "a Pyright setting without a link": [
    "a.py",
    "# false-positive: some words",
    "# pyright: reportX=false",
  ],
  "a cant-fail marker without a link": ["a.test.ts", `// ${EXEMPT} false-positive: some words`],
  "an owner decision without a link": [
    "a.sh",
    "# shellcheck disable=SC2086 # owner-keep: he said so",
  ],
  "words that markdownlint reads as rule names": [
    "a.md",
    "<!-- markdownlint-disable-next-line MD033 -- false-positive: bare url links -->",
  ],
  "words on the markdownlint line under a reason": [
    "a.md",
    "<!-- false-positive: an example -->",
    "<!-- markdownlint-disable-next-line MD033 -- bare url links -->",
  ],
  "words that break a yamllint directive": [
    "a.yml",
    "a: b # yamllint disable-line rule:line-length false-positive: a long URL",
  ],
  "words that break a typos directive": [
    "a.py",
    "x = 1  # spellchecker:disable-line # false-positive: a name",
  ],
  "words that break a ShellCheck directive": [
    "a.sh",
    "# shellcheck disable=SC2086 false-positive: some words",
  ],
  "words that break a mypy directive": [
    "a.py",
    "x = f()  # type: ignore[misc] false-positive: some words",
  ],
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
    ["2 shellcheck SC2086 in the whole file explained", "3 shellcheck SC2034 in the whole file"],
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

const LONG_LINES = {
  "spaces in a comment": ["a.js", 100_000, (n) => `// ${" ".repeat(n)}eslint-disable-x`],
  "slashes in minified code": ["a.js", 50_000, (n) => `${"a/b;".repeat(n)} // eslint-disable-x`],
  "ShellCheck settings": ["a.sh", 20_000, (n) => `# shellcheck ${'a="b" '.repeat(n)}disable-x`],
  "hash marks": ["a.sh", 50_000, (n) => `${"a#".repeat(n)} # shellcheck disable-x`],
  "comments in a comment": ["a.sh", 200_000, (n) => `#${" a #".repeat(n)}`],
  "quotes in YAML": ["a.yml", 50_000, (n) => `${"a' ".repeat(n)} # zizmor: ignored`],
};
for (const [name, [file, size, contentOfSize]] of Object.entries(LONG_LINES)) {
  test(`a long line of ${name} is read in linear time`, () => {
    const scan = (line) => assert.deepEqual(inline(file, line), []);
    assertLinearGrowth(name, { scanner: scanInlineSuppressions, scan, contentOfSize, size });
  });
}

test("a Java annotation with spaces in its name guards the line below", () => {
  const [suppression] = scanInlineSuppressions(
    "A.java",
    '@ SuppressWarnings("unchecked") @ Override\nvoid run() {',
  );
  assert.equal(suppression.guardedLine, "void run() {");
});

const LONG_ATTRIBUTE_LINES = {
  "Java annotations": ["A.java", '@SuppressWarnings("a") '],
  "unclosed Java annotations": ["A.java", "@SuppressWarnings( "],
  "C# attributes": ["a.cs", '[SuppressMessage("D", "C")] '],
  "unclosed C# attributes": ["a.cs", "[SuppressMessage( "],
};
for (const [name, [file, attribute]] of Object.entries(LONG_ATTRIBUTE_LINES)) {
  test(`a long line of ${name} is read in linear time`, () => {
    const scan = (line) => inline(file, line);
    const contentOfSize = (n) => attribute.repeat(n);
    assertLinearGrowth(name, { scanner: scanInlineSuppressions, scan, contentOfSize, size: 2_000 });
  });
}
