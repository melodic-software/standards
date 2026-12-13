import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { parseAllDocuments, parseDocument } from "yaml";

const HERE = import.meta.dirname;

test("sgconfig.yml and no-boolean-literal-equality rule YAML parse with TS, TSX, and JS coverage", async () => {
  const sgConfigRaw = await readFile(path.join(HERE, "sgconfig.yml"), "utf8");
  const sgConfig = parseDocument(sgConfigRaw).toJSON();
  assert.deepEqual(sgConfig, { ruleDirs: ["rules"] });

  const ruleRaw = await readFile(
    path.join(HERE, "rules", "no-boolean-literal-equality.yml"),
    "utf8",
  );
  const docs = parseAllDocuments(ruleRaw).map((doc) => doc.toJSON());
  assert.deepEqual(
    docs.map((doc) => doc.language),
    ["TypeScript", "Tsx", "JavaScript"],
  );
  for (const doc of docs) {
    assert.equal(doc.severity, "error");
    assert.ok(Array.isArray(doc.rule?.any) && doc.rule.any.length === 4);
    const patterns = doc.rule.any.map((entry) => entry.pattern);
    assert.ok(patterns.includes("$EXPR === false"));
    assert.ok(patterns.includes("$EXPR === true"));
  }
});

test("ast-grep scan accepts clean fixtures and rejects === true / === false when binary is available", async (t) => {
  const probe = spawnSync("ast-grep", ["--version"], { encoding: "utf8" });
  if (probe.error?.code === "ENOENT") {
    t.skip("ast-grep binary not installed on PATH");
    return;
  }
  const goodFixture = path.join(HERE, "fixtures", "good", "boolean-expressions.ts");
  const goodRun = spawnSync(
    "ast-grep",
    ["scan", "--config", path.join(HERE, "sgconfig.yml"), goodFixture],
    { encoding: "utf8" },
  );
  assert.equal(goodRun.status, 0, goodRun.stderr || goodRun.stdout);

  const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-bad-"));
  try {
    const badSource = await readFile(
      path.join(HERE, "fixtures", "bad", "boolean-comparisons.ts.txt"),
      "utf8",
    );
    const badFile = path.join(dir, "bad.ts");
    await writeFile(badFile, badSource);
    const badRun = spawnSync(
      "ast-grep",
      ["scan", "--config", path.join(HERE, "sgconfig.yml"), badFile],
      { encoding: "utf8" },
    );
    assert.notEqual(badRun.status, 0, "expected ast-grep scan to flag === true / === false");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
