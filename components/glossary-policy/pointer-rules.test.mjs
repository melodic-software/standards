import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { checkRepository } from "./check-glossaries.mjs";
import { DEFAULT_POLICY_PATH } from "./lib/config.mjs";
import { validateGlossaries } from "./lib/validate.mjs";
import { makeCommittedRepo } from "./test-workspace.mjs";

const BASE_CONFIG = JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8"));
const GLOSSARY = "# Glossary\n\n## Term\n\nA definition.\n\nAlso called: word.\n";
const ALSO_CALLED_LINE = 7;

function validate(files, overrides) {
  return validateGlossaries({ files, config: { ...BASE_CONFIG, ...overrides } }).findings;
}

test("Also called: lines are flagged only when forbidAlsoCalledMarkers is on", () => {
  assert.equal(BASE_CONFIG.forbidAlsoCalledMarkers, false);
  assert.deepEqual(validate({ "GLOSSARY.md": GLOSSARY }, {}), []);

  const findings = validate({ "GLOSSARY.md": GLOSSARY }, { forbidAlsoCalledMarkers: true });
  assert.deepEqual(
    findings.map(({ rule, line }) => ({ rule, line })),
    [{ rule: "also-called-marker", line: ALSO_CALLED_LINE }],
  );
  assert.match(findings[0].remediation, /plain "Avoid:".*Rule 7/u);
});

test("README without a glossary link fails requireReadmePointer and a link passes", () => {
  assert.equal(BASE_CONFIG.requireReadmePointer, false);
  const on = { requireReadmePointer: true };
  assert.deepEqual(validate({ "GLOSSARY.md": GLOSSARY, "README.md": "# Repo\n" }, {}), []);

  for (const files of [
    { "GLOSSARY.md": GLOSSARY, "README.md": "# Repo\n\n`[x](GLOSSARY.md)`\n" },
    { "GLOSSARY.md": GLOSSARY },
  ]) {
    const findings = validate(files, on);
    assert.deepEqual(
      findings.map(({ rule, file }) => ({ rule, file })),
      [{ rule: "missing-readme-glossary-pointer", file: "README.md" }],
    );
    assert.match(findings[0].remediation, /\[Glossary\]\(GLOSSARY\.md\)/u);
  }

  const linked = { "GLOSSARY.md": GLOSSARY, "README.md": "See [words](./GLOSSARY.md#term).\n" };
  assert.deepEqual(validate(linked, on), []);
  assert.deepEqual(validate({ "README.md": "# Repo\n" }, on), []);
});

test("checkRepository loads README.md for the pointer rule", async (t) => {
  const repo = makeCommittedRepo(t, {
    "GLOSSARY.md": GLOSSARY,
    "README.md": "See the [glossary](GLOSSARY.md#term).\n",
    ".github/glossary-policy.json": '{ "requireReadmePointer": true }',
  });
  assert.deepEqual((await checkRepository({ repoRoot: repo })).findings, []);
  assert.deepEqual((await checkRepository({ repoRoot: repo, ref: "HEAD" })).findings, []);
});
