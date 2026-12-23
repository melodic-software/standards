import assert from "node:assert/strict";
import { mkdir, symlink } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { createTestHarness } from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

const GREET = "melodic-software/ci-workflows/.github/actions/greet";
const policyOverrides = {
  approvedActionContracts: { [GREET]: { allowedInputs: ["name"], allowedOutputs: ["text"] } },
};
const OWN_ACTION = "../actions/nested/own/action.yml";

const step = ({ uses = `${GREET}@main`, input = "name", output = "text" } = {}) =>
  `- id: greet\n  uses: ${uses}\n  with:\n    ${input}: x\n- run: echo \${{ steps.greet.outputs.${output} }}\n`;
const indent = (text, width) => text.replaceAll(/^(?=.)/gmu, " ".repeat(width));
const workflow = (steps) =>
  `on: push\njobs:\n  check:\n    runs-on: ubuntu-24.04\n    steps:\n${indent(steps, 6)}`;
const composite = (steps) => `runs:\n  using: composite\n  steps:\n${indent(steps, 4)}`;

const findingsFor = async (workflows) =>
  audit(await repository({ policyOverrides, workflows })).then((findings) =>
    findings.map(({ file, job, rule, message }) => [file, job, rule, message.split("this: ")[1]]),
  );

test("a call that keeps to its action contract passes", async () => {
  for (const steps of [step(), step({ input: "NAME", output: "Text" })]) {
    assert.deepEqual(
      await findingsFor({ "ci.yml": workflow(steps), [OWN_ACTION]: composite(steps) }),
      [],
    );
  }
});

test("an unlisted action, input or output is named, in a job and in the repository's own action", async () => {
  for (const [change, problem] of [
    [{ uses: `${GREET}-new@main` }, `${GREET}-new has no entry`],
    [{ input: "age" }, `${GREET}: allowedInputs lacks 'age'`],
    [{ output: "size" }, `${GREET}: allowedOutputs lacks 'size'`],
    [
      { input: "age", output: "size" },
      `${GREET}: allowedInputs lacks 'age' and allowedOutputs lacks 'size'`,
    ],
  ]) {
    assert.deepEqual(
      await findingsFor({
        "ci.yml": workflow(step(change)),
        [OWN_ACTION]: composite(step(change)),
      }),
      [
        [".github/actions/nested/own/action.yml", undefined, "action-contract", problem],
        [".github/workflows/ci.yml", "check", "action-contract", problem],
      ],
    );
  }
});

test("an output read with an index is named like one read with a dot", async () => {
  for (const read of [
    "steps.greet.outputs['size']",
    "steps['greet'].outputs.size",
    "steps.greet['outputs']['size']",
  ]) {
    const steps = step().replace("steps.greet.outputs.text", read);
    assert.deepEqual(await findingsFor({ "ci.yml": workflow(steps) }), [
      [
        ".github/workflows/ci.yml",
        "check",
        "action-contract",
        `${GREET}: allowedOutputs lacks 'size'`,
      ],
    ]);
  }
});

test("only text that GitHub evaluates counts as an output read", async () => {
  const problems = async (line) =>
    (await findingsFor({ "ci.yml": workflow(`${step()}- ${line}\n`) })).map((row) => row[3]);
  for (const line of [
    "run: echo 'steps.greet.outputs.size'",
    `run: echo \${{ github.sha }} steps.greet.outputs.size \${{ github.ref }}`,
  ]) {
    assert.deepEqual(await problems(line), [], line);
  }
  for (const line of [
    "if: steps.greet.outputs.size\n  run: x",
    `run: echo \${{ format('{0}}}', steps.greet.outputs.size) }}`,
    `run: |\n    echo \${{\n    steps.greet.outputs.size }}`,
    `run: x\n  env:\n    A: \${{ steps.greet.outputs.size }}`,
  ]) {
    assert.deepEqual(await problems(line), [`${GREET}: allowedOutputs lacks 'size'`], line);
  }
});

test("a call inside a parallel block is read, and every problem of a job is in its one finding", async () => {
  const steps = `- parallel:\n${indent(step({ input: "age" }), 4)}${step({ uses: `${GREET}-new@main` }).replaceAll("greet\n", "other\n")}`;
  assert.deepEqual(
    (await findingsFor({ "ci.yml": workflow(steps) })).map(([, , , problem]) => problem),
    [`${GREET}: allowedInputs lacks 'age'; ${GREET}-new has no entry`],
  );
});

test("only a shared action at main has a contract", async () => {
  const pinned = `${GREET}-new@0123456789abcdef0123456789abcdef01234567`;
  for (const uses of ["actions/checkout@v6", "./.github/actions/own", pinned]) {
    assert.deepEqual(await findingsFor({ "ci.yml": workflow(step({ uses, input: "age" })) }), []);
  }
});

test("an action file that cannot be read as one mapping fails, and so does a symlink", async () => {
  const root = await repository({
    policyOverrides,
    workflows: {
      [OWN_ACTION]: "runs: 1\nruns: 2\n",
      "../actions/a/node_modules/x/action.yml": "[",
    },
  });
  await mkdir(path.join(root, "elsewhere"));
  await symlink(path.join(root, "elsewhere"), path.join(root, ".github/actions/linked"));
  assert.deepEqual(
    (await audit(root)).map(({ file, rule }) => [file, rule]),
    [
      [".github/actions/linked", "action-parse"],
      [".github/actions/nested/own/action.yml", "action-parse"],
    ],
  );
});
