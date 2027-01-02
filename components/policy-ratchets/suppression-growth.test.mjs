import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { parse } from "yaml";

import { evaluatePolicyRatchets, runPolicyRatchets } from "./check-policy-ratchets.mjs";
import { LINK } from "./suppression-summaries.mjs";
import {
  automation,
  commitFiles,
  git,
  removeObject,
  usePullRequest,
  writeFiles,
} from "./test-repository.mjs";

const RULE = "no-suppression-growth";
const SPLIT_WORDS = "# shellcheck disable=SC2086";
const EXPLAINED_SPLIT = `${SPLIT_WORDS} # false-positive: the words are split on purpose`;
const ALLOW = ["gitleaks", "allow"].join(":");
const EXEMPT = ["cant-fail-ok", ""].join(":");
const ALLOW_ALIAS = ["# literal-ban", " allow legacy-switch-alias"].join(":");
const shell = (name, ...suppressions) =>
  [`run_${name}() {`, ...suppressions.map((line) => `  ${line}\n  ls $${name}`), "}", ""].join(
    "\n",
  );
const longShell = (...names) =>
  names.map((name) => shell(name, `${SPLIT_WORDS} # ${name}`)).join("\n");

function check(rootDir, options = {}) {
  const result = runPolicyRatchets({ rootDir, baseRef: "main", ...options });
  const isOurs = (finding) => finding.rule === RULE;
  return {
    blocking: result.blockingFindings.filter(isOurs),
    advisory: result.advisoryFindings.filter(isOurs),
  };
}

const places = (findings) => findings.map(({ file, line }) => `${file}:${String(line)}`);

function blockedPlaces(t, change) {
  return places(check(usePullRequest(t, change)).blocking);
}

test("a new suppression without a category and a reason blocks at its own line", (t) => {
  const base = { "a.sh": shell("a", SPLIT_WORDS) };
  const head = { "a.sh": shell("a", "# shellcheck disable=SC2086 # why", SPLIT_WORDS) };
  assert.deepEqual(blockedPlaces(t, { base, head }), ["a.sh:2"]);
});

test("GDScript and SQL suppressions block without a reason and pass with one", (t) => {
  const cases = [
    [
      "a.gd",
      "func f():\n  var x = 1\n",
      'func f():\n  @warning_ignore("unused_variable")\n  var x = 1\n',
      'func f():\n  # outside-limit: Godot signal callback signature\n  @warning_ignore("unused_variable")\n  var x = 1\n',
      "a.gd:2",
    ],
    [
      "a.gd",
      "var x = 1\n",
      "# gdlint: ignore=max-line-length\nvar x = 1\n",
      "# outside-limit: generated table row\n# gdlint: ignore=max-line-length\nvar x = 1\n",
      "a.gd:1",
    ],
    [
      "query.sql",
      "SELECT 1;\n",
      "SELECT 1 -- noqa: CP01\n",
      "SELECT 1 -- noqa: CP01 false-positive: vendor keyword casing\n",
      "query.sql:1",
    ],
  ];
  for (const [file, baseContent, unexplained, explained, expectedPlace] of cases) {
    assert.deepEqual(
      blockedPlaces(t, { base: { [file]: baseContent }, head: { [file]: unexplained } }),
      [expectedPlace],
      file,
    );
    assert.deepEqual(
      blockedPlaces(t, { base: { [file]: baseContent }, head: { [file]: explained } }),
      [],
      file,
    );
  }
});

test("a new suppression with a category and a reason passes", (t) => {
  assert.deepEqual(
    blockedPlaces(t, {
      base: { "a.sh": shell("a") },
      head: { "a.sh": shell("a", EXPLAINED_SPLIT) },
    }),
    [],
  );
});

test("a suppression that loses its reason counts as new", (t) => {
  const base = { "a.sh": shell("a", EXPLAINED_SPLIT) };
  assert.deepEqual(blockedPlaces(t, { base, head: { "a.sh": shell("a", SPLIT_WORDS) } }), [
    "a.sh:2",
  ]);
});

test("an old suppression stays silent when its file changes around it or drops one", (t) => {
  const base = { "a.sh": shell("a", SPLIT_WORDS, SPLIT_WORDS), "b.sh": shell("b", SPLIT_WORDS) };
  const head = {
    "a.sh": `# moved down\n\n${shell("a", SPLIT_WORDS)}`,
    "b.sh": `${base["b.sh"]}\n`,
  };
  assert.deepEqual(blockedPlaces(t, { base, head }), []);
});

