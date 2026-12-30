import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { RENDERED, renderAll } from "./render.mjs";

const contentOf = (name, text) => (name.endsWith(".json") ? JSON.parse(text) : text);

test("the rendered files match the preferences", () => {
  const expected = renderAll();
  assert.deepEqual(new Set(readdirSync(RENDERED)), new Set(Object.keys(expected)));
  for (const [name, content] of Object.entries(expected)) {
    const found = readFileSync(path.join(RENDERED, name), "utf8");
    assert.deepEqual(
      contentOf(name, found),
      contentOf(name, content),
      `${name} is stale. Fix: npm run render:global-agent-settings`,
    );
  }
});

test("a refused command is refused with options between its words, for tools that can match them", () => {
  const { deny } = JSON.parse(renderAll()["claude-code.json"]).permissions;
  for (const rule of [
    "Bash(gh *pr *merge *--admin*)",
    "Bash(git credential fill*)",
    "PowerShell(git -* credential fill*)",
    "Read(//**/.ssh/**)",
  ]) {
    assert.ok(deny.includes(rule), rule);
  }
});
