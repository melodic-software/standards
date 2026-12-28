import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import { CHECK_ID, checkRepository, main, PREFLIGHT_SCHEMA_VERSION } from "./check-glossaries.mjs";
import {
  DEFAULT_POLICY_PATH,
  loadConfig,
  parseDddConventionOverrides,
  validatePolicyOverride,
} from "./lib/config.mjs";
import {
  extractHeadings,
  extractRelativeLinks,
  githubHeadingSlug,
  maskIgnoredMarkdown,
} from "./lib/markdown.mjs";
import { validateGlossaries } from "./lib/validate.mjs";
import { makeBrokenLinkFixture, makeTempWorkspace } from "./test-workspace.mjs";

const COMPONENT_DIR = import.meta.dirname;
const REPO_ROOT = path.resolve(COMPONENT_DIR, "../..");
const FIXTURES_DIR = path.join(COMPONENT_DIR, "fixtures");
const BASE_CONFIG = JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8"));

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

test("an unreferenced term fails at its heading until a whole word or identifier uses it", async (t) => {
  const glossary = readFileSync(path.join(FIXTURES_DIR, "bad/unreferenced/GLOSSARY.md"), "utf8");
  const dir = makeTempWorkspace({ "GLOSSARY.md": glossary });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "billing.js");
  for (const text of ["", "pledger", "ledgers"]) {
    writeFileSync(source, text);
    const output = captureIo();
    assert.equal(await main(["--repo", dir, "--json"], output.io), 1, text);
    const { findings, stats } = JSON.parse(output.read().stdout);
    assert.equal(stats.findingCount, 1);
    assert.deepEqual(
      findings.map(({ rule, file, line }) => ({ rule, file, line })),
      [{ rule: "unreferenced-term", file: "GLOSSARY.md", line: 3 }],
    );
    assert.match(findings[0].message, /Ledger/u);
  }
  for (const text of ["the ledger.", "getLedgerId", "LedgerEntry", "get_ledger_id"]) {
    writeFileSync(source, text);
    assert.deepEqual((await checkRepository({ repoRoot: dir })).findings, [], text);
  }
});

test("fenced code blocks and GitHub heading slugs are handled accurately", () => {
  assert.equal(githubHeadingSlug("Hello, World!"), "hello-world");
  assert.equal(githubHeadingSlug("Foo - Bar & `Baz`"), "foo---bar--baz");

  const result = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## Valid Term",
        "",
        "Real definition linking to [itself](#valid-term).",
        "",
        "```markdown",
        "**Not A Term**: ignored inside code fence.",
        "_Avoid_: ignored inside code fence.",
        "| Say | Means here |",
        "| --- | --- |",
        "| Foo | Bar |",
        "[broken](does/not/exist.md#nope)",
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

test("literal underscores in headings are preserved while emphasis delimiters are stripped", () => {
  assert.equal(githubHeadingSlug("foo_bar"), "foo_bar");
  assert.equal(githubHeadingSlug("_italic_ and __bold__"), "italic-and-bold");
  assert.equal(githubHeadingSlug("`_private_field`"), "_private_field");

  const validUnderscore = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## foo_bar",
        "",
        "Snake-case identifier distinct from [foobar](#foobar) and [self](#foo_bar).",
        "",
        "## foobar",
        "",
        "Separate term with no underscore.",
      ].join("\n"),
    },
  });
  assert.deepEqual(validUnderscore.findings, []);
  assert.equal(validUnderscore.stats.termCount, 2);

  const badAnchor = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## foo_bar",
        "",
        "Links to wrong slug [term](#foobar).",
      ].join("\n"),
    },
  });
  assert.deepEqual(
    badAnchor.findings.map((f) => f.rule),
    ["broken-link-anchor"],
  );
});