test("one rule in exchange for another blocks", (t) => {
  const base = { "a.sh": shell("a", SPLIT_WORDS) };
  const head = { "a.sh": shell("a", "# shellcheck disable=SC2046") };
  assert.deepEqual(blockedPlaces(t, { base, head }), ["a.sh:2"]);
});

test("a suppression that moves to another file passes", (t) => {
  const base = { "a.sh": longShell("one", "two"), "b.sh": longShell("three") };
  const head = { "a.sh": longShell("one"), "b.sh": longShell("three", "two") };
  assert.deepEqual(blockedPlaces(t, { base, head }), []);
});

test("an edited old suppression is not blamed for a new one in another file", (t) => {
  const base = { "a.sh": longShell("one"), "b.sh": shell("b") };
  const head = { "a.sh": longShell("one").replace("# one", "# 1"), "b.sh": longShell("two") };
  assert.deepEqual(blockedPlaces(t, { base, head }), ["b.sh:2"]);
});

test("a removed suppression does not pay for a different one in another file", (t) => {
  const base = { "a.sh": longShell("one"), "b.sh": shell("b") };
  const head = { "a.sh": shell("one"), "b.sh": longShell("two") };
  const rootDir = usePullRequest(t, { base, head });
  const { blocking } = check(rootDir);
  assert.deepEqual(places(blocking), ["b.sh:2"]);
  assert.match(
    blocking[0].message,
    /only in this file, or in another file where this line and the code line it guards are the same/u,
  );
  commitFiles(rootDir, { "b.sh": shell("b") });
  assert.deepEqual(places(check(rootDir).blocking), []);
});

const GUARDED = {
  "a ShellCheck directive": ["sh", (code) => `true\n${SPLIT_WORDS}\n${code}\n`],
  "a Biome comment in markup": [
    "tsx",
    (code) => `run();\n{/* biome-ignore lint/a11y/noAutofocus: wanted */}\n\n${code}\n`,
  ],
  "an attribute over several lines": [
    "cs",
    (code) => `[SuppressMessage(\n    "Design",\n    "CA1062")]\n${code}\n`,
  ],
  "an attribute before another attribute": [
    "cs",
    (code) => `[SuppressMessage("Design", "CA1062")] [Obsolete("old")]\n${code}\n`,
  ],
  "an annotation before another annotation": [
    "java",
    (code) => `@SuppressWarnings("unchecked") @Deprecated\n${code}\n`,
  ],
  "a pragma": [
    "cs",
    (code) => `#pragma warning disable CA1062\n${code}\n#pragma warning restore CA1062\n`,
  ],
  "a cant-fail marker": ["test.ts", (code) => `// ${EXEMPT} smoke run\n${code}\n`],
};
for (const [name, [extension, guard]] of Object.entries(GUARDED)) {
  test(`${name} moves to another file only with the code that it guards`, (t) => {
    const [from, to] = [`a.${extension}`, `b.${extension}`];
    const base = { [from]: guard("first();"), [to]: "\n" };
    const rootDir = usePullRequest(t, { base, head: { [from]: "\n", [to]: guard("first();") } });
    assert.deepEqual(places(check(rootDir).blocking), []);
    commitFiles(rootDir, { [from]: "first();\n", [to]: guard("second();") });
    assert.deepEqual(
      check(rootDir).blocking.map(({ file }) => file),
      [to],
    );
  });
}

for (const [extension, line] of [
  ["py", '    "first text",  # noqa: E501'],
  ["ts", "}, // eslint-disable-line no-undef"],
  ["md", "`first text` <!-- spellchecker:disable-line -->"],
  ["java", '@SuppressWarnings("unchecked") List<String> first = read();'],
  ["cs", '[SuppressMessage("Style", "IDE0051")] int first = 1;'],
  ["ps1", "[SuppressMessage('PSAvoidX', '')] [string] $first = 'a'"],
]) {
  test(`a .${extension} line with its own directive moves without the line below it`, (t) => {
    const [from, to] = [`a.${extension}`, `b.${extension}`];
    const base = { [from]: `[\n${line}\nfirst\n`, [to]: "[\nsecond\n" };
    const moved = { [from]: "[\nfirst\n", [to]: `[\n${line}\nsecond\n` };
    const rootDir = usePullRequest(t, { base, head: moved });
    assert.deepEqual(places(check(rootDir).blocking), []);
    commitFiles(rootDir, { [to]: moved[to].replace(line, line.replace(/first|\}/u, "other")) });
    assert.deepEqual(places(check(rootDir).blocking), [`${to}:2`]);
  });
}

