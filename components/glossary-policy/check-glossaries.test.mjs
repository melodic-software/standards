import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { CHECK_ID, checkRepository, main, PREFLIGHT_SCHEMA_VERSION } from "./check-glossaries.mjs";
import {
  DEFAULT_POLICY_PATH,
  loadConfig,
  parseDddConventionOverrides,
  validatePolicyOverride,
} from "./lib/config.mjs";
import { extractHeadings, extractRelativeLinks, maskIgnoredMarkdown } from "./lib/markdown.mjs";
import { validateGlossaries as validateFiles } from "./lib/validate.mjs";
import { makeTempWorkspace, useRenamedFixture } from "./test-workspace.mjs";

const COMPONENT_DIR = import.meta.dirname;
const REPO_ROOT = path.resolve(COMPONENT_DIR, "../..");
const FIXTURES_DIR = path.join(COMPONENT_DIR, "fixtures");
const BASE_CONFIG = JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8"));

function validateGlossaries({ files, config }) {
  const target = "GLOSSARY-MAP.md" in files ? "GLOSSARY-MAP.md" : "GLOSSARY.md";
  return validateFiles({ config, files: { "README.md": `[Glossary](${target})\n`, ...files } });
}

function captureIo(stdinText = "") {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdin: Readable.from([stdinText]),
      stdout: {
        write: (chunk) => {
          stdout += chunk;
        },
      },
      stderr: {
        write: (chunk) => {
          stderr += chunk;
        },
      },
    },
    read: () => ({ stdout, stderr }),
  };
}

test("valid fixtures and live standards automation-glossary pass with zero findings", async () => {
  const single = await checkRepository({ repoRoot: path.join(FIXTURES_DIR, "good/single") });
  assert.deepEqual(single.findings, []);
  assert.equal(single.stats.glossaryCount, 1);
  assert.equal(single.stats.termCount, 2);

  const multi = await checkRepository({ repoRoot: path.join(FIXTURES_DIR, "good/multi") });
  assert.deepEqual(multi.findings, []);
  assert.equal(multi.stats.glossaryCount, 3);
  assert.equal(multi.stats.hasMap, true);
  assert.equal(multi.stats.sharedTermCount, 1);

  const live = await checkRepository({ repoRoot: REPO_ROOT });
  assert.deepEqual(live.findings, []);
  assert.equal(live.stats.glossaryCount, 2);
  assert.equal(live.stats.canonicalGlossaryCount, 1);
  assert.equal(live.stats.additionalGlossaryCount, 1);
  assert.ok(live.stats.termCount >= 16);
});

test("fenced code blocks are not read", () => {
  const result = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## Valid Term",
        "",
        "Real definition.",
        "",
        "```markdown",
        "**Not A Term**: ignored inside code fence.",
        "_Avoid_: ignored inside code fence.",
        "| Say | Means here |",
        "| --- | --- |",
        "| Foo | Bar |",
        "```",
        "",
        "## Named readers",
        "",
        "- **Review bot**: reads this glossary in CI.",
      ].join("\n"),
    },
  });
  assert.deepEqual(result.findings, []);
  assert.equal(result.stats.termCount, 1);
});

test("a heading keeps literal underscores and loses its emphasis delimiters", () => {
  const texts = extractHeadings("## foo_bar\n## _italic_ and __bold__\n## `_private_field`\n");
  assert.deepEqual(
    texts.map((heading) => heading.text),
    ["foo_bar", "italic and bold", "_private_field"],
  );
});

