import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { DEFAULT_POLICY_PATH } from "./lib/config.mjs";
import { OMISSION_REASONS, STAGE_REASONS, stageGlossaries } from "./lib/stage-budget.mjs";

const BASE_CONFIG = JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8"));
const FILES = {
  "GLOSSARY.md": "# Root\n",
  "GLOSSARY-MAP.md":
    "# Map\n\nIntro text that the compact form drops.\n\n## Contexts\n\n- [A](a/GLOSSARY.md)\n\n" +
    "## Notes\n\nDropped.\n\n## Relationships\n\nNone.\n",
  "a/GLOSSARY.md": "# A\n",
  "b/GLOSSARY.md": "# B\n",
};
const COMPACT_MAP = "## Contexts\n\n- [A](a/GLOSSARY.md)\n\n## Relationships\n\nNone.\n";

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

test("stages root, full map, then glossaries that are ancestors of changed files", async () => {
  const result = await stage();
  assert.deepEqual(paths(result), ["GLOSSARY.md", "GLOSSARY-MAP.md", "a/GLOSSARY.md"]);
  assert.deepEqual(
    result.staged.map((item) => item.mode),
    ["full", "full", "full"],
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

test("a map over budget is reduced to its Contexts and Relationships sections", async () => {
  const result = await stage({ config: { ...BASE_CONFIG, mapMaxBytes: COMPACT_MAP.length } });
  assert.deepEqual(result.staged[1], {
    path: "GLOSSARY-MAP.md",
    content: COMPACT_MAP,
    mode: "compact",
  });
});

test("files over the per-file or total budget are omitted", async () => {
  const total = FILES["GLOSSARY.md"].length + FILES["a/GLOSSARY.md"].length;
  const result = await stage({ maxTotalBytes: total });
  assert.deepEqual(paths(result), ["GLOSSARY.md", "a/GLOSSARY.md"]);
  assert.equal(result.telemetry.bytesUsed, total);
  assert.equal(result.telemetry.reason, STAGE_REASONS.BUDGET_LIMITED);
  assert.equal(result.telemetry.omitted[0].reason, OMISSION_REASONS.OVER_TOTAL_BUDGET);

  const perFile = await stage({ config: { ...BASE_CONFIG, maxBytes: 1 } });
  assert.deepEqual(paths(perFile), ["GLOSSARY-MAP.md"]);
  assert.equal(perFile.telemetry.omitted[0].reason, OMISSION_REASONS.OVER_FILE_BUDGET);
});

test("a repository without glossaries stages nothing", async () => {
  const result = await stage({ trackedPaths: ["README.md"] });
  assert.deepEqual(result.staged, []);
  assert.equal(result.telemetry.reason, STAGE_REASONS.NO_GLOSSARIES);
});

test("a game-studio-shaped repository stages the compact map and only the changed context page", async () => {
  const MAP_PAGE_BUDGET = 8 * 1024;
  const contexts =
    "## Contexts\n\n| Context |\n| --- |\n| [Simulation](docs/glossary/simulation.md) |\n";
  const prose = `${"Words for one context. ".repeat(400)}\n`;
  const map = `# Our words\n\n${prose}\n${contexts}\n## Where they meet\n\n${prose}`;
  assert.ok(Buffer.byteLength(map, "utf8") > MAP_PAGE_BUDGET);
  const files = {
    "GLOSSARY-MAP.md": map,
    "docs/glossary/simulation.md": "# Simulation\n",
    "docs/glossary/multiplayer.md": "# Multiplayer\n",
  };
  const config = {
    ...BASE_CONFIG,
    mapMaxBytes: MAP_PAGE_BUDGET,
    additionalGlossaryPaths: ["docs/glossary/multiplayer.md", "docs/glossary/simulation.md"],
  };

  const result = await stageGlossaries({
    trackedPaths: Object.keys(files),
    changedFiles: ["docs/glossary/simulation.md", "src/simulation/step.ts"],
    config,
    readFilePort: async (relPath) => files[relPath] ?? null,
  });

  assert.deepEqual(
    result.staged.map(({ path, mode }) => [path, mode]),
    [
      ["GLOSSARY-MAP.md", "compact"],
      ["docs/glossary/simulation.md", "full"],
    ],
  );
  assert.equal(result.staged[0].content, contexts);
  assert.deepEqual(result.telemetry.omitted, [
    { path: "docs/glossary/multiplayer.md", reason: OMISSION_REASONS.OUT_OF_SCOPE },
  ]);
  assert.equal(result.telemetry.reason, STAGE_REASONS.COMPLETE);
});

test("the staging module imports no filesystem or process module", () => {
  const source = readFileSync(new URL("./lib/stage-budget.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /node:(?:fs|child_process)/u);
});