test("reference-style Markdown links are resolved in glossaries and GLOSSARY-MAP.md", () => {
  const brokenRef = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## Consignment",
        "",
        "See [definition][target], [collapsed][], and [shortcut].",
        "",
        "[target]: missing.md#term",
        "[collapsed]: docs/spec.md#missing-heading",
        "[shortcut]: docs/spec.md#real-heading",
      ].join("\n"),
      "docs/spec.md": "# Spec\n\n## Real Heading\n\nDetails.\n",
    },
  });
  assert.deepEqual(
    brokenRef.findings.map((f) => f.rule),
    ["broken-link-anchor", "broken-relative-link"],
  );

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

  const balancedParens = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": "# Glossary\n\n## Specification\n\nSee [spec](docs/spec(v2).md#definition).\n",
      "docs/spec(v2).md": "# Spec v2\n\n## Definition\n\nFormal details.\n",
    },
  });
  assert.deepEqual(balancedParens.findings, []);

  const balancedParensBadAnchor = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": "# Glossary\n\n## Specification\n\nSee [spec](docs/spec(v2).md#missing).\n",
      "docs/spec(v2).md": "# Spec v2\n\n## Definition\n\nFormal details.\n",
    },
  });
  assert.deepEqual(
    balancedParensBadAnchor.findings.map((f) => f.rule),
    ["broken-link-anchor"],
  );
});

test("bad fixtures detect empty, format, lowercase, missing-map, and map violations", async (t) => {
  const empty = await checkRepository({ repoRoot: path.join(FIXTURES_DIR, "bad/empty") });
  assert.deepEqual(
    empty.findings.map((f) => f.rule),
    ["empty-glossary"],
  );

  const format = await checkRepository({
    repoRoot: makeBrokenLinkFixture(
      t,
      path.join(FIXTURES_DIR, "bad/format-violations"),
      "GLOSSARY.md",
    ),
  });
  const formatRules = new Set(format.findings.map((f) => f.rule));
  for (const expected of [
    "broken-relative-link",
    "broken-link-anchor",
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
    repoRoot: makeBrokenLinkFixture(
      t,
      path.join(FIXTURES_DIR, "bad/map-violations"),
      "GLOSSARY-MAP.md",
    ),
  });
  const mapRules = new Set(mapBad.findings.map((f) => f.rule));
  for (const expected of [
    "broken-relative-link",
    "undocumented-shared-term",
    "unmapped-glossary",
  ]) {
    assert.ok(mapRules.has(expected), `expected ${expected} in ${[...mapRules].join(", ")}`);
  }
});

