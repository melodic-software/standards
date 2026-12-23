import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { parseAllDocuments, parseDocument } from "yaml";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "..", "..");

const EXPECTED_PATTERNS = [
  "$EXPR === false",
  "$EXPR === true",
  "false === $EXPR",
  "true === $EXPR",
  "$EXPR !== false",
  "$EXPR !== true",
  "false !== $EXPR",
  "true !== $EXPR",
];

function resolveAstGrepBin() {
  const localBin = path.join(ROOT, "node_modules", ".bin", "ast-grep");
  if (existsSync(localBin)) {
    return localBin;
  }
  return "ast-grep";
}

test("sgconfig.yaml and no-boolean-literal-equality rule YAML parse with TS, TSX, and JS coverage", async () => {
  const sgConfigRaw = await readFile(path.join(HERE, "sgconfig.yaml"), "utf8");
  const sgConfig = parseDocument(sgConfigRaw).toJSON();
  assert.deepEqual(sgConfig, { ruleDirs: ["rules"] });

  const ruleRaw = await readFile(
    path.join(HERE, "rules", "no-boolean-literal-equality.yaml"),
    "utf8",
  );
  const docs = parseAllDocuments(ruleRaw).map((doc) => doc.toJSON());
  assert.deepEqual(
    docs.map((doc) => doc.language),
    ["TypeScript", "Tsx", "JavaScript"],
  );
  for (const doc of docs) {
    assert.equal(doc.severity, "error");
    assert.ok(
      Array.isArray(doc.rule?.any) && doc.rule.any.length === EXPECTED_PATTERNS.length,
      `expected ${EXPECTED_PATTERNS.length} boolean literal comparison patterns for ${doc.language}`,
    );
    const patterns = doc.rule.any.map((entry) => entry.pattern);
    for (const expected of EXPECTED_PATTERNS) {
      assert.ok(patterns.includes(expected), `missing pattern ${expected} in ${doc.language}`);
    }
  }
});

test("ast-grep scan accepts clean fixtures and rejects all === and !== boolean literal comparisons across TS, TSX, and JS", async () => {
  const astGrep = resolveAstGrepBin();
  const probe = spawnSync(astGrep, ["--version"], { encoding: "utf8" });
  assert.equal(
    probe.status,
    0,
    `ast-grep binary must be available for CI tests (${probe.error?.message || probe.stderr})`,
  );

  const configPath = path.join(HERE, "sgconfig.yaml");
  const goodFixture = path.join(HERE, "fixtures", "good", "boolean-expressions.ts");
  const goodRun = spawnSync(astGrep, ["scan", "--config", configPath, goodFixture], {
    encoding: "utf8",
  });
  assert.equal(goodRun.status, 0, goodRun.stderr || goodRun.stdout);

  const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-fixtures-"));
  try {
    const badSource = await readFile(
      path.join(HERE, "fixtures", "bad", "boolean-comparisons.ts.txt"),
      "utf8",
    );
    const badTs = path.join(dir, "bad.ts");
    await writeFile(badTs, badSource);
    const badTsRun = spawnSync(astGrep, ["scan", "--config", configPath, "--json=compact", badTs], {
      encoding: "utf8",
    });
    assert.notEqual(badTsRun.status, 0, "expected ast-grep scan to flag bad.ts");
    const findings = JSON.parse(badTsRun.stdout);
    assert.equal(
      findings.length,
      EXPECTED_PATTERNS.length,
      `expected ${EXPECTED_PATTERNS.length} findings across all === / !== boolean forms, got ${findings.length}`,
    );

    const goodJs = path.join(dir, "good.js");
    await writeFile(
      goodJs,
      "export function checkReady(isReady) {\n  return Boolean(isReady);\n}\n",
    );
    const goodJsRun = spawnSync(astGrep, ["scan", "--config", configPath, goodJs], {
      encoding: "utf8",
    });
    assert.equal(goodJsRun.status, 0, goodJsRun.stderr || goodJsRun.stdout);

    const badJs = path.join(dir, "bad.js");
    await writeFile(badJs, "export function badJs(flag) {\n  return flag !== false;\n}\n");
    const badJsRun = spawnSync(astGrep, ["scan", "--config", configPath, badJs], {
      encoding: "utf8",
    });
    assert.notEqual(badJsRun.status, 0, "expected ast-grep scan to flag bad.js");

    const goodTsx = path.join(dir, "good.tsx");
    await writeFile(
      goodTsx,
      "export function Badge({ active }: { active: boolean }) {\n  return <span>{active ? 'on' : 'off'}</span>;\n}\n",
    );
    const goodTsxRun = spawnSync(astGrep, ["scan", "--config", configPath, goodTsx], {
      encoding: "utf8",
    });
    assert.equal(goodTsxRun.status, 0, goodTsxRun.stderr || goodTsxRun.stdout);

    const badTsx = path.join(dir, "bad.tsx");
    await writeFile(
      badTsx,
      "export function BadBadge({ active }: { active: boolean }) {\n  return <span>{false !== active ? 'on' : 'off'}</span>;\n}\n",
    );
    const badTsxRun = spawnSync(astGrep, ["scan", "--config", configPath, badTsx], {
      encoding: "utf8",
    });
    assert.notEqual(badTsxRun.status, 0, "expected ast-grep scan to flag bad.tsx");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the form each message gives for a value that may not be a boolean clears the finding", async () => {
  const ruleRaw = await readFile(
    path.join(HERE, "rules", "no-boolean-literal-equality.yaml"),
    "utf8",
  );
  const messages = parseAllDocuments(ruleRaw).map((doc) => doc.toJSON().message);
  assert.equal(new Set(messages).size, 1);
  const [whenTrue, whenFalse] = ["&& value", "&& !value"].map(
    (end) => `typeof value === "boolean" ${end}`,
  );
  assert.ok(messages[0].includes(`\`${whenTrue}\` for \`=== true\``), messages[0]);
  assert.ok(messages[0].includes(`\`${whenFalse}\` for \`=== false\``), messages[0]);

  const replacements = {
    "value === true": whenTrue,
    "value === false": whenFalse,
    "value !== true": `!(${whenTrue})`,
    "value !== false": `!(${whenFalse})`,
  };
  const configPath = path.join(HERE, "sgconfig.yaml");
  const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-message-"));
  const scan = async (extension, expressions) => {
    const file = path.join(dir, `probe.${extension}`);
    await writeFile(file, expressions.map((text) => `probe((value) => ${text});\n`).join(""));
    const run = spawnSync(
      resolveAstGrepBin(),
      ["scan", "--config", configPath, "--json=compact", file],
      { encoding: "utf8" },
    );
    return JSON.parse(run.stdout).length;
  };
  try {
    for (const extension of ["ts", "tsx", "js"]) {
      assert.equal(await scan(extension, Object.keys(replacements)), 4, extension);
      assert.equal(await scan(extension, Object.values(replacements)), 0, extension);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
