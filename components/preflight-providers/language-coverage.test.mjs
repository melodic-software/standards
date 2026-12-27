import assert from "node:assert/strict";
import test from "node:test";

import { runLanguageCoverage } from "./language-coverage.mjs";

test("runLanguageCoverage returns zero diagnostics for covered and non-code files", async () => {
  const diags = await runLanguageCoverage({
    files: ["src/index.ts", "scripts/check.sh", "docs/README.md", "assets/icon.png"],
  });
  assert.deepEqual(diags, []);
});

test("runLanguageCoverage reports blocking A2 diagnostic for uncovered source extensions", async () => {
  const diags = await runLanguageCoverage({
    files: ["src/app.ts", "src/native.rs"],
  });
  assert.equal(diags.length, 1);
  assert.equal(diags[0].checkId, "language-coverage");
  assert.equal(diags[0].rule, "uncovered-language-extension");
  assert.equal(diags[0].severity, "error");
  assert.equal(diags[0].file, "src/native.rs");
  assert.match(diags[0].message, /Fix:/u);
});
