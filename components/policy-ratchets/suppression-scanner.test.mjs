import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { scanConfigSuppressions } from "./lib/suppression-configs.mjs";
import { SUPPRESSION_CATEGORIES, scanInlineSuppressions } from "./lib/suppression-scanner.mjs";
import { assertLinearGrowth } from "./linear-growth.mjs";

const ALLOW = ["gitleaks", "allow"].join(":");
const EXEMPT = ["cant-fail-ok", ""].join(":");
const LINK = "https://example.com/issues/1";
const CONFIG_REASON = `outside-limit: another tool owns it: ${LINK}`;
const summarize = ({ line, tool, rule, scope, isExplained }) =>
  `${String(line)} ${tool} ${rule || "-"}${scope ? ` in ${scope}` : ""}${isExplained ? " explained" : ""}`;
const inline = (file, ...lines) =>
  scanInlineSuppressions(file, `${lines.join("\n")}\n`).map(summarize);
const config = (file, ...lines) =>
  scanConfigSuppressions(file, `${lines.join("\n")}\n`).map(summarize);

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
  ["a.go", "//gocyclo:ignore", "gocyclo -"],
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
  "a spaced directive, which gocyclo ignores": ["a.go", "// gocyclo:ignore"],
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
  ["a.ts", `// biome-ignore lint/style/noX: owner-keep: ${LINK}`],
  ["a.py", "x = 1  # noqa: E501  # false-positive: a URL cannot wrap"],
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

test("zizmor.yaml counts each ignored place and each disabled audit", () => {
  assert.deepEqual(
    config(
      ".github/zizmor.yaml",
      "rules:",
      "  dangerous-triggers:",
      "    ignore:",
      `      # false-positive: the job reads no head code: ${LINK}`,
      "      - on-a.yml:4",
      "      - on-b.yml",
      "  github-app:",
      `    ignore: [c.yml, d.yml:50] # outside-limit: the host mints it: ${LINK}`,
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
      "6 zizmor config dangerous-triggers in the whole file explained",
      "8 zizmor config github-app in the whole file explained",
      "8 zizmor config github-app explained",
      "14 zizmor config undocumented-permissions in every workflow",
    ],
  );
  assert.deepEqual(config("zizmor.yml", "rules: {template-injection: {disable: true}}"), [
    "1 zizmor config template-injection in every workflow",
  ]);
  assert.deepEqual(config("zizmor.yml", "rules:", "  x:", "    ignore:", "    - a.yml"), [
    "4 zizmor config x in the whole file",
  ]);
});