test("reference-style Markdown links are read in GLOSSARY-MAP.md", () => {
  const refMap = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY-MAP.md": [
        "# Glossary map",
        "",
        "## Contexts",
        "",
        "- [Shipping][ref]",
        "- [Catalog][]",
        "",
        "## Relationships",
        "",
        "- **Item** differs between [Shipping][ref] and [Catalog].",
        "",
        "[ref]: ./shipping/GLOSSARY.md",
        "[Catalog]: ./catalog/GLOSSARY.md",
      ].join("\n"),
      "shipping/GLOSSARY.md": "# Shipping\n\n## Item\n\nPackaged unit.\n",
      "catalog/GLOSSARY.md": "# Catalog\n\n## Item\n\nProduct listing.\n",
    },
  });
  assert.deepEqual(refMap.findings, []);
  assert.equal(refMap.stats.hasMap, true);
  assert.equal(refMap.stats.sharedTermCount, 1);

  const balancedParens = extractRelativeLinks("See [spec](docs/spec(v2).md#definition).\n");
  assert.deepEqual(
    balancedParens.map((link) => link.target),
    ["docs/spec(v2).md#definition"],
  );
});

test("bad fixtures detect empty, format, lowercase, missing-map, and map violations", async (t) => {
  const empty = await checkRepository({ repoRoot: path.join(FIXTURES_DIR, "bad/empty") });
  assert.deepEqual(
    empty.findings.map((f) => f.rule),
    ["empty-glossary"],
  );

  const format = await checkRepository({
    repoRoot: useRenamedFixture(t, path.join(FIXTURES_DIR, "bad/format-violations"), "GLOSSARY.md"),
  });
  const formatRules = new Set(format.findings.map((f) => f.rule));
  for (const expected of [
    "emphasis-avoid-marker",
    "duplicate-term-in-file",
    "bold-term-definition",
    "table-term-definition",
  ]) {
    assert.ok(formatRules.has(expected), `expected ${expected} in ${[...formatRules].join(", ")}`);
  }

  const lower = await checkRepository({ repoRoot: path.join(FIXTURES_DIR, "bad/lowercase") });
  assert.deepEqual(
    lower.findings.map((f) => f.rule),
    ["misnamed-glossary-file"],
  );

  const noMap = await checkRepository({ repoRoot: path.join(FIXTURES_DIR, "bad/multi-no-map") });
  assert.deepEqual(
    noMap.findings.map((f) => f.rule),
    ["missing-glossary-map", "unreferenced-term", "unreferenced-term"],
  );

  const mapBad = await checkRepository({
    repoRoot: useRenamedFixture(
      t,
      path.join(FIXTURES_DIR, "bad/map-violations"),
      "GLOSSARY-MAP.md",
    ),
  });
  const mapRules = new Set(mapBad.findings.map((f) => f.rule));
  for (const expected of ["undocumented-shared-term", "unmapped-glossary"]) {
    assert.ok(mapRules.has(expected), `expected ${expected} in ${[...mapRules].join(", ")}`);
  }
});

test("pure validator catches emphasized Avoid variants, bullet bold defs, and map edge cases", () => {
  const emphasisAndBullets = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": "# Glossary\n\n- **Widget**: bullet bold def.\n\n**Avoid:** gadget.\n",
    },
  });
  const rules = new Set(emphasisAndBullets.findings.map((f) => f.rule));
  assert.ok(rules.has("empty-glossary"));
  assert.ok(rules.has("bold-term-definition"));
  assert.ok(rules.has("emphasis-avoid-marker"));

  const mapEdges = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY-MAP.md": [
        "# Map",
        "",
        "## Contexts",
        "",
        "- [Notes](docs/notes.md)",
        "- [Billing](billing/GLOSSARY.md)",
        "- [Auth](auth/GLOSSARY.md#account)",
      ].join("\n"),
      "docs/notes.md": "# Notes\n",
      "billing/GLOSSARY.md": "# Billing\n\n## Account\n\nBilling account.\n",
      "auth/GLOSSARY.md": "# Auth\n\n## Account\n\nAuth account.\n",
      "docs/glossary-map.md": "# Lowercase map\n",
    },
  });
  const mapEdgeRules = new Set(mapEdges.findings.map((f) => f.rule));
  assert.ok(mapEdgeRules.has("map-non-glossary-link"));
  assert.ok(mapEdgeRules.has("missing-relationships-section"));
  assert.ok(mapEdgeRules.has("undocumented-shared-term"));
  assert.ok(mapEdgeRules.has("misnamed-glossary-file"));

  const missingAdditional = validateGlossaries({
    config: { ...BASE_CONFIG, additionalGlossaryPaths: ["docs/missing-glossary.md"] },
    files: { "README.md": "# Demo\n" },
  });
  assert.deepEqual(
    missingAdditional.findings.map((f) => f.rule),
    ["missing-additional-glossary"],
  );
});

