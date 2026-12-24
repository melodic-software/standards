import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import trustedActors from "../trusted-actors/trusted-actors.json" with { type: "json" };
import { parseArguments, scanRepository, scanText } from "./check-no-magic-ids.mjs";

const FIELD_ID = "48484079";
const [TRUSTED_ACTOR] = trustedActors.actors;

test("an unnamed ID passes once it is named as the message says, in every scanned language", () => {
  const cases = [
    ["gate.mjs", `setField(${FIELD_ID});`, `const STATUS_FIELD_ID = ${FIELD_ID};`],
    ["gate.ts", `setField("${FIELD_ID}");`, `export const statusFieldId: string = "${FIELD_ID}";`],
    ["gate.py", `    set_field(${FIELD_ID})`, `STATUS_FIELD_ID = ${FIELD_ID}  # Work status`],
    ["gate.sh", `set_field ${FIELD_ID}`, `readonly STATUS_FIELD_ID=${FIELD_ID}`],
    ["gate.ps1", `Set-Field ${FIELD_ID}`, `$StatusFieldId = ${FIELD_ID}`],
    ["gate.ts", `setField(${FIELD_ID});`, `export const STATUS_FIELD_ID = ${FIELD_ID} as const;`],
    ["gate.sh", `set_field ${FIELD_ID}`, `declare -r STATUS_FIELD_ID=${FIELD_ID}`],
    ["gate.ps1", `Set-Field ${FIELD_ID}`, `[long]$StatusFieldId = ${FIELD_ID}`],
    ["gate.go", `\tsetField(${FIELD_ID})`, `const statusFieldID int64 = ${FIELD_ID}`],
    [
      "gate.go",
      `\tsetField(${FIELD_ID})`,
      `const (\n\tfirst = 1\n\n\tstatusFieldID = ${FIELD_ID} // Work status\n)`,
    ],
    [
      "Gate.cs",
      `    SetField("${FIELD_ID}");`,
      `    internal const string StatusFieldId = "${FIELD_ID}";`,
    ],
    ["gate.yaml", `fields: [${FIELD_ID}]`, `  statusFieldId: ${FIELD_ID} # Work status`],
  ];
  for (const [file, planted, named] of cases) {
    const [finding, ...others] = scanText(planted, file);
    assert.deepEqual(others, []);
    assert.equal(finding.rule, "no-magic-id");
    assert.equal(finding.value, FIELD_ID);
    assert.match(
      finding.message,
      /Fix: on its own line, assign only this number to a top-level constant \(in C#, a const member\) or a YAML key whose name ends in _ID or Id/u,
    );
    assert.deepEqual(scanText(named, file), [], named);
  }
});

test("only a declaration that names the ID and holds nothing else is accepted", () => {
  const flagged = [
    ["gate.mjs", `const statusField = ${FIELD_ID};`],
    ["gate.mjs", `const ID = ${FIELD_ID};`],
    ["gate.mjs", `const GRID = ${FIELD_ID};`],
    ["gate.mjs", `  const STATUS_FIELD_ID = ${FIELD_ID};`],
    ["gate.mjs", `let STATUS_FIELD_ID = ${FIELD_ID};`],
    ["gate.mjs", `const STATUS_FIELD_ID = [${FIELD_ID}];`],
    ["gate.mjs", `const STATUS_FIELD_ID = isTest ? 0 : ${FIELD_ID};`],
    ["gate.mjs", `const STATUS_FIELD_ID = ${FIELD_ID}; setField(${FIELD_ID});`],
    ["gate.mjs", `statusFieldId: ${FIELD_ID}`],
    ["gate.go", `\tstatusFieldID = ${FIELD_ID}`],
    ["gate.go", `const (\n\tfirst = 1\n)\n\nfunc set() {\n\tstatusFieldID = ${FIELD_ID}\n}`],
    ["gate.go", `const (\n\tstatusField = ${FIELD_ID}\n)`],
    ["Gate.cs", `StatusFieldId = ${FIELD_ID};`],
    ["gate.yaml", `statusField: ${FIELD_ID}`],
    ["gate.yaml", `statusFieldId: [${FIELD_ID}]`],
  ];
  for (const [file, line] of flagged) {
    assert.notDeepEqual(scanText(line, file), [], line);
  }
});

test("a trusted account ID must be read from its list or taken as an input, not named again", () => {
  for (const line of [
    `if (actor.id === ${TRUSTED_ACTOR.id}) approve();`,
    `const TRUSTED_ACTOR_ID = ${TRUSTED_ACTOR.id};`,
  ]) {
    const [finding, ...others] = scanText(line, "src/gate.mjs");
    assert.deepEqual(others, []);
    assert.match(
      finding.message,
      /trusted-actors\.json .* Fix: read it from that file at run time, or take it as an input\./u,
    );
    assert.doesNotMatch(finding.message, /magic-id: allow/u);
  }
  const fixed = `if (trustedActors.actors.some(({ id }) => id === actor.id)) approve();
if (actor.id === process.env.REVIEWER_ID) approve();
`;
  assert.deepEqual(scanText(fixed, "src/gate.mjs"), []);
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
  const ceiling = "const ceiling = 999999999;";
  const [{ message }] = scanText(ceiling, "src/retry.mjs");
  const comment = /Only for a number that is not an ID, write "([^"]+)"/u.exec(message)[1];
  const reasoned = comment.replace("<reason>", "largest wait in seconds");
  assert.deepEqual(scanText(`// ${reasoned}\n${ceiling}`, "src/retry.mjs"), []);
  assert.deepEqual(scanText(`${ceiling} // ${reasoned}`, "src/retry.mjs"), []);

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
  assert.match(
    findings[0].message,
    /Fix: take the value as an input, or read it from the consumer's configuration\.$/u,
  );
  const fixed = "const target = process.env.INPUT_REPOSITORY ?? config.repository;\n";
  assert.deepEqual(
    scanText(fixed, "packages/core/src/index.mjs", {
      forbidLiterals: ["melodic-software", "claude-code-plugins"],
    }),
    [],
  );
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

test("scanRepository reads the shared kernel like any other source", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "no-magic-ids-"));
  try {
    const kernel = path.join(root, "src", "shared", "kernel");
    await mkdir(kernel, { recursive: true });
    await writeFile(
      path.join(kernel, "domain-values.ts"),
      "export const BOT_ACTORS = { dependabot: 49699333 };\n",
    );
    const { findings } = await scanRepository({ root, useGit: false });
    assert.deepEqual(
      findings.map(({ file }) => file),
      ["src/shared/kernel/domain-values.ts"],
    );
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
