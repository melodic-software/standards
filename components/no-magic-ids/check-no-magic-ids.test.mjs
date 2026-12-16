import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parseArguments, scanRepository, scanText } from "./check-no-magic-ids.mjs";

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

test("scanRepository skips fixtures, tests, and canonical domain-values registries by default", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "no-magic-ids-"));
  try {
    await mkdir(path.join(root, "src", "shared", "kernel"), { recursive: true });
    await mkdir(path.join(root, "fixtures"), { recursive: true });
    await writeFile(path.join(root, "src", "clean.mjs"), "export const ok = 42;\n");
    await writeFile(
      path.join(root, "src", "shared", "kernel", "domain-values.ts"),
      "export const BOT_ACTORS = { dependabot: 49699333 };\n",
    );
    await writeFile(path.join(root, "src", "clean.test.mjs"), "const fixtureId = 153232337;\n");
    await writeFile(path.join(root, "fixtures", "sample.mjs"), "const id = 288071998;\n");
    const result = await scanRepository({ root, useGit: false });
    assert.equal(result.filesScanned, 1);
    assert.deepEqual(result.findings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("round millions, MiB multiples, ms durations, and 32-bit bounds are skipped while real GitHub IDs are flagged", () => {
  const benign = `const twoMillion = 2000000;
const sixMillion = 6000000;
const twentyMillion = 20000000;
const oneMiB = 1048576;
const twoMiB = 2097152;
const tenMiB = 10485760;
const sixtyFourMiB = 67108864;
const twoHundredMiB = 209715200;
const oneGiB = 1073741824;
const fourGiB = 4294967296;
const halfHourMs = 1800000;
const oneHourMs = 3600000;
const oneDayMs = 86400000;
const sevenDaysMs = 604800000;
const int32Max = 2147483647;
const uint32Max = 4294967295;
`;
  assert.deepEqual(scanText(benign, "src/limits.mjs"), []);

  const flagged = `const githubActionsBot = "41898282";
const dependabot = "49699333";
const copilot = "19864447";
const fieldA = 48484079;
const fieldB = 49622037;
const nearPowerOfTwo = 1048577;
const aboveMiBCap = 5368709120;
const nonRoundMillion = 6000001;
const nearInt32Max = 2147483646;
`;
  const findings = scanText(flagged, "src/ids.mjs");
  assert.deepEqual(
    findings.map((finding) => finding.value),
    [
      "41898282",
      "49699333",
      "19864447",
      "48484079",
      "49622037",
      "1048577",
      "5368709120",
      "6000001",
      "2147483646",
    ],
  );
});

test("scanRepository skips Python, Go, shell, JS/TS test files and test/eval dirs unless --include-tests is set", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "no-magic-ids-tests-"));
  try {
    const dirs = [
      "src",
      "tests",
      "test",
      "evals",
      "plugins/demo/tests",
      "plugins/demo/evals",
      "pkg",
      "scripts",
      "fixtures",
    ];
    for (const dir of dirs) {
      await mkdir(path.join(root, dir), { recursive: true });
    }

    await writeFile(path.join(root, "src", "prod.py"), "LIMIT = 1048576\n");
    await writeFile(path.join(root, "pkg", "contest_parser.py"), "ACTOR = 41898282\n");
    await writeFile(path.join(root, "pkg", "test_parser.py"), "ACTOR = 41898282\n");
    await writeFile(path.join(root, "test_root.py"), "FIELD = 48484079\n");
    await writeFile(path.join(root, "pkg", "worker_test.go"), "const id = 41898282\n");
    await writeFile(path.join(root, "scripts", "verify_test.sh"), "ID=48484079\n");
    await writeFile(path.join(root, "tests", "smoke.py"), "ACTOR = 41898282\n");
    await writeFile(path.join(root, "test", "helper.js"), "const id = 48484079;\n");
    await writeFile(path.join(root, "evals", "prompt_eval.py"), "ACTOR = 41898282\n");
    await writeFile(path.join(root, "plugins/demo/tests", "case.py"), "FIELD = 48484079\n");
    await writeFile(path.join(root, "plugins/demo/evals", "run.mjs"), "const id = 41898282;\n");
    await writeFile(path.join(root, "fixtures", "sample.py"), "ACTOR = 41898282\n");
    await writeFile(
      path.join(root, "src", "web-vitals.attribution.iife.js"),
      "const t = 8999999999999;\n",
    );
    await writeFile(path.join(root, "src", "bundle.min.mjs"), "const id = 41898282;\n");
    await writeFile(path.join(root, "src", "admin.js"), "export const ok = 1;\n");

    const defaultResult = await scanRepository({ root, useGit: false });
    assert.equal(defaultResult.filesScanned, 3);
    assert.deepEqual(
      defaultResult.findings.map((finding) => ({ file: finding.file, value: finding.value })),
      [{ file: "pkg/contest_parser.py", value: "41898282" }],
    );

    const parsed = parseArguments(["--include-tests", "--root", root]);
    assert.equal(parsed.includeTests, true);

    const withTestsResult = await scanRepository({
      root,
      useGit: false,
      includeTests: parsed.includeTests,
    });
    assert.equal(withTestsResult.filesScanned, 12);
    assert.deepEqual(
      withTestsResult.findings
        .map((finding) => finding.file)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      [
        "evals/prompt_eval.py",
        "pkg/contest_parser.py",
        "pkg/test_parser.py",
        "pkg/worker_test.go",
        "plugins/demo/evals/run.mjs",
        "plugins/demo/tests/case.py",
        "scripts/verify_test.sh",
        "test/helper.js",
        "test_root.py",
        "tests/smoke.py",
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