test("a glossary, a map and their total may have any size", () => {
  const long = "word ".repeat(100_000);
  const { findings } = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY-MAP.md": `# Map\n\n${long}\n\n## Contexts\n\n- [Root](GLOSSARY.md)\n`,
      "GLOSSARY.md": `# Glossary\n\n## Ledger\n\n${long}\n`,
    },
  });
  assert.deepEqual(findings, []);
});

test("schema and config loader agree on the default policy and on unknown keys", () => {
  const schema = JSON.parse(readFileSync(path.join(COMPONENT_DIR, "policy.schema.json"), "utf8"));
  const validate = new Ajv2020().compile(schema);
  assert.equal(validate(BASE_CONFIG), true);
  assert.doesNotThrow(() => validatePolicyOverride(BASE_CONFIG, "base", { requireAll: true }));
  assert.equal(validate({ unknownFlag: true }), false);
  const { avoidPrefix: _removed, ...incomplete } = BASE_CONFIG;
  assert.throws(
    () => validatePolicyOverride(incomplete, "base", { requireAll: true }),
    /missing required policy key "avoidPrefix"/,
  );
});

test("config loader cascades domain-driven-design.yaml, .github/glossary-policy.json, and --config while rejecting traversal", async () => {
  assert.throws(
    () => validatePolicyOverride({ glossaryFileName: "../GLOSSARY.md" }, "test"),
    /single filename/,
  );
  assert.throws(
    () => validatePolicyOverride({ glossaryFileName: "docs/GLOSSARY.md" }, "test"),
    /single filename/,
  );
  assert.throws(
    () => validatePolicyOverride({ additionalGlossaryPaths: ["../secret.md"] }, "test"),
    /must not contain/,
  );
  assert.throws(
    () => validatePolicyOverride({ additionalGlossaryPaths: ["/etc/passwd"] }, "test"),
    /repo-relative POSIX path/,
  );
  assert.throws(() => validatePolicyOverride({ unknownFlag: true }, "test"), /unknown policy key/);
  assert.throws(
    () => parseDddConventionOverrides("glossary_file: ../escape.md\n"),
    /must not contain/,
  );

  const memFiles = new Map([
    [DEFAULT_POLICY_PATH, readFileSync(DEFAULT_POLICY_PATH, "utf8")],
    [
      "/virtual/repo/docs/conventions/domain-driven-design.yaml",
      "glossary_file: docs/terms.md\nglossary_map_file: docs/TERMS-MAP.md # inline comment\n",
    ],
    [
      "/virtual/repo/.github/glossary-policy.json",
      JSON.stringify({ avoidPrefix: "Not:", additionalGlossaryPaths: ["extra/glossary.md"] }),
    ],
    ["/virtual/override.json", JSON.stringify({ avoidPrefix: "Never:" })],
  ]);

  const loaded = await loadConfig({
    repoRoot: "/virtual/repo",
    configPath: "/virtual/override.json",
    readFile: async (absPath) => memFiles.get(absPath) ?? null,
  });
  assert.equal(loaded.avoidPrefix, "Never:");
  assert.equal(loaded.glossaryMapPath, "docs/TERMS-MAP.md");
  assert.equal(loaded.glossaryMapFileName, "TERMS-MAP.md");
  assert.deepEqual(loaded.additionalGlossaryPaths, ["docs/terms.md", "extra/glossary.md"]);

  const overrideMapDir = makeTempWorkspace({
    "orders.txt": "Link each listing to a consignment.\n",
    "docs/conventions/domain-driven-design.yaml": "glossary_map_file: docs/OLD-MAP.md\n",
    ".github/glossary-policy.json": JSON.stringify({ glossaryMapFileName: "NEW-MAP.md" }),
    "README.md": "[Glossary](NEW-MAP.md)\n",
    "NEW-MAP.md": [
      "# Glossary map",
      "",
      "## Contexts",
      "",
      "- [Shipping](shipping/GLOSSARY.md)",
      "- [Catalog](catalog/GLOSSARY.md)",
    ].join("\n"),
    "shipping/GLOSSARY.md": "# Shipping\n\n## Consignment\n\nBatch of parcels.\n",
    "catalog/GLOSSARY.md": "# Catalog\n\n## Listing\n\nSellable product entry.\n",
  });
  try {
    const result = await checkRepository({ repoRoot: overrideMapDir });
    assert.deepEqual(result.findings, []);
    assert.equal(result.stats.hasMap, true);
    assert.equal(result.config.glossaryMapPath, null);
    assert.equal(result.config.glossaryMapFileName, "NEW-MAP.md");
  } finally {
    rmSync(overrideMapDir, { recursive: true, force: true });
  }
});

