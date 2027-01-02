import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { merge, parse, RENDERED, renderAll } from "./render.mjs";

const SHARED = `## Design

- **Reuse:** Look first.

## Work

- **Approval:** Ask.
- **Writing:** Be brief.
`;

const BANNED_PATHS = [
  /(?<!\w)\.cache(?![\w-])/u,
  /\bXDG_CACHE_HOME\b/u,
  /\bTMPDIR\b/u,
  /\/tmp(?![\w-])/u,
  /\bcache\/[^\s/]+\//u,
  /(?<!\w)\.(?:claude|codex|gemini)(?![\w-])/u,
  /\b(?:AGENTS|CLAUDE|GEMINI)(?:\.\w+)?\.md\b/iu,
];

const findBannedPaths = (text) =>
  BANNED_PATHS.map((pattern) => pattern.exec(text)?.[0]).filter(Boolean);

test("the rendered files match their sources", () => {
  const expected = renderAll();
  assert.deepEqual(new Set(readdirSync(RENDERED)), new Set(Object.keys(expected)));
  for (const [name, content] of Object.entries(expected)) {
    const found = readFileSync(path.join(RENDERED, name), "utf8");
    assert.equal(found, content, `${name} is stale. Fix: npm run render:global-agent-instructions`);
  }
});

test("the sources are in alphabetical order", () => {
  for (const name of ["instructions.md", "local.md"]) {
    const text = readFileSync(path.join(import.meta.dirname, name), "utf8");
    assert.equal(text, merge(text, ""), name);
  }
});

test("rules for one place are only in the text of that place", () => {
  const own = parse(readFileSync(path.join(import.meta.dirname, "local.md"), "utf8"));
  const { "cloud.md": cloud, "local.md": local } = renderAll();
  for (const line of [...own.values()].flatMap((rules) => [...rules.values()])) {
    assert.ok(local.includes(line) && !cloud.includes(line), line);
  }
});

test("rules of one place go under their section in alphabetical order", () => {
  const own = "## Work\n\n- **Browser:** Ask first.\n\n## Evidence\n\n- **Sources:** Read them.\n";
  assert.equal(
    merge(SHARED, own),
    `## Design

- **Reuse:** Look first.

## Evidence

- **Sources:** Read them.

## Work

- **Approval:** Ask.
- **Browser:** Ask first.
- **Writing:** Be brief.
`,
  );
});

test("a rule name that is used twice, and a line that is no rule, are refused", () => {
  assert.throws(() => merge(SHARED, "## Design\n\n- **Approval:** Twice.\n"), /already have/u);
  assert.throws(() => parse("## Work\n\n- **A:** One.\n- **A:** Two.\n"), /new rule/u);
  assert.throws(() => parse("## X\n\n- **A:** One.\n\n## Y\n\n- **A:** Two.\n"), /new rule/u);
  assert.throws(() => parse("- **A:** Without a section.\n"), /in a section/u);
  assert.throws(() => parse("## Work\n\nFree text.\n"), /new rule/u);
});

test("no rule text names a path of one host or of one coding tool", () => {
  const files = [
    ...["instructions.md", "local.md"].map((name) => path.join(import.meta.dirname, name)),
    ...readdirSync(RENDERED).map((name) => path.join(RENDERED, name)),
  ];
  for (const file of files) {
    const found = findBannedPaths(readFileSync(file, "utf8"));
    assert.deepEqual(found, [], `${file} names a path that other hosts or coding tools don't have`);
  }
});

test("each banned path is found, and ordinary prose is not", () => {
  for (const planted of [
    "~/.cache/demo/script",
    "$HOME/.cache",
    "$XDG_CACHE_HOME/x",
    `\${XDG_CACHE_HOME}/x`,
    "$TMPDIR/x",
    `\${TMPDIR}`,
    "/tmp/foo",
    "/tmp",
    "cache/demo-123/script",
    "cache/<id>/",
    ".claude/settings.json",
    ".claude/CLAUDE.md",
    ".codex/AGENTS.md",
    ".gemini/AGENTS.md",
    "~/.codex",
    "CLAUDE.md",
    "CLAUDE.local.md",
    "AGENTS.md",
  ]) {
    const rule = `- **Reuse:** Keep it in \`${planted}\`, always.`;
    assert.notDeepEqual(findBannedPaths(rule), [], planted);
  }
  for (const prose of [
    "Provision it onto `PATH`.",
    "Cache invalidation is hard; clear the cache/index when it is stale.",
    "Delete temporary files, and never keep scripts in cache or scratch directories.",
    "Brief the agents. Claude, Codex and Gemini read the same text.",
    "Write a template/tmpl file.",
  ]) {
    assert.deepEqual(findBannedPaths(prose), [], prose);
  }
});
