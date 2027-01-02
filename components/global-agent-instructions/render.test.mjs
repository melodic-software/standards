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