test("CLI supports --json, --format preflight, --files-stdin scoping, remediation verification, and fails closed", async () => {
  const dir = makeTempWorkspace({
    "README.md": "[Glossary](GLOSSARY.md)\n",
    "GLOSSARY.md": "# Glossary\n\n## Order\n\nA purchase.\n\n_Avoid_: cart.\n",
    "src/app.mjs": "export const order = 1;\n",
  });
  try {
    const jsonIo = captureIo();
    assert.equal(await main(["--repo", dir, "--json"], jsonIo.io), 1);
    const jsonPayload = JSON.parse(jsonIo.read().stdout);
    assert.equal(jsonPayload.ok, false);
    assert.equal(jsonPayload.findings.length, 1);

    const preflightIo = captureIo("GLOSSARY.md\n");
    assert.equal(
      await main(["--repo", dir, "--format", "preflight", "--files-stdin"], preflightIo.io),
      1,
    );
    const preflightPayload = JSON.parse(preflightIo.read().stdout);
    assert.equal(preflightPayload.schemaVersion, PREFLIGHT_SCHEMA_VERSION);
    assert.ok(
      preflightPayload.diagnostics.every(
        (d) =>
          d.checkId === CHECK_ID &&
          d.severity === "error" &&
          typeof d.remediation === "string" &&
          d.remediation.length > 0,
      ),
    );

    const unrelatedIo = captureIo("src/app.mjs\n");
    assert.equal(
      await main(["--repo", dir, "--format", "preflight", "--files-stdin"], unrelatedIo.io),
      0,
    );
    assert.deepEqual(JSON.parse(unrelatedIo.read().stdout).diagnostics, []);

    writeFileSync(
      path.join(dir, "GLOSSARY.md"),
      "# Glossary\n\n## Order\n\nA purchase.\n\nAvoid: cart.\n",
      "utf8",
    );
    const fixedIo = captureIo();
    assert.equal(await main(["--repo", dir], fixedIo.io), 0, fixedIo.read().stderr);
    assert.match(fixedIo.read().stdout, /0 findings/);

    const badFormatIo = captureIo();
    assert.equal(await main(["--repo", dir, "--format", "xml"], badFormatIo.io), 2);

    const escapeStdinIo = captureIo("../outside.md\n");
    assert.equal(await main(["--repo", dir, "--files-stdin"], escapeStdinIo.io), 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HTML comments are masked without corrupting line numbers or masking inside code", () => {
  const cleanGlossary = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "<!-- ## Commented Term -->",
        "<!--",
        "## Valid Term",
        "**Not A Term**: ignored inside multiline comment.",
        "_Avoid_: ignored inside multiline comment.",
        "| Term | Meaning |",
        "| --- | --- |",
        "| Foo | Bar |",
        "```markdown",
        "## Unclosed fence inside comment",
        "-->",
        "",
        "## Valid Term",
        "",
        "Inline multiline <!--",
        "continued inline comment",
        "--> ## Not a heading after inline comment",
        "",
        "```html",
        "<!-- unclosed comment inside fenced code block",
        "```",
        "",
        "## Second Term",
        "",
        "Still parsed after fenced code block containing unclosed HTML comment.",
      ].join("\n"),
    },
  });
  assert.deepEqual(cleanGlossary.findings, []);
  assert.equal(cleanGlossary.stats.termCount, 2);

  const linesOf = (...lines) =>
    extractRelativeLinks(lines.join("\n")).map(({ target, line }) => [target, line]);
  assert.deepEqual(linesOf("<!--", "[a](a.md)", "", "-->", "", "See [b](b.md)."), [["b.md", 6]]);
  assert.deepEqual(
    linesOf(
      "See [a](a.md) <!-- [hidden](b.md) --> and [c](c.md).",
      "",
      "Empty comments <!--> and <!---> keep [d](d.md) active.",
      "",
      "Wrap comments in `<!--` and `-->`, or `` `<!--` ``, or ```<!--```, not [e](e.md).",
      "",
      "Backticks inside comments <!-- `unclosed --> do not hide [f](f.md).",
    ),
    [
      ["a.md", 1],
      ["c.md", 1],
      ["d.md", 3],
      ["e.md", 5],
      ["f.md", 7],
    ],
  );
  assert.deepEqual(
    linesOf(
      "    <!-- unmatched in indented code",
      "",
      "Code `starts",
      "continued <!--",
      "ends` then [g](g.md).",
    ),
    [["g.md", 5]],
  );

  const masked = maskIgnoredMarkdown("line1\n<!--\nline3\n-->\nline5");
  assert.equal(masked.length, 5);
  assert.equal(masked[0], "line1");
  assert.equal(masked[4], "line5");

  const unclosedInlineOpener = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## Alpha",
        "",
        "Open with <!-- in prose.",
        "",
        "## Beta",
        "",
        "Inline <!-- before heading",
        "## Gamma",
      ].join("\n"),
    },
  });
  assert.equal(unclosedInlineOpener.stats.termCount, 3);
  assert.deepEqual(unclosedInlineOpener.findings, []);

  const indentedCodeAndMultilineSpan = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## Alpha",
        "",
        "    <!-- unmatched comment inside indented code block",
        "",
        "## Beta",
        "",
        "Code `starts",
        "continued <!--",
        "ends`.",
        "",
        "## Gamma",
        "",
        "Still parsed after multiline inline code span.",
      ].join("\n"),
    },
  });
  assert.equal(indentedCodeAndMultilineSpan.stats.termCount, 3);
  assert.deepEqual(indentedCodeAndMultilineSpan.findings, []);

  const nestedListContinuations = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY-MAP.md": [
        "# Glossary map",
        "",
        "## Contexts",
        "",
        "- Group A",
        "",
        "  Indented description paragraph.",
        "",
        "    - [Alpha](alpha/GLOSSARY.md)",
        "",
        "- Group B",
        "",
        "  ```text",
        "  indented fence inside list item",
        "  ```",
        "",
        "    - [Beta](beta/GLOSSARY.md)",
        "",
        "- Group C",
        "",
        "  <!-- indented comment inside list item -->",
        "",
        "    - [Gamma](gamma/GLOSSARY.md)",
      ].join("\n"),
      "alpha/GLOSSARY.md": "# Alpha\n\n## Account\n\nAlpha account.\n",
      "beta/GLOSSARY.md": "# Beta\n\n## Invoice\n\nBeta invoice.\n",
      "gamma/GLOSSARY.md": "# Gamma\n\n## Ledger\n\nGamma ledger.\n",
    },
  });
  assert.deepEqual(nestedListContinuations.findings, []);
  assert.equal(nestedListContinuations.stats.glossaryCount, 3);
});