test("pure validator catches byte budget, emphasized Avoid variants, bullet bold defs, map edge cases, and anchors", () => {
  const oversized = validateGlossaries({
    config: { ...BASE_CONFIG, maxBytes: 40 },
    files: {
      "GLOSSARY.md":
        "# Glossary\n\n## Ledger\n\nThis definition deliberately exceeds forty bytes.\n",
    },
  });
  assert.equal(oversized.findings[0].rule, "glossary-max-bytes");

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
        "- [Billing](billing/GLOSSARY.md#missing-anchor)",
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
  assert.ok(mapEdgeRules.has("broken-link-anchor"));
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
      JSON.stringify({ maxBytes: 4096, additionalGlossaryPaths: ["extra/glossary.md"] }),
    ],
    ["/virtual/override.json", JSON.stringify({ maxBytes: 2048 })],
  ]);

  const loaded = await loadConfig({
    repoRoot: "/virtual/repo",
    configPath: "/virtual/override.json",
    readFile: async (absPath) => memFiles.get(absPath) ?? null,
  });
  assert.equal(loaded.maxBytes, 2048);
  assert.equal(loaded.glossaryMapPath, "docs/TERMS-MAP.md");
  assert.equal(loaded.glossaryMapFileName, "TERMS-MAP.md");
  assert.deepEqual(loaded.additionalGlossaryPaths, ["docs/terms.md", "extra/glossary.md"]);

  const overrideMapDir = makeTempWorkspace({
    "orders.txt": "Link each listing to a consignment.\n",
    "docs/conventions/domain-driven-design.yaml": "glossary_map_file: docs/OLD-MAP.md\n",
    ".github/glossary-policy.json": JSON.stringify({ glossaryMapFileName: "NEW-MAP.md" }),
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
    "GLOSSARY.md":
      "# Glossary\n\n## Order\n\nSee [spec](docs/spec.md#old-heading).\n\n_Avoid_: cart.\n",
    "docs/spec.md": "# Spec\n\n## Current Heading\n\nOrder details.\n",
    "src/app.mjs": "export const value = 1;\n",
  });
  try {
    const jsonIo = captureIo();
    assert.equal(await main(["--repo", dir, "--json"], jsonIo.io), 1);
    const jsonPayload = JSON.parse(jsonIo.read().stdout);
    assert.equal(jsonPayload.ok, false);
    assert.equal(jsonPayload.findings.length, 2);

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

    const linkedDocIo = captureIo("docs/spec.md\n");
    assert.equal(
      await main(["--repo", dir, "--format", "preflight", "--files-stdin"], linkedDocIo.io),
      1,
    );
    const linkedPayload = JSON.parse(linkedDocIo.read().stdout);
    assert.deepEqual(
      linkedPayload.diagnostics.map((d) => d.rule),
      ["broken-link-anchor"],
    );

    const unrelatedIo = captureIo("src/app.mjs\n");
    assert.equal(
      await main(["--repo", dir, "--format", "preflight", "--files-stdin"], unrelatedIo.io),
      0,
    );
    assert.deepEqual(JSON.parse(unrelatedIo.read().stdout).diagnostics, []);

    writeFileSync(
      path.join(dir, "GLOSSARY.md"),
      "# Glossary\n\n## Order\n\nSee [spec](docs/spec.md#current-heading).\n\nAvoid: cart.\n",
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
        "<!-- [broken](missing.md) -->",
        "<!--",
        "## Valid Term",
        "**Not A Term**: ignored inside multiline comment.",
        "_Avoid_: ignored inside multiline comment.",
        "| Term | Meaning |",
        "| --- | --- |",
        "| Foo | Bar |",
        "[broken](missing.md#anchor)",
        "```markdown",
        "## Unclosed fence inside comment",
        "-->",
        "",
        "## Valid Term",
        "",
        "See [spec](docs/spec.md#definition) <!-- [hidden](missing.md) --> and [end](docs/spec.md#overview).",
        "",
        "Inline multiline <!--",
        "continued inline comment [ignored](missing.md)",
        "--> ## Not a heading after inline comment",
        "",
        "Empty HTML5 comments <!--> and <!---> keep [spec](docs/spec.md#definition) active.",
        "",
        "```html",
        "<!-- unclosed comment inside fenced code block",
        "```",
        "",
        "## Second Term",
        "",
        "Still parsed after fenced code block containing unclosed HTML comment.",
      ].join("\n"),
      "docs/spec.md": "# Spec\n\n## Definition\n\nDetails.\n\n## Overview\n\nSummary.\n",
    },
  });
  assert.deepEqual(cleanGlossary.findings, []);
  assert.equal(cleanGlossary.stats.termCount, 2);

  const lineNumberCheck = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "<!--",
        "## Ignored One",
        "## Ignored Two",
        "-->",
        "",
        "## Real Term",
        "",
        "See [broken](missing.md).",
      ].join("\n"),
    },
  });
  assert.equal(lineNumberCheck.findings.length, 1);
  assert.equal(lineNumberCheck.findings[0].rule, "broken-relative-link");
  assert.equal(lineNumberCheck.findings[0].line, 10);

  const inlineCodeProtection = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## Comment Syntax",
        "",
        "Wrap comments in `<!--` and `-->`, or `` `<!--` ``, or ```<!--```, not [broken](missing.md).",
        "",
        "Backticks inside comments <!-- `unclosed --> do not hide [also-broken](missing-two.md).",
      ].join("\n"),
    },
  });
  assert.deepEqual(
    inlineCodeProtection.findings.map((f) => ({ rule: f.rule, line: f.line })),
    [
      { rule: "broken-relative-link", line: 5 },
      { rule: "broken-relative-link", line: 7 },
    ],
  );

  const masked = maskIgnoredMarkdown("line1\n<!--\nline3\n-->\nline5");
  assert.equal(masked.length, 5);
  assert.equal(masked[0], "line1");
  assert.equal(masked[4], "line5");
  assert.equal(githubHeadingSlug("Term <!-- note -->"), "term");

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
        "See [broken](missing.md).",
        "",
        "Inline <!-- before heading",
        "## Gamma",
        "",
        "See [also-broken](missing-two.md).",
      ].join("\n"),
    },
  });
  assert.equal(unclosedInlineOpener.stats.termCount, 3);
  assert.deepEqual(
    unclosedInlineOpener.findings.map((f) => ({ rule: f.rule, line: f.line })),
    [
      { rule: "broken-relative-link", line: 9 },
      { rule: "broken-relative-link", line: 14 },
    ],
  );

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
        "ends` then [broken](missing.md).",
        "",
        "## Gamma",
        "",
        "Still parsed after multiline inline code span.",
      ].join("\n"),
    },
  });
  assert.equal(indentedCodeAndMultilineSpan.stats.termCount, 3);
  assert.deepEqual(
    indentedCodeAndMultilineSpan.findings.map((f) => ({ rule: f.rule, line: f.line })),
    [{ rule: "broken-relative-link", line: 11 }],
  );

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