test("a directive at the top of a file can move below other code with the line it guards", (t) => {
  const guarded = `${SPLIT_WORDS}\nls $files\n`;
  const base = { "a.sh": guarded, "b.sh": "true\n" };
  assert.deepEqual(
    blockedPlaces(t, { base, head: { "a.sh": "", "b.sh": `true\n${guarded}` } }),
    [],
  );
});

test("a long chain of moved suppressions blocks only the new one", () => {
  const names = Array.from({ length: 10_000 }, (_, index) => `m${String(index)}`);
  const toFile = (name, index) => ({
    path: `${String(index)}.py`,
    content: `import ${name}  # noqa: F401\n`,
  });
  const files = ["added", ...names].map(toFile);
  const changes = { baseFiles: names.map(toFile), files };
  const { blockingFindings } = evaluatePolicyRatchets({ files, changes });
  assert.deepEqual(places(blockingFindings), ["0.py:1"]);
});

test("a dropped file-wide suppression does not pay for a narrow one in another file", (t) => {
  const base = { "a.sh": `${SPLIT_WORDS} # all\ntrue\n`, "b.sh": shell("b") };
  const head = { "a.sh": "true\n", "b.sh": longShell("two") };
  assert.deepEqual(blockedPlaces(t, { base, head }), ["b.sh:2"]);
});

test("a suppression can change in one file while others move out of it and into it", (t) => {
  const base = { "a.sh": longShell("one", "two"), "d.sh": longShell("one") };
  const head = {
    "a.sh": longShell("three"),
    "b.sh": longShell("one"),
    "c.sh": longShell("two"),
    "d.sh": shell("one"),
  };
  assert.deepEqual(blockedPlaces(t, { base, head }), []);
});

function useRename(t, content) {
  const rootDir = usePullRequest(t, { base: { "old.sh": longShell("one", "two") }, head: {} });
  git(rootDir, "mv", "old.sh", "new.sh");
  commitFiles(rootDir, { "new.sh": content });
  return rootDir;
}

test("a renamed file keeps its suppressions, and only a new one in it blocks", (t) => {
  const kept = longShell("one", "two");
  assert.deepEqual(places(check(useRename(t, kept)).blocking), []);
  const grown = `${kept}${shell("three", SPLIT_WORDS)}`;
  assert.deepEqual(places(check(useRename(t, grown)).blocking), ["new.sh:11"]);
});

function useSplit(t, secondHalf) {
  const rootDir = usePullRequest(t, {
    base: { "whole.sh": longShell("one", "two", "three", "four") },
    head: {},
  });
  git(rootDir, "rm", "-q", "whole.sh");
  commitFiles(rootDir, { "first.sh": longShell("one", "two"), "second.sh": secondHalf });
  return rootDir;
}

test("a file split into two with no new suppression passes", (t) => {
  assert.deepEqual(places(check(useSplit(t, longShell("three", "four"))).blocking), []);
});

test("the same split plus one new suppression blocks only the new one", (t) => {
  const secondHalf = `${longShell("three", "four")}${shell("five", SPLIT_WORDS)}`;
  assert.deepEqual(places(check(useSplit(t, secondHalf)).blocking), ["second.sh:11"]);
});

test("new config entries block, also when they replace inline suppressions", (t) => {
  const base = {
    ".github/zizmor.yaml": "rules:\n  github-app:\n    ignore:\n      - a.yml\n",
    "a.py": "import os  # noqa: F401\nimport re  # noqa: F401\n",
    "ruff.toml": "[lint]\n",
  };
  const head = {
    ".github/zizmor.yaml": `${base[".github/zizmor.yaml"]}      - b.yml\n`,
    ".gitleaksignore": "a.py:generic-api-key:1\n",
    "a.py": "import os\nimport re\n",
    "ruff.toml": '[lint.per-file-ignores]\n"a.py" = ["F401"]\n',
  };
  assert.deepEqual(blockedPlaces(t, { base, head }).toSorted(), [
    ".github/zizmor.yaml:5",
    ".gitleaksignore:1",
    "ruff.toml:2",
  ]);
});