test("only ATX headings are read, outside of front matter, code and comments", () => {
  const document = [
    "---",
    "# Front matter comment",
    "title: Front matter",
    "---",
    "",
    "    ## Indented code",
    "",
    "```markdown",
    "## Fenced",
    "```",
    "",
    "<!--",
    "## Commented",
    "-->",
    "",
    "##<!-- note --> Not ATX",
    "",
    "## ATX Heading ##",
    "",
    "Setext",
    "======",
  ].join("\n");
  assert.deepEqual(extractHeadings(document), [{ level: 2, text: "ATX Heading", line: 18 }]);

  const boldDefBeforeDashSeparator = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## Account",
        "",
        "Valid ATX term.",
        "",
        "**Order**: A purchase.",
        "---",
      ].join("\n"),
    },
  });
  assert.deepEqual(
    boldDefBeforeDashSeparator.findings.map((f) => ({ rule: f.rule, line: f.line })),
    [{ rule: "bold-term-definition", line: 7 }],
  );
  assert.equal(boldDefBeforeDashSeparator.stats.termCount, 1);

  const setextOnlyGlossary = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": ["Glossary", "========", "", "Order", "-----", "", "A purchase order."].join(
        "\n",
      ),
    },
  });
  assert.deepEqual(
    setextOnlyGlossary.findings.map((f) => f.rule),
    ["empty-glossary"],
  );
  assert.equal(setextOnlyGlossary.stats.termCount, 0);
});

