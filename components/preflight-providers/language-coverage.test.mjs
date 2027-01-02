import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { loadLanguageCoverageRegistry } from "../check-defaults/check-language-coverage.mjs";
import { runLanguageCoverage } from "./language-coverage.mjs";
import { loadManifest } from "./provider.mjs";

function createRepository(t, files) {
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), "language-coverage-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  for (const file of files) {
    mkdirSync(path.join(repoRoot, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(repoRoot, file), "");
  }
  return repoRoot;
}

test("runLanguageCoverage returns zero diagnostics for covered and non-code files", async (t) => {
  const files = ["src/index.ts", "scripts/check.sh", "docs/README.md", "assets/icon.png"];
  const diags = await runLanguageCoverage({ repoRoot: createRepository(t, files), files });
  assert.deepEqual(diags, []);
});

test("runLanguageCoverage reports blocking A2 diagnostic for uncovered source extensions", async (t) => {
  const files = ["src/app.ts", "src/native.rs"];
  const diags = await runLanguageCoverage({ repoRoot: createRepository(t, files), files });
  assert.equal(diags.length, 1);
  assert.equal(diags[0].checkId, "language-coverage");
  assert.equal(diags[0].rule, "uncovered-language-extension");
  assert.equal(diags[0].severity, "error");
  assert.equal(diags[0].file, "src/native.rs");
  assert.match(diags[0].message, /Fix:/u);
});

test("runLanguageCoverage leaves out a file that the change deletes, but no broken link", async (t) => {
  const repoRoot = createRepository(t, ["src/native.rs"]);
  symlinkSync("missing", path.join(repoRoot, "src/link.rs"));
  const diags = await runLanguageCoverage({
    repoRoot,
    files: [
      "schemas/schema.graphql.gz",
      "src/link.rs",
      "src/native.rs",
      "src/native.rs/was-a-folder.ts",
    ],
  });
  assert.deepEqual(
    diags.map(({ file }) => file),
    ["src/link.rs", "src/native.rs"],
  );
});

test("the Biome check selects every type that the registry gives to Biome", async () => {
  const { providers } = await loadManifest();
  const { matchGlobs } = providers.find(({ id }) => id === "biome");
  const { coveredLanguages } = loadLanguageCoverageRegistry().raw;
  const extensions = Object.values(coveredLanguages)
    .filter(({ capabilities }) =>
      [capabilities.formatter, capabilities.linter].some((tools) => tools === "biome"),
    )
    .flatMap((language) => language.extensions);
  assert.ok(extensions.includes(".svg"));
  const missed = extensions
    .flatMap((extension) => [`a${extension}`, `folder/a${extension}`])
    .filter((file) => !matchGlobs.some((glob) => path.posix.matchesGlob(file, glob)));
  assert.deepEqual(missed, []);
});
