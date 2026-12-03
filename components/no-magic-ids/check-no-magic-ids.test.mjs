import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { scanRepository, scanText } from "./check-no-magic-ids.mjs";

test("bare 7+ digit numeric IDs are flagged with root-cause guidance", () => {
  const findings = scanText('const actorId = "153232337";\n', "src/gate.mjs");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "no-magic-id");
  assert.equal(findings[0].value, "153232337");
  assert.match(findings[0].message, /components\/trusted-actors/);
});

test("hex SHAs, URLs, compact dates, round powers of ten, and comments are ignored", () => {
  const text = `# 153232337 in comment
const sha = "1234567890abcdef1234567890abcdef12345678";
const url = "https://github.com/org/repo/issues/12345678";
const releaseDate = 20261203;
const maxBytes = 10000000;
`;
  assert.deepEqual(scanText(text, "src/clean.mjs"), []);
});

test("justified magic-id allow comment exempts the line while empty reason does not", () => {
  const allowed = `// magic-id: allow GitHub App sender ID from org caller contract
const sender = "288071998";
`;
  assert.deepEqual(scanText(allowed, "src/caller.mjs"), []);

  const blank = `// magic-id: allow
const sender = "288071998";
`;
  assert.equal(scanText(blank, "src/caller.mjs").length, 1);
});

test("forbidLiterals flags consumer-specific org or repo lock-in", () => {
  const findings = scanText(
    'const target = "melodic-software/claude-code-plugins";\n',
    "packages/core/src/index.mjs",
    { forbidLiterals: ["melodic-software", "claude-code-plugins"] },
  );
  assert.equal(findings.length, 2);
  assert.equal(findings[0].rule, "no-forbidden-literal");
  assert.match(findings[0].message, /shareable-artifact-design\.md/);
});

test("scanRepository skips fixtures and tests by default", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "no-magic-ids-"));
  try {
    await mkdir(path.join(root, "src"), { recursive: true });
    await mkdir(path.join(root, "fixtures"), { recursive: true });
    await writeFile(path.join(root, "src", "clean.mjs"), "export const ok = 42;\n");
    await writeFile(path.join(root, "src", "clean.test.mjs"), "const fixtureId = 153232337;\n");
    await writeFile(path.join(root, "fixtures", "sample.mjs"), "const id = 288071998;\n");
    const result = await scanRepository({ root, useGit: false });
    assert.equal(result.filesScanned, 1);
    assert.deepEqual(result.findings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
