import assert from "node:assert/strict";
import test from "node:test";

import { createTestHarness, HOSTED_WORKFLOW } from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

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
      [".github/workflows/ci.yml", "pin-provenance-drift"],
      [".github/workflows/deep.yml", "workflow-parse"],
    ],
  );
});

const pinnedStepWorkflow = (comment) =>
  "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
  "      - uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
  ` # ${comment}\n`;

test("a pin comment claiming a different commit fails as provenance drift", async () => {
  const root = await repository({
    workflows: { "ci.yml": pinnedStepWorkflow("99ac2f8 2026-07-11") },
  });
  const findings = (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift");
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /claims commit 99ac2f8/u);
});

test("a pin comment matching the pinned commit prefix passes", async () => {
  const root = await repository({
    workflows: { "ci.yml": pinnedStepWorkflow("9c091bb 2026-07-11") },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("version, prose, hex-word, and date comments are not SHA claims", async () => {
  const root = await repository({
    workflows: {
      "a.yml": pinnedStepWorkflow("v7.0.0"),
      "b.yml": pinnedStepWorkflow("reviewed canary contract"),
      "c.yml": pinnedStepWorkflow("acceded to on 2026-07-11"),
      "d.yml": pinnedStepWorkflow("20260711"),
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("a full-length mismatched SHA in the comment fails as provenance drift", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": pinnedStepWorkflow("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    },
  });
  assert.equal((await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift").length, 1);
});

test("a drifted quoted pin is still audited", async () => {
  const root = await repository({
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
        "      - uses: 'actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0'" +
        " # 99ac2f8 2026-07-11\n",
    },
  });
  assert.equal((await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift").length, 1);
});

test("pin provenance drift reports the line of the uses entry for LF and CRLF files", async () => {
  const source =
    "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
    '      - run: |\n          echo one\n\n          echo two\n      - name: "folded\n          name"\n' +
    "        uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0 # 99ac2f8 2026-07-11\n";
  const root = await repository({
    workflows: { "crlf.yml": source.replaceAll("\n", "\r\n"), "lf.yml": source },
  });
  assert.deepEqual(
    (await audit(root))
      .filter(({ rule }) => rule === "pin-provenance-drift")
      .map(({ file, message }) => [file, message.split(":", 1)[0]]),
    [
      [".github/workflows/crlf.yml", "line 11"],
      [".github/workflows/lf.yml", "line 11"],
    ],
  );
});

test("an example uses line inside a run block scalar is not audited", async () => {
  const root = await repository({
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
        "      - run: |\n" +
        "          cat <<'DOC'\n" +
        "          uses: actions/checkout@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb # 99ac2f8 2026-07-11\n" +
        "          DOC\n",
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("a block-scalar example cannot borrow the SHA of a real parsed pin", async () => {
  const root = await repository({
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
        "      - uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
        " # 9c091bb 2026-07-11\n" +
        "      - run: |\n" +
        "          uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
        " # 99ac2f8 2026-07-11\n",
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("uppercase pins and provenance claims are audited case-insensitively", async () => {
  const matching = await repository({
    workflows: {
      "ci.yml": pinnedStepWorkflow("9C091BB 2026-07-11").replace(
        "9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0",
        "9C091BB21B7C1C1D1991BB908D89E4E9DDDFE3E0",
      ),
    },
  });
  assert.deepEqual(
    (await audit(matching)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );

  const mismatched = await repository({
    workflows: {
      "ci.yml": pinnedStepWorkflow("99AC2F8 2026-07-11").replace(
        "9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0",
        "9C091BB21B7C1C1D1991BB908D89E4E9DDDFE3E0",
      ),
    },
  });
  assert.equal(
    (await audit(mismatched)).filter(({ rule }) => rule === "pin-provenance-drift").length,
    1,
  );
});

test("anchored uses scalars retain provenance enforcement", async () => {
  const workflow = (comment) =>
    "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
    "      - uses: &checkout actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
    ` # ${comment}\n`;

  const matching = await repository({
    workflows: { "ci.yml": workflow("9c091bb 2026-07-11") },
  });
  assert.deepEqual(
    (await audit(matching)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );

  const mismatched = await repository({
    workflows: { "ci.yml": workflow("99ac2f8 2026-07-11") },
  });
  assert.equal(
    (await audit(mismatched)).filter(({ rule }) => rule === "pin-provenance-drift").length,
    1,
  );
});
