import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildLayeredBiomeConfig, runBiomeCheck } from "./biome-check.mjs";

function makeTempRepo(biomeConfig) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "biome-check-test-"));
  writeFileSync(path.join(dir, "biome.json"), JSON.stringify(biomeConfig, null, 2), "utf8");
  return dir;
}

test("buildLayeredBiomeConfig preserves repo files.includes whitelist without injecting catch-all", () => {
  const repo = makeTempRepo({
    files: {
      includes: ["src/**"],
    },
  });
  let tempDir = "";
  try {
    const built = buildLayeredBiomeConfig(repo);
    tempDir = built.tempDir;
    const layered = JSON.parse(readFileSync(built.configPath, "utf8"));
    assert.deepEqual(layered.files.includes, ["!!.claude/worktrees"]);
    assert.ok(!layered.files.includes.includes("**"));
  } finally {
    rmSync(repo, { recursive: true, force: true });
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
});

test("buildLayeredBiomeConfig injects catch-all when repo biome.json omits files.includes", () => {
  const repo = makeTempRepo({
    extends: ["./.github/standards/biome/biome.json"],
  });
  mkdirSync(path.join(repo, ".github/standards/biome"), { recursive: true });
  writeFileSync(path.join(repo, ".github/standards/biome/biome.json"), "{}\n", "utf8");
  let tempDir = "";
  try {
    const built = buildLayeredBiomeConfig(repo);
    tempDir = built.tempDir;
    const layered = JSON.parse(readFileSync(built.configPath, "utf8"));
    assert.deepEqual(layered.files.includes, ["**", "!!.claude/worktrees"]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
});

test("buildLayeredBiomeConfig scopes root-config overrides for temp-dir config paths", () => {
  const repo = makeTempRepo({
    extends: ["./.github/standards/biome/biome.json"],
    files: {
      includes: ["**", "!vendor/min.cjs"],
    },
  });
  mkdirSync(path.join(repo, ".github/standards/biome"), { recursive: true });
  writeFileSync(path.join(repo, ".github/standards/biome/biome.json"), "{}\n", "utf8");
  let tempDir = "";
  try {
    const built = buildLayeredBiomeConfig(repo);
    tempDir = built.tempDir;
    const layered = JSON.parse(readFileSync(built.configPath, "utf8"));
    assert.deepEqual(layered.files.includes, ["!!.claude/worktrees"]);
    assert.deepEqual(layered.overrides, [
      {
        includes: ["**/biome.json"],
        linter: { rules: { suspicious: { noBiomeFirstException: "off" } } },
      },
    ]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
});

test("the shared parameter limit applies and a repository can set a lower one", async () => {
  const countReported = async (biomeConfig) => {
    const repo = makeTempRepo(biomeConfig);
    try {
      writeFileSync(
        path.join(repo, "automation.json"),
        JSON.stringify({ checks: { runChecks: { biomeMode: "enforcing" } } }),
        "utf8",
      );
      writeFileSync(
        path.join(repo, "six.js"),
        "export const six = (a, b, c, d, e, f) => [a, b, c, d, e, f];\n",
        "utf8",
      );
      writeFileSync(
        path.join(repo, "four.js"),
        "export const four = (a, b, c, d) => [a, b, c, d];\n",
        "utf8",
      );
      const diagnostics = await runBiomeCheck({ repoRoot: repo, files: ["six.js", "four.js"] });
      return diagnostics.map(({ file, rule, severity }) => [file, rule, severity]).sort();
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  };
  const reported = (file) => [file, "lint/complexity/useMaxParams", "error"];
  assert.deepEqual(await countReported({ root: true }), [reported("six.js")]);
  const lower = { useMaxParams: { level: "error", options: { max: 3 } } };
  assert.deepEqual(await countReported({ linter: { rules: { complexity: lower } } }), [
    reported("four.js"),
    reported("six.js"),
  ]);
});
