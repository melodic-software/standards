import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  DEFAULT_LEVELS_PATH,
  DEFAULT_SCHEMA_PATH,
  loadModelLevels,
  validateModelLevels,
} from "./check-model-routing.mjs";

const VALID_LEVELS = Object.freeze({
  fast: "haiku",
  balanced: "sonnet",
  strong: "opus",
  frontier: "best",
});

test("committed levels.json validates cleanly against levels.schema.json with $schema binding", async () => {
  const levels = await loadModelLevels(DEFAULT_LEVELS_PATH, { schemaPath: DEFAULT_SCHEMA_PATH });
  assert.equal(levels.$schema, "./levels.schema.json");
  const levelKeys = Object.keys(levels).filter((key) => key !== "$schema");
  assert.deepEqual(levelKeys, ["fast", "balanced", "strong", "frontier"]);
  for (const key of levelKeys) {
    assert.equal(typeof levels[key], "string");
    assert.ok(levels[key].length > 0);
  }
});

test("schema rejects missing required levels", async () => {
  for (const level of ["fast", "balanced", "strong", "frontier"]) {
    const candidate = { ...VALID_LEVELS };
    delete candidate[level];
    const result = await validateModelLevels(candidate);
    assert.equal(result.ok, false, `expected missing ${level} to fail`);
    assert.ok(
      result.errors.some((error) => error.includes(level)),
      result.errors.join("; "),
    );
  }
});

test("schema allows valid $schema binding and rejects unexpected properties or invalid $schema", async () => {
  const withSchema = await validateModelLevels({
    $schema: "./levels.schema.json",
    ...VALID_LEVELS,
  });
  assert.equal(withSchema.ok, true, withSchema.errors.join("; "));

  for (const candidate of [
    { ...VALID_LEVELS, extra: "./levels.schema.json" },
    { ...VALID_LEVELS, $schema: "" },
    { ...VALID_LEVELS, $schema: 42 },
  ]) {
    const result = await validateModelLevels(candidate);
    assert.equal(result.ok, false, `expected ${JSON.stringify(candidate)} to fail`);
  }
});

test("schema rejects non-string, empty, or malformed alias values", async () => {
  for (const badValue of ["", "Sonnet", "my model", "opus-", "-opus", "a--b", 42, null]) {
    const candidate = { ...VALID_LEVELS, balanced: badValue };
    const result = await validateModelLevels(candidate);
    assert.equal(result.ok, false, `expected ${JSON.stringify(badValue)} to fail`);
  }
});

test("schema and validator reject any digit or versioned model string across providers", async () => {
  for (const versioned of [
    "o1",
    "o3",
    "opus-10",
    "claude-3-opus",
    "claude-3-5-sonnet-20241022",
    "sonnet-4",
    "opus-4",
    "gpt-4o",
    "gpt-5.2",
    "o3-mini",
    "gemini-2.5-pro",
  ]) {
    const candidate = { ...VALID_LEVELS, strong: versioned };
    const result = await validateModelLevels(candidate);
    assert.equal(result.ok, false, `expected versioned alias ${versioned} to fail`);
    assert.ok(
      result.errors.some((error) => error.includes("must match pattern")),
      `expected schema pattern error for ${versioned}: ${result.errors.join("; ")}`,
    );
    assert.ok(
      result.errors.some((error) => error.includes("unversioned model alias")),
      `expected unversioned alias error for ${versioned}: ${result.errors.join("; ")}`,
    );
  }
});

test("loadModelLevels validates custom files and rejects invalid JSON files", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "model-routing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const validFile = path.join(dir, "levels.json");
  await writeFile(validFile, JSON.stringify({ ...VALID_LEVELS, frontier: "gemini-pro" }));
  assert.deepEqual(await loadModelLevels(validFile), { ...VALID_LEVELS, frontier: "gemini-pro" });

  const invalidFile = path.join(dir, "bad-levels.json");
  await writeFile(invalidFile, JSON.stringify({ ...VALID_LEVELS, strong: "claude-3-opus" }));
  await assert.rejects(loadModelLevels(invalidFile), /unversioned model alias/u);
});