test("fixtures and vendored files are not counted, and moving one into the source is growth", (t) => {
  const rootDir = usePullRequest(t, {
    base: { "fixtures/a.sh": longShell("one", "two") },
    head: { "vendor/b.sh": shell("b", SPLIT_WORDS) },
  });
  assert.deepEqual(places(check(rootDir).blocking), []);
  git(rootDir, "mv", "fixtures/a.sh", "a.sh");
  assert.deepEqual(places(check(rootDir).blocking), ["a.sh:2", "a.sh:7"]);
});

test("without a base ref nothing is counted", (t) => {
  const rootDir = usePullRequest(t, { base: {}, head: { "a.sh": shell("a", SPLIT_WORDS) } });
  assert.deepEqual(check(rootDir, { baseRef: "" }), { blocking: [], advisory: [] });
});

test("only the files a run names are reported, tracked or not", (t) => {
  const rootDir = usePullRequest(t, { base: {}, head: { "a.sh": shell("a", SPLIT_WORDS) } });
  writeFiles(rootDir, { "new.sh": shell("b", SPLIT_WORDS) });
  assert.deepEqual(places(check(rootDir, { files: ["new.sh"] }).blocking), ["new.sh:2"]);
});

const LEVELS = [
  [{ mode: "auto" }, { blocking: 1, advisory: 0 }],
  [{ mode: "enforcing" }, { blocking: 1, advisory: 0 }],
  [{ mode: "advisory" }, { blocking: 0, advisory: 1 }],
  [{ noSuppressionGrowth: "warn" }, { blocking: 0, advisory: 1 }],
  [{ noSuppressionGrowth: false }, { blocking: 0, advisory: 0 }],
];
for (const [ratchets, expected] of LEVELS) {
  test(`${JSON.stringify(ratchets)} reports growth as ${JSON.stringify(expected)}`, (t) => {
    const rootDir = usePullRequest(t, {
      base: { "automation.json": automation(ratchets) },
      head: { "a.sh": shell("a", SPLIT_WORDS) },
    });
    const { blocking, advisory } = check(rootDir);
    assert.deepEqual({ blocking: blocking.length, advisory: advisory.length }, expected);
  });
}

test("a pull request cannot switch the rule off for itself", (t) => {
  const rootDir = usePullRequest(t, {
    base: { "automation.json": automation({}) },
    head: {
      "automation.json": automation({ noSuppressionGrowth: "off" }),
      "a.sh": shell("a", SPLIT_WORDS),
    },
  });
  assert.deepEqual(places(check(rootDir).blocking), ["a.sh:2"]);
});

test("a UTF-16 file is read the same way on both sides", (t) => {
  const encode = (text) => Buffer.from(`\uFEFF${text}`, "utf16le");
  const rootDir = usePullRequest(t, { base: { "a.ps1": "" }, head: {} });
  const file = path.join(rootDir, "a.ps1");
  fs.writeFileSync(file, encode(`# ${ALLOW}\n`));
  const before = commitFiles(rootDir, {});
  fs.writeFileSync(file, encode(`# ${ALLOW}\nWrite-Output 1\n`));
  commitFiles(rootDir, {});
  assert.deepEqual(places(check(rootDir, { baseRef: before }).blocking), []);
  assert.deepEqual(places(check(rootDir).blocking), ["a.ps1:1"]);
});

test("a deleted base file that git cannot read fails the check", (t) => {
  const rootDir = usePullRequest(t, { base: { "a.sh": shell("a", SPLIT_WORDS) }, head: {} });
  git(rootDir, "rm", "-q", "a.sh");
  removeObject(rootDir, "main:a.sh");
  assert.throws(() => check(rootDir), /^Error: git cat-file blob [0-9a-f]{40} failed in /u);
});

const growthOf = (file, base, head) =>
  evaluatePolicyRatchets({
    files: [{ path: file, content: head }],
    changes: { baseFiles: [{ path: file, content: base }], files: [{ path: file, content: head }] },
  }).blockingFindings;

const golangciRule = (...lines) =>
  ["linters:", "  exclusions:", "    rules:", ...lines.map((line) => `      ${line}`), ""].join(
    "\n",
  );

test("a linter that is excluded for a path and then switched off everywhere blocks", (t) => {
  const base = { ".golangci.yml": golangciRule("- path: a.go", "  linters: [mnd]") };
  const head = { ".golangci.yml": "linters:\n  disable: [mnd]\n" };
  assert.deepEqual(blockedPlaces(t, { base, head }), [".golangci.yml:2"]);
});

