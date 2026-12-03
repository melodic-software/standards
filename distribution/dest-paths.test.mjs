import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  buildDestPathsIndex,
  formatDestPathsIndex,
  INDEX_RELATIVE_PATH,
  lookupDestPaths,
  parseDestPathsArgs,
  ROOT,
  readDestPathsIndex,
} from "./dest-paths.mjs";

test("committed dest-paths.json matches sync-manifest.yml byte for byte", async () => {
  const expected = buildDestPathsIndex(ROOT);
  const committed = readDestPathsIndex(ROOT);
  assert.deepEqual(committed, expected);
  assert.equal(formatDestPathsIndex(committed), formatDestPathsIndex(expected));
});

test("azure-iac includes dotnet-analysis, lefthook-dotnet, and node-runtime destinations", () => {
  const paths = lookupDestPaths(readDestPathsIndex(ROOT), "melodic-software/azure-iac");
  assert.ok(paths.includes("eng/dotnet-analysis/Directory.Build.props"));
  assert.ok(paths.includes("eng/dotnet-analysis/dotnet.globalconfig"));
  assert.ok(paths.includes(".lefthook/dotnet-format-staged.mjs"));
  assert.ok(paths.includes(".lefthook/dotnet.yml"));
  assert.ok(paths.includes(".node-version"));
});

test("unknown target returns an empty list (no-op)", () => {
  assert.deepEqual(lookupDestPaths(readDestPathsIndex(ROOT), "unknown/repo"), []);
});

test("parseDestPathsArgs validates flags and fails closed on missing target", () => {
  assert.deepEqual(parseDestPathsArgs(["--source-root", "/tmp/std", "--target", "org/repo"]), {
    sourceRoot: "/tmp/std",
    target: "org/repo",
  });
  assert.throws(() => parseDestPathsArgs(["--source-root", "/tmp/std"]), /--target/);
  assert.throws(() => parseDestPathsArgs(["--manifest", "custom.yml"]), /unexpected argument/);
});

test("malformed dest-paths.json fails closed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "dest-paths-"));
  try {
    await mkdir(path.join(root, "distribution"), { recursive: true });
    await writeFile(path.join(root, INDEX_RELATIVE_PATH), '{"schemaVersion":99,"targets":{}}\n');
    assert.throws(() => readDestPathsIndex(root), /invalid dest-paths index/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