test("Setext headings resolve as linked anchors while respecting CommonMark rules and ATX-only glossaries", () => {
  const validLinks = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## Specification",
        "",
        "See [def](docs/spec.md#definition), [dup](docs/spec.md#definition-1),",
        "[sub](docs/spec.md#sub-section), [multi](docs/spec.md#multi-line-heading),",
        "[code](docs/spec.md#the-order-entity), and [single](docs/spec.md#short-underline).",
      ].join("\n"),
      "docs/spec.md": [
        "---",
        "title: Spec Document",
        "author: Team",
        "---",
        "",
        "Definition",
        "==========",
        "",
        "## Definition",
        "",
        "Sub Section",
        "-----------",
        "",
        "Multi-line",
        "Heading",
        "-------",
        "",
        "The `Order` **Entity**",
        "======================",
        "",
        "Short Underline",
        "-",
      ].join("\n"),
    },
  });
  assert.deepEqual(validLinks.findings, []);

  const nonSetextDoc = [
    "---",
    "title: Frontmatter Title",
    "author: Should Not Be Heading",
    "---",
    "",
    "---",
    "",
    "***",
    "---",
    "",
    "- Unordered item",
    "---",
    "",
    "- Multiline list item",
    "  continued line",
    "---",
    "",
    "1. Ordered item",
    "---",
    "",
    "> Block quote",
    "---",
    "",
    "    Indented code line",
    "---",
    "",
    "[ref]: https://example.com",
    "---",
    "",
    "<div>",
    "---",
    "",
    "| Col A | Col B |",
    "| --- | --- |",
    "| Cell | Value |",
    "---",
    "",
    "Paragraph",
    "- - -",
    "",
    "Not a heading",
    "    ===",
    "",
    "```markdown",
    "Fenced Setext",
    "=============",
    "```",
    "",
    "<!--",
    "Commented Setext",
    "================",
    "-->",
    "",
    "## ATX Heading",
    "---",
    "",
    "Real Setext",
    "===========",
  ].join("\n");

  const discovered = extractHeadings(nonSetextDoc);
  assert.deepEqual(
    discovered.map((h) => ({ level: h.level, slug: h.slug, style: h.style })),
    [
      { level: 2, slug: "atx-heading", style: "atx" },
      { level: 1, slug: "real-setext", style: "setext" },
    ],
  );

  const thematicBreakNotFrontmatter = extractHeadings("---\n\nDefinition\n---\n");
  assert.deepEqual(
    thematicBreakNotFrontmatter.map((h) => ({ level: h.level, slug: h.slug, style: h.style })),
    [{ level: 2, slug: "definition", style: "setext" }],
  );

  const inlineCommentBlockSyntax = extractHeadings(
    [
      "##<!-- note --> Not ATX",
      "",
      "Not Setext",
      "--- <!-- note -->",
      "",
      "Title <!-- note",
      "continued -->",
      "---",
    ].join("\n"),
  );
  assert.deepEqual(
    inlineCommentBlockSyntax.map((h) => ({ level: h.level, slug: h.slug, style: h.style })),
    [{ level: 2, slug: "title", style: "setext" }],
  );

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

  const falseAnchorLinks = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "## Probe",
        "",
        "Bad links: [fm](docs/spec.md#author-should-not-be-heading),",
        "[list](docs/spec.md#unordered-item), [quote](docs/spec.md#block-quote).",
      ].join("\n"),
      "docs/spec.md": nonSetextDoc,
    },
  });
  assert.deepEqual(
    falseAnchorLinks.findings.map((f) => f.rule),
    ["broken-link-anchor", "broken-link-anchor", "broken-link-anchor"],
  );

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

  const mixedGlossary = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md": [
        "# Glossary",
        "",
        "Order",
        "-----",
        "",
        "Intro section.",
        "",
        "## Order",
        "",
        "See [intro](#order), [self](#order-1), and [note](#setext-note).",
        "",
        "Setext Note",
        "-----------",
        "",
        "Not counted as an ATX glossary entry.",
      ].join("\n"),
    },
  });
  assert.deepEqual(mixedGlossary.findings, []);
  assert.equal(mixedGlossary.stats.termCount, 1);

  const bidirectionalGlossaries = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY-MAP.md": [
        "# Glossary map",
        "",
        "## Contexts",
        "",
        "- Group",
        "    - [Alpha](alpha/GLOSSARY.md)",
        "    - [Beta](beta/GLOSSARY.md)",
      ].join("\n"),
      "alpha/GLOSSARY.md": [
        "# Alpha",
        "",
        "Alpha Note",
        "----------",
        "",
        "## Account",
        "",
        "Links forward to [Beta note](../beta/GLOSSARY.md#beta-note) and [self](#alpha-note).",
      ].join("\n"),
      "beta/GLOSSARY.md": [
        "# Beta",
        "",
        "Beta Note",
        "---------",
        "",
        "## Invoice",
        "",
        "Links backward to [Alpha note](../alpha/GLOSSARY.md#alpha-note) and [self](#beta-note).",
      ].join("\n"),
    },
  });
  assert.deepEqual(bidirectionalGlossaries.findings, []);
  assert.equal(bidirectionalGlossaries.stats.termCount, 2);
});