test("a golangci-lint exclusion rule with its keys in another order passes", (t) => {
  const base = { ".golangci.yml": golangciRule("- path: a", "  text: b", "  linters: [mnd]") };
  const head = { ".golangci.yml": golangciRule("- linters: [mnd]", "  text: b", "  path: a") };
  assert.deepEqual(blockedPlaces(t, { base, head }), []);
});

const REMEDIES = {
  "deleting the suppression": ["a.sh", shell("a", SPLIT_WORDS), 'run_a() {\n  ls "$a"\n}\n'],
  "a category and reason on the same line": [
    "a.sh",
    shell("a", SPLIT_WORDS),
    shell("a", EXPLAINED_SPLIT),
  ],
  "a category and reason in the comment above": [
    "a.sh",
    shell("a", SPLIT_WORDS),
    shell("a", `# owner-keep: ${LINK}\n  ${SPLIT_WORDS}`),
  ],
  "the exact rule with a category and reason": [
    "a.py",
    "x = f()  # noqa\n",
    "x = f()  # noqa: E501  # false-positive: a URL cannot wrap\n",
  ],
  "a linked reason above a Pyright setting": [
    "a.py",
    "# pyright: basic\n",
    `# outside-limit: the vendor package has no types: ${LINK}\n# pyright: basic\n`,
  ],
  "a linked reason above a cant-fail marker": [
    "a.test.ts",
    `// ${EXEMPT} smoke run\n`,
    `// outside-limit: the host reads only the exit code: ${LINK}\n// ${EXEMPT} smoke run\n`,
  ],
  "the exact Ruff rule with a linked reason": [
    "ruff.toml",
    '[lint]\nignore = ["S"]\n',
    `[lint]\n# false-positive: the calls pass fixed arguments: ${LINK}\nignore = ["S603"]\n`,
  ],
  "the named linter of a golangci-lint exclusion with a linked reason": [
    ".golangci.yml",
    "linters:\n  exclusions:\n    rules:\n      - path: a.go\n        text: words\n",
    `linters:\n  exclusions:\n    rules:\n      # outside-limit: the host sets the name: ${LINK}\n      - path: a.go\n        linters: [revive]\n`,
  ],
};
for (const [name, [file, violation, fixed]] of Object.entries(REMEDIES)) {
  test(`following the message with ${name} clears the finding`, () => {
    const [finding, ...rest] = growthOf(file, "", violation);
    assert.equal(finding?.rule, RULE);
    assert.deepEqual(rest, []);
    assert.match(finding.message, /\. Fix: \S.*\. Not a fix: \S.*\.$/u);
    assert.deepEqual(growthOf(file, "", fixed), []);
  });
}

test("the message for biome.json names the file that can hold the reason", () => {
  const off = '{ "linter": { "rules": { "style": { "useConst": "off" } } } }';
  const explained = off.replace(
    "{",
    `{\n// outside-limit: the host rewrites these lines: ${LINK}\n`,
  );
  const [finding] = growthOf("biome.json", "{}", off);
  assert.match(finding.message, /rename biome\.json to biome\.jsonc and update every reference/u);
  assert.deepEqual(growthOf("biome.jsonc", "{}", explained), []);
});

test("a move that the message rules out stays blocked", () => {
  const files = (content) => [{ path: "ruff.toml", content }];
  const { blockingFindings } = evaluatePolicyRatchets({
    files: files("[lint]"),
    changes: { baseFiles: files("[lint]\n"), files: files('[lint]\nignore = ["S603"]\n') },
  });
  assert.deepEqual(places(blockingFindings), ["ruff.toml:2"]);
});

const placesOf = (file, base, head) => places(growthOf(file, base, head));

