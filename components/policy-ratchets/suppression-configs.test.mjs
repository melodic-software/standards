import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { CONFIG_REASON, summarizeConfig as config, LINK } from "./suppression-summaries.mjs";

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

test("a project file counts each warning that no longer fails the build", () => {
  assert.deepEqual(
    config(
      "src/App.csproj",
      "<WarningsNotAsErrors>$(WarningsNotAsErrors);S107;S3776</WarningsNotAsErrors>",
      `<!-- ${CONFIG_REASON} -->`,
      "<warningsnotaserrors>CS0618</warningsnotaserrors>",
      "<WarningsAsErrors>S107</WarningsAsErrors>",
    ),
    [
      "1 WarningsNotAsErrors S107",
      "1 WarningsNotAsErrors S3776",
      "3 WarningsNotAsErrors CS0618 explained",
    ],
  );
});

test("the warnings that the shared .NET settings leave as warnings do not count", () => {
  const file = "Directory.Build.props";
  const shared = readFileSync(new URL(`../dotnet-analysis/${file}`, import.meta.url), "utf8");
  assert.match(shared, /<WarningsNotAsErrors>/u);
  assert.deepEqual(config(`eng/dotnet-analysis/${file}`, shared), []);
  assert.deepEqual(config(file, "<WarningsNotAsErrors>S107</WarningsNotAsErrors>", shared), [
    "1 WarningsNotAsErrors S107",
  ]);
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

test("a TOML key or table of any length is read", () => {
  const longName = "a.".repeat(200_000);
  assert.deepEqual(config("ruff.toml", `${longName}b = 1`, `[${longName}b]`), []);
});