test("inline HTML comments preserve link token boundaries without altering heading slugs", () => {
  const result = validateGlossaries({
    config: BASE_CONFIG,
    files: {
      "GLOSSARY.md":
        "# Glossary\n\n## Real <!-- note --> Term\n\n" +
        "Not a link: [label]<!-- note -->(missing.md).\n" +
        "Still a real link to [self](#real--term) and [labeled <!-- note --> link](#real--term).\n",
    },
  });
  assert.deepEqual(result.findings, []);
  assert.equal(result.stats.termCount, 1);
  assert.equal(githubHeadingSlug("Real <!-- note --> Term"), "real--term");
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
    "<pre>\n\nPhantom\n===\n</pre>\nTitle\n===\n\n" +
    "<script>\n\nGhost Script\n---\n</script>\nAfter Script\n---\n\n" +
    "<style>\n\n## Not An ATX Heading\n\nGhost Style\n===\n</style>\nAfter Style\n===\n\n" +
    "<pre>single-line</pre>\nAfter Single Line\n---\n";
  assert.deepEqual(
    extractHeadings(type1Doc).map((h) => ({ level: h.level, slug: h.slug, style: h.style })),
    [
      { level: 1, slug: "title", style: "setext" },
      { level: 2, slug: "after-script", style: "setext" },
      { level: 1, slug: "after-style", style: "setext" },
      { level: 2, slug: "after-single-line", style: "setext" },
    ],
  );

  const specDoc = "<pre>\n\nPhantom\n===\n</pre>\nTitle\n===\n";
  assert.deepEqual(
    validateGlossaries({
      config: BASE_CONFIG,
      files: {
        "GLOSSARY.md": "# Glossary\n\n## Term\n\nSee [title](docs/spec.md#title).\n",
        "docs/spec.md": specDoc,
      },
    }).findings,
    [],
  );
  assert.deepEqual(
    validateGlossaries({
      config: BASE_CONFIG,
      files: {
        "GLOSSARY.md": "# Glossary\n\n## Term\n\nSee [phantom](docs/spec.md#phantom).\n",
        "docs/spec.md": specDoc,
      },
    }).findings.map((f) => f.rule),
    ["broken-link-anchor"],
  );
  assert.deepEqual(
    extractHeadings("<div>\n<pre>\n\n## Term\n\n</pre>\n</div>\n").map((h) => ({
      level: h.level,
      slug: h.slug,
      style: h.style,
    })),
    [{ level: 2, slug: "term", style: "atx" }],
  );
});