const WIDER = {
  "a line to the rest of a file": [
    "a.js",
    "x();\n// eslint-disable-next-line no-eval\ny();\n",
    "/* eslint-disable no-eval */\nx();\ny();\n",
    1,
  ],
  "a line to a whole file for Biome": [
    "a.js",
    "x();\n// biome-ignore lint/style/noX: y\ny();\n",
    "// biome-ignore-all lint/style/noX: y\nx();\ny();\n",
    1,
  ],
  "a line to a whole file for ShellCheck": [
    "a.sh",
    `true\n${SPLIT_WORDS}\nls $a\n`,
    `${SPLIT_WORDS}\ntrue\nls $a\n`,
    1,
  ],
  "one file to every file": [
    "ruff.toml",
    '[lint.per-file-ignores]\n"a.py" = ["S603"]\n',
    '[lint.per-file-ignores]\n"**" = ["S603"]\n',
    2,
  ],
  "one file to a list in a Biome override": [
    "biome.json",
    '{ "overrides": [{ "includes": ["a.js"], "linter": { "enabled": false } }] }',
    '{ "overrides": [{ "includes": ["a.js", "b.js"], "linter": { "enabled": false } }] }',
    1,
  ],
  "one file to every C# file in an analyzer config": [
    ".editorconfig",
    "[Program.cs]\ndotnet_diagnostic.CA1822.severity = none\n",
    "[*.cs]\ndotnet_diagnostic.CA1822.severity = none\n",
    2,
  ],
  "one line of a workflow to all of it": [
    "zizmor.yml",
    "rules:\n  x:\n    ignore:\n      - a.yml:4\n",
    "rules:\n  x:\n    ignore:\n      - a.yml\n",
    4,
  ],
};
for (const [name, [file, narrow, wide, line]] of Object.entries(WIDER)) {
  test(`from ${name} blocks, and the way back passes`, () => {
    assert.deepEqual(placesOf(file, narrow, wide), [`${file}:${String(line)}`]);
    assert.deepEqual(placesOf(file, wide, narrow), []);
  });
}

test("a dropped file-wide suppression pays for one narrow suppression, not for two", () => {
  const head = `true\n${SPLIT_WORDS}\nls $a\n${SPLIT_WORDS}\nls $b\n`;
  assert.equal(placesOf("a.sh", `${SPLIT_WORDS}\ntrue\n`, head).length, 1);
});

const REASON = `# false-positive: a documented sample value: ${LINK}`;
test("a new entry cannot borrow the reason of the entries above it", () => {
  const base = `${REASON}\nfixtures.md:generic-api-key:1\n`;
  const entry = "src/prod.js:generic-api-key:9\n";
  const [finding] = growthOf(".gitleaksignore", base, `${base}${entry}`);
  assert.equal(finding.line, 3);
  assert.match(finding.message, /write its own "<category>: <why>: <link to the evidence>"/u);
  const own = `# false-positive: a public identifier: ${LINK}\n${entry}`;
  assert.deepEqual(growthOf(".gitleaksignore", base, `${base}${own}`), []);
  assert.deepEqual(growthOf(".gitleaksignore", base, `${base}${REASON}\n${entry}`), []);
});

test("a new rule cannot borrow the reason on its line", () => {
  const ignoring = (rules) => `[lint.per-file-ignores]\n"tests/**" = [${rules}] ${REASON}\n`;
  assert.deepEqual(placesOf("ruff.toml", ignoring('"S101"'), ignoring('"S101", "S105"')), [
    "ruff.toml:2",
  ]);
  assert.deepEqual(placesOf("ruff.toml", "[lint]\n", ignoring('"S101", "S105"')), []);
});

const hiddenIn = (section, reason = "") =>
  `${section}${reason}dotnet_diagnostic.CA2007.severity = none\n`;
const TESTS_ONLY = "[tests/**.cs]\n";
const WIDER_SECTIONS = {
  "a wider section": [".editorconfig", "[*.cs]\n", 2],
  "no section": [".globalconfig", "", 1],
};
for (const [name, [file, section, line]] of Object.entries(WIDER_SECTIONS)) {
  test(`a hidden .NET rule that gets ${name} is new, also under its old reason`, () => {
    const place = (withReason) => [`${file}:${String(withReason ? line + 1 : line)}`];
    assert.deepEqual(placesOf(file, hiddenIn(TESTS_ONLY), hiddenIn(section)), place(false));
    const [old, wider] = [TESTS_ONLY, section].map((lines) => hiddenIn(lines, `${REASON}\n`));
    const [finding, ...rest] = growthOf(file, old, wider);
    assert.deepEqual(rest, []);
    assert.deepEqual(places([finding]), place(true));
    assert.match(finding.message, /under a reason that was written for other entries/u);
    const own = `# outside-limit: the framework calls each of them: ${LINK}\n`;
    assert.deepEqual(growthOf(file, old, hiddenIn(section, own)), []);
  });
}

