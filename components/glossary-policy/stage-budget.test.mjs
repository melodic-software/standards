import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { DEFAULT_POLICY_PATH } from "./lib/config.mjs";
import { OMISSION_REASONS, STAGE_REASONS, stageGlossaries } from "./lib/stage-budget.mjs";

const BASE_CONFIG = JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8"));
const FILES = {
  "GLOSSARY.md": "# Root\n",
  "GLOSSARY-MAP.md": "# Map\n\n## Contexts\n\n- [A](a/GLOSSARY.md)\n",
  "a/GLOSSARY.md": "# A\n",
  "b/GLOSSARY.md": "# B\n",
};

function stage(options = {}) {
  return stageGlossaries({
    trackedPaths: Object.keys(FILES),
    changedFiles: ["a/src/x.js"],
    config: BASE_CONFIG,
    readFilePort: async (relPath) => FILES[relPath] ?? null,
    ...options,
  });
}

const paths = (result) => result.staged.map((item) => item.path);

test("stages root, map, then glossaries that are ancestors of changed files", async () => {
  const result = await stage();
  assert.deepEqual(paths(result), ["GLOSSARY.md", "GLOSSARY-MAP.md", "a/GLOSSARY.md"]);
  assert.deepEqual(
    result.staged.map((item) => item.content),
    paths(result).map((file) => FILES[file]),
  );
  assert.deepEqual(result.telemetry.included, paths(result));
  assert.deepEqual(result.telemetry.omitted, [
    { path: "b/GLOSSARY.md", reason: OMISSION_REASONS.OUT_OF_SCOPE },
  ]);
  assert.equal(result.telemetry.reason, STAGE_REASONS.COMPLETE);
  assert.ok(Object.isFrozen(OMISSION_REASONS) && Object.isFrozen(STAGE_REASONS));
});

test("without changed files only the root glossary and map are staged", async () => {
  for (const changedFiles of [[], undefined]) {
    assert.deepEqual(paths(await stage({ changedFiles })), ["GLOSSARY.md", "GLOSSARY-MAP.md"]);
  }
});

test("a repository without glossaries stages nothing", async () => {
  const result = await stage({ trackedPaths: ["README.md"] });
  assert.deepEqual(result.staged, []);
  assert.equal(result.telemetry.reason, STAGE_REASONS.NO_GLOSSARIES);
});

test("an additional glossary is staged only when it changed itself", async () => {
  const files = {
    "GLOSSARY-MAP.md": "# Map\n",
    "docs/glossary/simulation.md": "# Simulation\n",
    "docs/glossary/multiplayer.md": "# Multiplayer\n",
  };
  const result = await stage({
    trackedPaths: Object.keys(files),
    changedFiles: ["docs/glossary/simulation.md", "src/simulation/step.ts"],
    config: {
      ...BASE_CONFIG,
      additionalGlossaryPaths: ["docs/glossary/multiplayer.md", "docs/glossary/simulation.md"],
    },
    readFilePort: async (relPath) => files[relPath] ?? null,
  });
  assert.deepEqual(paths(result), ["GLOSSARY-MAP.md", "docs/glossary/simulation.md"]);
  assert.deepEqual(result.telemetry.omitted, [
    { path: "docs/glossary/multiplayer.md", reason: OMISSION_REASONS.OUT_OF_SCOPE },
  ]);
});

test("a glossary of any size is staged whole", async () => {
  const large = `# Root\n\n${"word ".repeat(100_000)}\n`;
  const result = await stage({ readFilePort: async () => large });
  assert.deepEqual(paths(result), ["GLOSSARY.md", "GLOSSARY-MAP.md", "a/GLOSSARY.md"]);
  assert.ok(result.staged.every((item) => item.content === large));
});

test("the staging module imports no filesystem or process module", () => {
  const source = readFileSync(new URL("./lib/stage-budget.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /node:(?:fs|child_process)/u);
});