test(".gitleaksignore counts each fingerprint under its rule", () => {
  assert.deepEqual(
    config(
      ".gitleaksignore",
      `# false-positive: role identifiers: ${LINK}`,
      "36bf9d89:a/b.cs:generic-api-key:24",
      "36bf9d89:a/b.cs:generic-api-key:25",
      `a/c.json:jwt:3 # false-positive: a sample: ${LINK}`,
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
      `  # outside-limit: the formatter may exceed the length: ${LINK}`,
      '  "E501",',
      "]",
      "[lint.per-file-ignores]",
      `"tests/**" = ["S101", "S603"] # false-positive: tests assert: ${LINK}`,
      '"a.py" = ["S101"]',
      "[lint.mccabe]",
      "max-complexity = 12",
    ),
    [
      "1 ruff excluded paths in gen.py",
      "6 ruff ignore E501 explained",
      "9 ruff per-file-ignores S101 in tests/** explained",
      "9 ruff per-file-ignores S603 in tests/** explained",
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

test("a Ruff prefix is a suppression of every rule below it and is never explained", () => {
  const prefixes = ["S", "S1", "E50", "PL", "PLR", "PLR091"];
  const rules = ["S101", "PLR0913", "RUF100", "unused-import"];
  const ignoring = [...prefixes, ...rules].map((selector) => `"${selector}"`).join(", ");
  const found = config("ruff.toml", "[lint]", `# ${CONFIG_REASON}`, `ignore = [${ignoring}]`);
  assert.deepEqual(found, [
    ...prefixes.map((prefix) => `3 ruff ignore every ${prefix} rule`),
    ...rules.map((rule) => `3 ruff ignore ${rule} explained`),
  ]);
  assert.deepEqual(config("ruff.toml", "[lint.per-file-ignores]", '"tests/**" = ["S"]'), [
    "2 ruff per-file-ignores every S rule in tests/**",
  ]);
});

test("golangci-lint config counts disabled linters and each exclusion", () => {
  assert.deepEqual(
    config(
      ".golangci.yml",
      "run:",
      "  tests: false",
      "linters:",
      "  default: none",
      "  enable: [errcheck]",
      "  disable:",
      `    # ${CONFIG_REASON}`,
      "    - mnd",
      "    - revive",
      "  exclusions:",
      "    generated: lax",
      "    presets: [comments]",
      "    paths:",
      "      - third_party$",
      "    paths-except: [cmd]",
      "    warn-unused: true",
      "formatters:",
      "  exclusions:",
      "    generated: strict",
      "    paths: [gen]",
    ),
    [
      "2 golangci-lint excluded paths in every test file",
      "8 golangci-lint config mnd in every file explained",
      "9 golangci-lint config revive in every file",
      "11 golangci-lint config generated: lax",
      "12 golangci-lint config the preset comments",
      "14 golangci-lint excluded paths in third_party$",
      "15 golangci-lint excluded paths in all but cmd",
      "20 golangci-lint excluded paths in gen",
    ],
  );
});

test("a golangci-lint exclusion rule has its other conditions as scope", () => {
  assert.deepEqual(
    config(
      ".golangci.yaml",
      "linters:",
      "  exclusions:",
      "    rules:",
      `      # ${CONFIG_REASON}`,
      "      - path: _test\\.go",
      "        text: should have [a-z] comment # words",
      "        linters:",
      "          - mnd",
      "          - errcheck",
      "      - linters: [revive]",
      '        source: "^func"',
      "      - path: a.go",
      "        text: words",
    ),
    [
      "8 golangci-lint config mnd in path _test\\.go, text should have [a-z] comment explained",
      "9 golangci-lint config errcheck in path _test\\.go, text should have [a-z] comment explained",
      "10 golangci-lint config revive in source ^func",
      "12 golangci-lint config - in path a.go, text words",
    ],
  );
});

test("a YAML list that continues on the next lines counts each entry", () => {
  assert.deepEqual(
    config("zizmor.yml", "rules:", "  x:", "    ignore: [", "      a.yml, b.yml:3,", "    ]"),
    ["4 zizmor config x in the whole file", "4 zizmor config x"],
  );
  assert.deepEqual(
    config(".golangci.yml", "linters:", "  disable: [", "    mnd, # ]", "revive, gosec", "  ]"),
    [
      "3 golangci-lint config mnd in every file",
      "4 golangci-lint config revive in every file",
      "4 golangci-lint config gosec in every file",
    ],
  );
});

test("golangci-lint exclusion rules in a wrapped list keep their scope and their reason", () => {
  assert.deepEqual(
    config(
      ".golangci.yml",
      "linters:",
      "  exclusions:",
      "    rules: [",
      `      # ${CONFIG_REASON}`,
      "      {",
      "        text: it doesn't have a comment,",
      "        path: a.go, linters: [mnd,",
      "          revive]",
      "      },",
      "      {path: b.go, linters: [gosec]},",
      "    ]",
      "    generated: lax",
    ),
    [
      "7 golangci-lint config mnd in path a.go, text it doesn't have a comment explained",
      "8 golangci-lint config revive in path a.go, text it doesn't have a comment explained",
      "10 golangci-lint config gosec in path b.go",
      "12 golangci-lint config generated: lax",
    ],
  );
});

test("a quoted YAML value that continues on the next line hides nothing after it", () => {
  const open = ["linters:", "  exclusions:"];
  const rest = ["    presets: [comments]"];
  for (const lines of [
    ['    paths: ["a [', '      b", c]'],
    ["    paths-except: ['c", "      it''s [']"],
  ]) {
    const found = config(".golangci.yml", ...open, ...lines, ...rest);
    assert.equal(found.at(-1), "5 golangci-lint config the preset comments");
    assert.ok(found.every((text) => !text.includes("\n")));
  }
  assert.deepEqual(config(".golangci.yml", ...open, '    generated: "lax', '      [b"', ...rest), [
    "5 golangci-lint config the preset comments",
  ]);
});

test("the text of a YAML block scalar is one value", () => {
  const rule = ["linters:", "  exclusions:", "    rules:", "      - text: >- # words"];
  assert.deepEqual(
    config(
      ".golangci.yml",
      ...rule,
      "          linters: [",
      "",
      "          mnd",
      "        linters: [revive]",
    ),
    ["8 golangci-lint config revive in text linters: [ mnd"],
  );
});

test(".shellcheckrc counts each check that it switches off", () => {
  assert.deepEqual(
    config(
      ".shellcheckrc",
      "enable=deprecate-which",
      `# ${CONFIG_REASON}`,
      "disable=SC2016",
      "disable=SC2034,SC1090 # words",
      "disable=all",
      "enable=deprecate-which disable=SC2086 disable='SC2154'",
      "enable=deprecate-which # disable=SC1091",
    ),
    [
      "3 shellcheckrc SC2016 explained",
      "4 shellcheckrc SC2034",
      "4 shellcheckrc SC1090",
      "5 shellcheckrc -",
      "6 shellcheckrc SC2086",
      "6 shellcheckrc SC2154",
    ],
  );
});

test("a .NET analyzer config counts each rule, category or whole set that it hides", () => {
  const off = [
    `# ${CONFIG_REASON}`,
    "dotnet_diagnostic.CA2007.severity = none",
    "dotnet_diagnostic.CA1822.severity = silent",
    "dotnet_diagnostic.CA1000.severity = suggestion",
    "dotnet_analyzer_diagnostic.category-Style.severity = none",
    "dotnet_analyzer_diagnostic.severity = none",
    "dotnet_diagnostic.CA1707.severity: none ; words",
  ];
  const expected = [
    "2 analyzer config CA2007 in every file explained",
    "3 analyzer config CA1822 in every file",
    "5 analyzer config category-Style in every file",
    "6 analyzer config - in every file",
    "7 analyzer config CA1707 in every file",
  ];
  for (const file of [".editorconfig", ".globalconfig", "eng/dotnet.tests.globalconfig"]) {
    assert.deepEqual(config(file, ...off), expected);
  }
});

test("a rule that a .NET analyzer config hides has the globs of its section as scope", () => {
  const hide = (id) => `dotnet_diagnostic.${id}.severity = none`;
  assert.deepEqual(
    config(
      ".editorconfig",
      hide("CA1000"),
      "[tests/**.cs] # words [x]",
      `# ${CONFIG_REASON}`,
      hide("CA2007"),
      "indent_size = 4",
      hide("CA1822"),
      "[Program.cs]",
      hide("CA1050"),
      "[*.{cs,vb}]",
      "[no section",
      hide("CA1707"),
    ),
    [
      "1 analyzer config CA1000 in every file",
      "4 analyzer config CA2007 in tests/**.cs explained",
      "6 analyzer config CA1822 in tests/**.cs",
      "8 analyzer config CA1050",
      "11 analyzer config CA1707 in *.{cs,vb}",
    ],
  );
});

test("a .NET analyzer config counts each section that it declares generated", () => {
  assert.deepEqual(
    config(
      ".editorconfig",
      "[*.md]",
      "indent_size = 2",
      "[*.Api.cs]",
      `# ${CONFIG_REASON}`,
      "generated_code = true",
      "[*.cs]",
      "generated_code: TRUE",
      "[*.g.cs]",
      "generated_code = false",
    ),
    [
      "5 analyzer config generated_code in *.Api.cs explained",
      "7 analyzer config generated_code in *.cs",
    ],
  );
  assert.deepEqual(config(".globalconfig", "is_global = true", "generated_code = true"), [
    "2 analyzer config generated_code in every file",
  ]);
});

test("a project file counts each warning in NoWarn", () => {
  assert.deepEqual(
    config(
      "src/App.csproj",
      "<PropertyGroup>",
      "  <!-- <NoWarn>CS0001</NoWarn> -->",
      `  <!-- ${CONFIG_REASON} -->`,
      "  <NoWarn>$(NoWarn);CS1591</NoWarn>",
      "  <TreatWarningsAsErrors>true</TreatWarningsAsErrors>",
      "  <NoWarn Condition=\"'$(CI)' == 'true'\">",
      "    CA1707;",
      "    CA1822",
      "  </NoWarn>",
      "</PropertyGroup>",
      '<PackageReference Include="A" NoWarn="NU1701" />',
      "<PackageReference Include='B' NoWarn = 'NU1702;NU1703' />",
      "<NoWarn Condition=\"'$(N)' > '1'\">CS0168</NoWarn>",
      "<NoWarn><![CDATA[CS0169]]></NoWarn>",
      "<NoWarn>$(NoWarn.Replace('1591', ''))</NoWarn>",
      "<NoWarn>$([MSBuild]::ValueOrDefault('$(A)', 'b'));CS0649</NoWarn>",
    ).toSorted(),
    [
      "11 NoWarn NU1701",
      "12 NoWarn NU1702",
      "12 NoWarn NU1703",
      "13 NoWarn CS0168",
      "14 NoWarn CS0169",
      "16 NoWarn CS0649",
      "4 NoWarn CS1591 explained",
      "7 NoWarn CA1707",
      "8 NoWarn CA1822",
    ],
  );
  for (const file of [
    "Directory.Build.props",
    "Directory.Build.targets",
    "build.proj",
    "App.csproj.user",
  ]) {
    assert.deepEqual(config(file, "<NoWarn>$(NoWarn);CS1591</NoWarn>"), ["1 NoWarn CS1591"]);
  }
});

test("a .NET analyzer config takes its reason from a semicolon comment", () => {
  const hide = "dotnet_diagnostic.CA2007.severity = none";
  for (const file of [".editorconfig", ".globalconfig"]) {
    assert.deepEqual(config(file, `; ${CONFIG_REASON}`, hide), [
      "2 analyzer config CA2007 in every file explained",
    ]);
    assert.deepEqual(config(file, `indent_size = 4 ; ${CONFIG_REASON}`, hide), [
      "2 analyzer config CA2007 in every file",
    ]);
  }
  assert.deepEqual(config(".shellcheckrc", `; ${CONFIG_REASON}`, "disable=SC2086"), [
    "2 shellcheckrc SC2086",
  ]);
});

test("a reason above an element holds for a list that starts on a later line", () => {
  const reason = `<!-- ${CONFIG_REASON} -->`;
  assert.deepEqual(
    config(
      "src/App.csproj",
      reason,
      "<NoWarn>",
      "  $(NoWarn);",
      "  CS1591",
      "</NoWarn>",
      reason,
      '<PackageReference Include="A"',
      '  NoWarn="NU1701" />',
      "<NoWarn>",
      "  CA1822",
      "</NoWarn>",
    ).toSorted(),
    ["10 NoWarn CA1822", "4 NoWarn CS1591 explained", "8 NoWarn NU1701 explained"],
  );
});

test("a project file counts each setting that switches analyzers off", () => {
  assert.deepEqual(
    config(
      "Directory.Build.props",
      "<RunAnalyzers>false</RunAnalyzers>",
      "<RunAnalyzersDuringBuild> Off </RunAnalyzersDuringBuild>",
      "<WarningLevel>0</WarningLevel>",
      `<!-- ${CONFIG_REASON} -->`,
      "<EnableNETAnalyzers Condition=\"'$(Fast)' == 'true'\">false</EnableNETAnalyzers>",
      "<EnforceCodeStyleInBuild>false</EnforceCodeStyleInBuild>",
      "<EnableStandardsAnalyzers>false</EnableStandardsAnalyzers>",
      "<AnalysisMode>None</AnalysisMode>",
      "<AnalysisModeSecurity>none</AnalysisModeSecurity>",
      "<AnalysisLevel>latest-none</AnalysisLevel>",
      "<RunAnalyzers>true</RunAnalyzers>",
      "<EnableNETAnalyzers>$(Fast)</EnableNETAnalyzers>",
      "<AnalysisMode>All</AnalysisMode>",
      "<AnalysisLevel>latest-all</AnalysisLevel>",
      "<WarningLevel>9999</WarningLevel>",
    ),
    [
      "1 MSBuild -",
      "2 MSBuild -",
      "3 MSBuild -",
      "5 MSBuild EnableNETAnalyzers explained",
      "6 MSBuild EnforceCodeStyleInBuild",
      "7 MSBuild EnableStandardsAnalyzers",
      "8 MSBuild AnalysisMode",
      "9 MSBuild AnalysisModeSecurity",
      "10 MSBuild AnalysisLevel",
    ],
  );
});

test("a .NET rule set counts each rule that it hides", () => {
  assert.deepEqual(
    config(
      "eng/app.ruleset",
      '<Rules AnalyzerId="A" RuleNamespace="A">',
      '  <Rule Id="CA1001" Action="Warning" />',
      '  <Rule Id="CA1823" Action="None" />',
      `  <!-- ${CONFIG_REASON} -->`,
      "  <Rule Action='Hidden' Id='CA1814' />",
      "</Rules>",
    ),
    ["3 ruleset CA1823", "5 ruleset CA1814 explained"],
  );
});

test("Biome config counts rules that are off and paths that are left out", () => {
  assert.deepEqual(
    config(
      "biome.jsonc",
      "{",
      '  "files": { "includes": ["**", "!dist"] },',
      '  "linter": { "rules": { "style": {',
      `    "useConst": "off", // outside-limit: the host rewrites it: ${LINK}`,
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
      "2 biome excluded paths in !dist",
      "4 biome config style/useConst explained",
      "5 biome config style/noX",
      "9 biome override style/noY",
      "10 biome override -",
    ],
  );
});

test("markdownlint config counts rules that are off and paths that are left out", () => {
  const expected = ["2 markdownlint config MD013", "3 markdownlint excluded paths in vendor/**"];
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

const BIOME_SWITCHES = [
  ['{ "linter": { "rules": { "preset": "none" } } }', "biome config -"],
  ['{ "linter": { "rules": { "recommended": false } } }', "biome config -"],
  [
    '{ "linter": { "rules": { "style": { "recommended": false } } } }',
    "biome config style/recommended",
  ],
  ['{ "javascript": { "linter": { "enabled": false } } }', "biome config javascript linter"],
  [
    '{ "overrides": [{ "css": { "linter": { "enabled": false } } }] }',
    "biome override css linter in **",
  ],
];
for (const [content, expected] of BIOME_SWITCHES) {
  test(`biome.json counts ${content}`, () => {
    assert.deepEqual(config("biome.json", content), [`1 ${expected}`]);
  });
}

test("a Biome override counts each file and pattern it covers", () => {
  const content =
    '{ "overrides": [{ "includes": ["a.js", "b/**", "!b/c.js"], "linter": { "rules": { "style": { "noY": "off" } } } }] }';
  assert.deepEqual(config("biome.json", content), [
    "1 biome override style/noY",
    "1 biome override style/noY in b/**",
  ]);
});

test("the Biome config that every repository receives holds no suppression", () => {
  const standard = readFileSync(path.resolve(import.meta.dirname, "../biome/biome.json"), "utf8");
  assert.deepEqual(config("biome.json", standard), []);
});

test("markdownlint config counts a rule whose settings switch it off", () => {
  const rule = '"MD034": { "enabled": false }, "MD013": { "tables": false }';
  assert.deepEqual(config(".markdownlint.json", `{ ${rule} }`), ["1 markdownlint config MD034"]);
  assert.deepEqual(config(".markdownlint-cli2.jsonc", `{ "config": { ${rule} } }`), [
    "1 markdownlint config MD034",
  ]);
});

test("a config reason needs a link, and never explains every rule", () => {
  const ignoring = (rule, reason) =>
    config("ruff.toml", "[lint]", `# ${reason}`, `ignore = ["${rule}"]`);
  assert.deepEqual(ignoring("S603", "false-positive: some words"), ["3 ruff ignore S603"]);
  assert.deepEqual(ignoring("ALL", `false-positive: some words: ${LINK}`), ["3 ruff ignore -"]);
});

test("a config file that is not valid does not stop the check", () => {
  assert.deepEqual(config("biome.jsonc", '{ "linter": { "rules": ['), []);
  assert.deepEqual(config("ruff.toml", "[lint", "ignore ="), []);
  assert.deepEqual(config("zizmor.yaml", "rules:", "  x:", "    ignore: ["), []);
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
