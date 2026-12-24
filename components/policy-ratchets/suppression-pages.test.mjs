import assert from "node:assert/strict";
import test from "node:test";

import { scanInlineSuppressions } from "./lib/suppression-scanner.mjs";
import { assertLinearGrowth } from "./linear-growth.mjs";

const summarize = ({ line, tool, rule, scope, isExplained }) =>
  `${String(line)} ${tool} ${rule || "-"}${scope ? ` in ${scope}` : ""}${isExplained ? " explained" : ""}`;
const inline = (file, ...lines) =>
  scanInlineSuppressions(file, `${lines.join("\n")}\n`).map(summarize);

const CSS_AFTER_ADDRESS =
  "a { background: url(http://a.example/b); /* biome-ignore lint/style/noX: x */ }";

test("a style sheet comment after an unquoted address counts", () => {
  assert.deepEqual(inline("a.css", CSS_AFTER_ADDRESS), ["1 biome lint/style/noX"]);
});

const FOUND = {
  "a comment that covers the whole page": [
    ["<!-- biome-ignore-all lint: x -->"],
    ["1 biome - in the whole file"],
  ],
  "a comment for one rule": [
    ["<p>a</p>", '<!-- biome-ignore lint/a11y/useAltText: x --><img src="a.png">'],
    ["2 biome lint/a11y/useAltText"],
  ],
  "a comment over three lines": [
    ["<!--", "  biome-ignore lint/a11y/useAltText: x", "-->"],
    ["2 biome lint/a11y/useAltText"],
  ],
  "a comment that is never closed": [
    ["<p>a</p>", "<!-- biome-ignore lint/a11y/useAltText: x"],
    ["2 biome lint/a11y/useAltText"],
  ],
  "script comments": [
    [
      '<SCRIPT data-a="a > b">',
      "// biome-ignore lint/suspicious/noConsole: x",
      "console.log(1); /* eslint-disable-line no-console */</SCRIPT>",
    ],
    ["2 biome lint/suspicious/noConsole", "3 eslint no-console"],
  ],
  "a style comment": [
    ["<style>/* biome-ignore lint/style/noX: x */</style>"],
    ["1 biome lint/style/noX"],
  ],
  "a comment after a script with an open template": [
    ["<script>const a = `</script><!-- biome-ignore lint/style/noX: x -->"],
    ["1 biome lint/style/noX"],
  ],
  "a comment after a self-closing script": [
    ['<script src="a.js" /><!-- biome-ignore lint/a11y/useAltText: x --><script>a</script>'],
    ["1 biome lint/a11y/useAltText"],
  ],
  "a comment after a self-closing style": [
    ["<svg><style/ ></svg>", "<!-- biome-ignore lint/a11y/useAltText: x -->"],
    ["2 biome lint/a11y/useAltText"],
  ],
  "the comments of a script whose unquoted attribute ends in a slash": [
    ["<script src=a/>", "// biome-ignore lint/suspicious/noConsole: x", "</script>"],
    ["2 biome lint/suspicious/noConsole"],
  ],
  "a style comment after an unquoted address": [
    [`<style>${CSS_AFTER_ADDRESS}</style>`],
    ["1 biome lint/style/noX"],
  ],
  "a comment after a script tag in a text field": [
    ["<textarea><script></textarea><!-- biome-ignore lint/a11y/useAltText: x -->"],
    ["1 biome lint/a11y/useAltText"],
  ],
  "a comment in an element whose name starts with script": [
    ["<script-note><!-- biome-ignore lint/style/noX: x --></script-note>"],
    ["1 biome lint/style/noX"],
  ],
  "tools that read every kind of file": [
    ["<!-- editorconfig-checker-disable-line -->", "<!-- nosemgrep: rules.a -->"],
    ["1 editorconfig-checker -", "2 semgrep rules.a"],
  ],
  "a category and a reason": [
    [
      "<p>a</p>",
      "<!-- biome-ignore lint/style/noX: false-positive: some words -->",
      "<p>a</p>",
      "<!-- false-positive: some words -->",
      "<!-- biome-ignore lint/style/noX: x -->",
    ],
    ["2 biome lint/style/noX explained", "5 biome lint/style/noX explained"],
  ],
};
for (const [name, [lines, expected]] of Object.entries(FOUND)) {
  for (const file of ["page.html", "page.htm"]) {
    test(`${file} reads ${name}`, () => {
      assert.deepEqual(inline(file, ...lines), expected);
    });
  }
}

const NOT_A_DIRECTIVE = {
  "an attribute": '<p title="<!-- biome-ignore-all lint: x -->">a</p>',
  "an attribute over two lines": '<p title="\n<!-- biome-ignore-all lint: x -->">a</p>',
  "a script string": '<script>const a = "// biome-ignore-all lint: x";</script>',
  "the text of a field": "<textarea><!-- biome-ignore-all lint: x --></textarea>",
  "the title of the page": "<title><!-- biome-ignore-all lint: x --></title>",
  "the text of the page": "<p>// biome-ignore-all lint: x</p>",
};
for (const [name, text] of Object.entries(NOT_A_DIRECTIVE)) {
  test(`${name} holds no suppression`, () => {
    assert.deepEqual(inline("page.html", text), []);
  });
}

const LONG_PAGES = {
  "open tags": '<a b="',
  "open comments": "<!-- a ",
  "open scripts": "<script>a ",
  "scripts on one line": "<script>a</script>",
  "equals signs": "<a = = ",
  "self-closing scripts": "<script a=b />",
  "slashes in an unquoted value": "<script a=/ / ",
};
for (const [name, text] of Object.entries(LONG_PAGES)) {
  test(`a page of ${name} is read in linear time`, () => {
    assertLinearGrowth(name, {
      scanner: scanInlineSuppressions,
      scan: (page) => assert.deepEqual(inline("page.html", page), []),
      contentOfSize: (n) => `${text.repeat(n)} biome-ignored`,
      size: 20_000,
    });
  });
}