test("the shared .NET files add no suppression without a reason to a new repository", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const { components } = parse(read("distribution/sync-manifest.yml"));
  const files = [components.editorconfig, components["dotnet-analysis"]]
    .flatMap((component) => Object.entries(component.files))
    .map(([source, destination]) => ({ path: destination, content: read(source) }));
  const { blockingFindings } = evaluatePolicyRatchets({ files, changes: { baseFiles: [], files } });
  assert.deepEqual(places(blockingFindings.filter(({ rule }) => rule === RULE)), []);
});

const WORKFLOW_PATH = ".github/workflows/a.yml";
test("the message for a workflow leads to an entry that clears every rule", () => {
  const workflow = (comment) =>
    `on: push\njobs:\n  a:\n    timeout-minutes: 5\n    steps:\n      - uses: ./a${comment}\n`;
  const evaluate = (comment, config) => {
    const filesWith = (workflowComment, configText) => [
      { path: WORKFLOW_PATH, content: workflow(workflowComment) },
      { path: ".github/zizmor.yaml", content: configText },
    ];
    const files = filesWith(comment, config);
    const baseFiles = filesWith("", "rules:\n");
    return evaluatePolicyRatchets({ files, baseFiles, changes: { files, baseFiles } })
      .blockingFindings;
  };
  const findings = evaluate(" # zizmor: ignore[github-app]", "rules:\n");
  assert.deepEqual(
    new Set(findings.map(({ rule }) => rule)),
    new Set([RULE, "zero-workflow-comments"]),
  );
  const { message } = findings.find(({ rule }) => rule === RULE);
  assert.match(message, /put an entry for this one place in the config file of the tool/u);
  assert.doesNotMatch(message, /an entry in a config file instead/u);
  const entry = `rules:\n  github-app:\n    ignore:\n      ${REASON}\n      - a.yml:6\n`;
  assert.deepEqual(evaluate("", entry), []);
});

for (const file of ["settings.yml", WORKFLOW_PATH]) {
  test(`a Biome directive in ${file} needs a category and a reason`, () => {
    const evaluate = (...comment) => {
      const yaml = (...lines) => [...lines, "on: push", ""].join("\n");
      const files = [{ path: file, content: yaml(...comment) }];
      const baseFiles = [{ path: file, content: yaml() }];
      return evaluatePolicyRatchets({ files, baseFiles, changes: { files, baseFiles } })
        .blockingFindings;
    };
    for (const marker of ["biome-ignore", "biome-ignore-all"]) {
      const [finding, ...others] = evaluate(`# ${marker} format: because`);
      assert.deepEqual(others, []);
      assert.equal(finding?.rule, RULE);
      assert.match(finding.message, /write "<category>: <why>" on the same line/u);
      assert.match(finding.message, /an entry in a config file instead/u);
      assert.deepEqual(evaluate(`# ${marker} format: false-positive: an aligned table`), []);
    }
  });
}

for (const folder of ["fixtures", "testdata"]) {
  test(`only the literal-ban markers of a ${folder} folder are counted`, (t) => {
    const file = `scripts/${folder}/label.sh`;
    const marked = (name) => `seal "$SCAN_SEAL_PUBLIC_KEY" ${name} ${ALLOW_ALIAS} as before\n`;
    const base = { [file]: marked("a"), "scripts/moved.sh": marked("b") };
    const head = {
      [file]: `${marked("a")}${SPLIT_WORDS}\nls $a\n${marked("b")}${marked("c")}`,
      "scripts/moved.sh": "",
    };
    const rootDir = usePullRequest(t, { base, head });
    assert.deepEqual(places(check(rootDir).blocking), [`${file}:5`]);
    const explained = head[file].replace("c # literal", "c # false-positive: a sample # literal");
    commitFiles(rootDir, { [file]: explained });
    assert.deepEqual(places(check(rootDir).blocking), []);
  });
}

test("a new literal-ban marker blocks until it gives a category and a reason", () => {
  const withMarker = (reason) => `${ALLOW_ALIAS} ${reason}\nseal "$SCAN_SEAL_PUBLIC_KEY"\n`;
  const [finding, ...others] = growthOf("a.sh", "", withMarker("x"));
  assert.deepEqual(others, []);
  assert.match(finding.message, /^new literal-ban suppression of legacy-switch-alias without/u);
  assert.match(finding.message, /write "<category>: <why>" on the same line or/u);
  assert.deepEqual(growthOf("a.sh", "", withMarker("false-positive: the test prints it")), []);
  assert.deepEqual(growthOf("a.sh", "", "gh api repos/o/r/labels\n"), []);
  assert.deepEqual(growthOf("a.sh", withMarker("x"), withMarker("x")), []);
});

