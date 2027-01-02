import assert from "node:assert/strict";
import { symlink } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { createTestHarness, HOSTED_WORKFLOW } from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

const STEPS_PREFIX = "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n";
const CHECKOUT = "actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0";

const pinnedStepWorkflow = (comment, uses = CHECKOUT) =>
  `${STEPS_PREFIX}      - uses: ${uses} # ${comment}\n`;

const mismatchFindings = async (workflows) =>
  (await audit(await repository({ workflows }))).filter(
    ({ rule }) => rule === "pin-comment-mismatch",
  );

test("duplicate YAML keys fail closed", async () => {
  const root = await repository({
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    runs-on: windows-2025\n    steps: []\n",
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["workflow-parse"],
  );
});

test("a symlinked workflow fails closed", async () => {
  const root = await repository({ workflows: { "real.yml": HOSTED_WORKFLOW } });
  await symlink("real.yml", path.join(root, ".github", "workflows", "link.yml"), "file");
  assert.deepEqual(
    (await audit(root)).map(({ file, rule }) => [file, rule]),
    [[".github/workflows/link.yml", "workflow-parse"]],
  );
});

test("a YAML alias fails closed", async () => {
  const root = await repository({
    workflows: { "ci.yml": `env:\n  A: &value one\n  B: *value\n${HOSTED_WORKFLOW}` },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["workflow-parse"],
  );
});

test("a workflow nested too deeply to parse is a finding and the other files are still audited", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": pinnedStepWorkflow("99ac2f8 2026-07-11"),
      "deep.yml": `deep:\n  ${"- ".repeat(20_000)}end\n${HOSTED_WORKFLOW}`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ file, rule }) => [file, rule]),
    [
      [".github/workflows/ci.yml", "pin-comment-mismatch"],
      [".github/workflows/deep.yml", "workflow-parse"],
    ],
  );
});

test("a pin comment claiming a different commit fails as a mismatch", async () => {
  const findings = await mismatchFindings({ "ci.yml": pinnedStepWorkflow("99ac2f8 2026-07-11") });
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /claims commit 99ac2f8/u);
});

test("a pin comment matching the pinned commit prefix passes", async () => {
  const findings = await mismatchFindings({ "ci.yml": pinnedStepWorkflow("9c091bb 2026-07-11") });
  assert.deepEqual(findings, []);
});

test("version, prose, hex-word, and date comments are not SHA claims", async () => {
  const findings = await mismatchFindings({
    "a.yml": pinnedStepWorkflow("v7.0.0"),
    "b.yml": pinnedStepWorkflow("reviewed canary contract"),
    "c.yml": pinnedStepWorkflow("acceded to on 2026-07-11"),
    "d.yml": pinnedStepWorkflow("20260711"),
  });
  assert.deepEqual(findings, []);
});

test("a full-length mismatched SHA in the comment fails as a mismatch", async () => {
  const findings = await mismatchFindings({
    "ci.yml": pinnedStepWorkflow("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
  });
  assert.equal(findings.length, 1);
});

test("a mismatched comment beside a quoted pin is still found", async () => {
  const findings = await mismatchFindings({
    "ci.yml": pinnedStepWorkflow("99ac2f8 2026-07-11", `'${CHECKOUT}'`),
  });
  assert.equal(findings.length, 1);
});

test("a pin comment mismatch reports the line of the uses entry for LF and CRLF files", async () => {
  const source =
    STEPS_PREFIX +
    '      - run: |\n          echo one\n\n          echo two\n      - name: "folded\n          name"\n' +
    `        uses: ${CHECKOUT} # 99ac2f8 2026-07-11\n`;
  const findings = await mismatchFindings({
    "crlf.yml": source.replaceAll("\n", "\r\n"),
    "lf.yml": source,
  });
  assert.deepEqual(
    findings.map(({ file, message }) => [file, message.split(":", 1)[0]]),
    [
      [".github/workflows/crlf.yml", "line 11"],
      [".github/workflows/lf.yml", "line 11"],
    ],
  );
});

test("an example uses line inside a run block scalar is not audited", async () => {
  const findings = await mismatchFindings({
    "ci.yml":
      STEPS_PREFIX +
      "      - run: |\n" +
      "          cat <<'DOC'\n" +
      "          uses: actions/checkout@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb # 99ac2f8 2026-07-11\n" +
      "          DOC\n",
  });
  assert.deepEqual(findings, []);
});

test("a block-scalar example cannot borrow the SHA of a real parsed pin", async () => {
  const findings = await mismatchFindings({
    "ci.yml":
      pinnedStepWorkflow("9c091bb 2026-07-11") +
      "      - run: |\n" +
      `          uses: ${CHECKOUT} # 99ac2f8 2026-07-11\n`,
  });
  assert.deepEqual(findings, []);
});

test("uppercase pins and pin comments are compared case-insensitively", async () => {
  const uppercasePin = "actions/checkout@9C091BB21B7C1C1D1991BB908D89E4E9DDDFE3E0";
  const matching = await mismatchFindings({
    "ci.yml": pinnedStepWorkflow("9C091BB 2026-07-11", uppercasePin),
  });
  assert.deepEqual(matching, []);

  const mismatched = await mismatchFindings({
    "ci.yml": pinnedStepWorkflow("99AC2F8 2026-07-11", uppercasePin),
  });
  assert.equal(mismatched.length, 1);
});

test("pin comments of anchored uses scalars are compared", async () => {
  const anchoredPin = `&checkout ${CHECKOUT}`;
  const matching = await mismatchFindings({
    "ci.yml": pinnedStepWorkflow("9c091bb 2026-07-11", anchoredPin),
  });
  assert.deepEqual(matching, []);

  const mismatched = await mismatchFindings({
    "ci.yml": pinnedStepWorkflow("99ac2f8 2026-07-11", anchoredPin),
  });
  assert.equal(mismatched.length, 1);
});