test("inline HTML comments keep the boundaries of links", () => {
  assert.deepEqual(extractRelativeLinks("[label]<!-- note -->(missing.md)"), []);
  assert.deepEqual(
    extractRelativeLinks("[ref]<!-- note -->[target]\n\n[target]: docs/spec.md").map(
      (l) => l.label,
    ),
    ["target"],
  );
});

test("Type 1 HTML blocks (<pre>, <script>, <style>) span blank lines and end immediately on closing tags", () => {
  const type1Doc =
    "<pre>\n\n## Phantom\n</pre>\n## Title\n\n" +
    "<script>\n\n## Ghost Script\n</script>\n## After Script\n\n" +
    "<style>\n\n## Ghost Style\n\n</style>\n## After Style\n\n" +
    "<pre>single-line</pre>\n## After Single Line\n";
  assert.deepEqual(
    extractHeadings(type1Doc).map((heading) => heading.text),
    ["Title", "After Script", "After Style", "After Single Line"],
  );
  assert.deepEqual(
    extractHeadings("<div>\n<pre>\n\n## Term\n\n</pre>\n</div>\n").map((heading) => heading.text),
    ["Term"],
  );
});

test("multiword unreferenced-term matching respects code boundaries, soft wraps, and punctuated terms", async () => {
  const dir = makeTempWorkspace({
    "README.md": [
      "[Glossary](GLOSSARY.md)",
      "",
      "Start a wrapped",
      "prose term in Markdown.",
      "",
      "Use Ports & adapters and Service level (SLA) for boundary contracts.",
      "",
      `Padded${" ".repeat(4000)}`,
      `${" ".repeat(4000)}`,
      "Split across",
      "",
      "blank lines does not match.",
    ].join("\n"),
    "GLOSSARY.md": [
      "# Glossary",
      "",
      "## Play session",
      "",
      "One sitting of one player.",
      "",
      "## Game rule",
      "",
      "A tunable match rule.",
      "",
      "## Wrapped prose term",
      "",
      "A multiword term split by a Markdown soft line break.",
      "",
      "## Comment phrase",
      "",
      "A multiword term wrapped across consecutive code comment lines.",
      "",
      "## Ports & adapters",
      "",
      "Architecture separating core logic from external edges.",
      "",
      "## Service level (SLA)",
      "",
      "Agreed uptime commitment.",
      "",
      "## Across blank",
      "",
      "Should not match across a blank line.",
    ].join("\n"),
    "src/room.ts": [
      "// Describes a comment",
      "// phrase wrapped across comment lines.",
      "export function run(session: string, passed: boolean) {",
      "  this.#play(session, passed);",
      "  return play(sessionOn(session));",
      "}",
      'export const setKept = "game.rule-set-kept";',
    ].join("\n"),
  });
  try {
    const result = await checkRepository({ repoRoot: dir });
    assert.deepEqual(
      result.findings.map(({ rule, file, line }) => ({ rule, file, line })),
      [
        { rule: "unreferenced-term", file: "GLOSSARY.md", line: 3 },
        { rule: "unreferenced-term", file: "GLOSSARY.md", line: 27 },
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