const HOME_IN_MESSAGE = {
  "a.sh": [`true\n${SPLIT_WORDS}`, /in a second comment on the same line or/u],
  "a.md": ["<!-- markdownlint-disable MD013 -->", /with no other words in the directive/u],
  "b.py": ["# pyright: basic", /<link to the evidence>" in the comment directly above it, not/u],
  "a.test.ts": [`// ${EXEMPT} x`, /<link to the evidence>" on the same line or in the comment/u],
  "a.py": ["x = 1  # noqa: E501", /on the same line or in the comment directly above/u],
  ".gitleaksignore": ["a.py:jwt:1", /" in the comment directly above it\./u],
};
for (const [file, [content, expected]] of Object.entries(HOME_IN_MESSAGE)) {
  test(`the message for ${file} names a place where the tool still reads the directive`, () => {
    const [finding] = growthOf(file, "", `${content}\n`);
    assert.match(finding.message, expected);
  });
}

const GENERATED = "// Code generated by hand. DO NOT EDIT.\n\npackage db\n";
const HEADER = { path: "db/query.go", content: GENERATED };
const messagesOf = (files, scan = {}) =>
  evaluatePolicyRatchets({
    files,
    baseFiles: [],
    changes: { files, baseFiles: [] },
    ...scan,
  }).blockingFindings.map(({ file, message }) => `${file}: ${message}`);

test("a generated-code header that no program writes blocks and says how to clear it", () => {
  const [message, ...others] = messagesOf([HEADER]);
  assert.deepEqual(others, []);
  assert.match(message, /^db\/query\.go: new generated-code header .+ delete the header/u);
  assert.match(message, /\/\/go:generate .+ same folder/u);
  assert.deepEqual(messagesOf([{ ...HEADER, content: "package db\n" }]), []);
});

test("a generated-code header passes when the repository holds the command that writes the file", () => {
  for (const generator of [
    { path: "db/doc.go", content: "package db\n\n//go:generate sqlc generate\n" },
    { path: "store.go", content: "package a\n\n//go:generate mockgen -destination=db/query.go\n" },
    {
      path: "api/doc.go",
      content: "package api\n\n//go:generate sqlc generate -o ../db/query.go\n",
    },
  ]) {
    assert.deepEqual(messagesOf([HEADER, generator]), [], generator.path);
  }
});

test("a generated-code header is not excused by a file that only names it", () => {
  for (const other of [
    { path: "api/doc.go", content: "package api\n\n//go:generate sqlc generate\n" },
    { path: "api/doc.go", content: "package api\n\n//go:generate mockgen -source=query.go\n" },
    { path: "Makefile", content: "run:\n\tgo run db/query.go\n" },
    { path: ".gitattributes", content: "db/query.go text\n" },
  ]) {
    assert.equal(messagesOf([HEADER, other]).length, 1, other.content);
  }
  const ownLine = { ...HEADER, content: `${GENERATED}\n//go:generate true\n` };
  assert.equal(messagesOf([ownLine]).length, 1);
});

test("a generated-code header hides the file from inside a block comment too", () => {
  const content = "/*\n// Code generated by hand. DO NOT EDIT.\n*/\npackage db\n";
  assert.equal(messagesOf([{ path: "db/query.go", content }]).length, 1);
});

test("an edited file that a program writes does not pay for a header written by hand", () => {
  const generator = { path: "db/doc.go", content: "package db\n\n//go:generate sqlc generate\n" };
  const edited = { ...HEADER, content: `${GENERATED}\nvar a = 1\n` };
  const manual = { path: "app/manual.go", content: GENERATED };
  const { blockingFindings } = evaluatePolicyRatchets({
    files: [generator, edited, manual],
    baseFiles: [generator, HEADER],
    changes: { files: [edited, manual], baseFiles: [HEADER] },
  });
  assert.deepEqual(
    blockingFindings.map(({ file }) => file),
    ["app/manual.go"],
  );
});

test("a generated-code header is left to the full scan when only staged files are read", () => {
  assert.deepEqual(messagesOf([HEADER], { repositoryFiles: [] }), []);
});

test("a generated-code text below the package clause hides nothing and passes", () => {
  const content = "package db\n\n// Code generated by hand. DO NOT EDIT.\n";
  assert.deepEqual(messagesOf([{ path: "db/query.go", content }]), []);
});
