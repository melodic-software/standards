import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { loadFixtureVocabulary } from "./fixture-vocabulary.mjs";
import { lintRepository } from "./naming-lint.mjs";

const SHARED = "melodic-software/ci-workflows/.github/workflows";
const BOX = 'strategy: { matrix: { group: [""] } }';

const job = (id, needs, ...lines) =>
  [`  ${id}:`, `    needs: [${needs.join(", ")}]`, ...lines.map((line) => `    ${line}`), ""].join(
    "\n",
  );
const chain = (length) =>
  Array.from({ length }, (_, index) =>
    job(`check-${index}`, index ? [`check-${index - 1}`] : []),
  ).join("");

async function repositoryWith(t, files) {
  const root = await mkdtemp(path.join(tmpdir(), "run-graph-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, ".github", "workflows");
  await mkdir(directory, { recursive: true });
  for (const [name, jobs] of Object.entries(files)) {
    const on = name.startsWith("on-") || name.startsWith("pr-") ? "push" : "workflow_call";
    await writeFile(path.join(directory, name), `on: ${on}\njobs:\n${jobs}`);
  }
  return root;
}

async function columnsReported(t, files, { repository = "owner/repo", recorded = {} } = {}) {
  const root = await repositoryWith(t, files);
  const vocabulary = { ...(await loadFixtureVocabulary()), calledWorkflowColumns: recorded };
  const findings = await lintRepository({ root, vocabulary, repository, mode: "enforcing" });
  return findings
    .filter(({ rule }) => rule.startsWith("run-graph"))
    .map(({ file, level, message, rule }) => {
      assert.equal(level, rule === "run-graph-columns" ? "error" : "warning");
      return `${rule} ${path.basename(file)} ${/(\d+) column/u.exec(message)[1]}`;
    });
}

test("three columns pass and four are reported", async (t) => {
  assert.deepEqual(await columnsReported(t, { "on-push.yml": chain(3) }), []);
  assert.deepEqual(await columnsReported(t, { "on-push.yml": chain(4) }), [
    "run-graph-columns on-push.yml 4",
  ]);
});

test("jobs beside each other count once, and the longest chain decides", async (t) => {
  const wide = job("a", []) + job("b", []) + job("c", ["a", "b"]) + job("d", ["a"]);
  assert.deepEqual(await columnsReported(t, { "on-push.yml": wide }), []);
  const long = wide + job("e", ["d", "c"]) + job("f", ["a", "e"]);
  assert.deepEqual(await columnsReported(t, { "on-push.yml": long }), [
    "run-graph-columns on-push.yml 4",
  ]);
});

test("a called workflow adds its columns, unless a matrix draws it as one box", async (t) => {
  const files = (...lines) => ({
    "_inner.yml": chain(3),
    "on-push.yml": job("a", []) + job("b", ["a"], ...lines),
  });
  for (const caller of ["$", "."]) {
    const uses = `uses: ${caller}/.github/workflows/_inner.yml`;
    assert.deepEqual(await columnsReported(t, files(uses)), ["run-graph-columns on-push.yml 4"]);
    assert.deepEqual(await columnsReported(t, files(uses, BOX)), []);
  }
});

test("a shared workflow adds the recorded number of columns, else one", async (t) => {
  const files = { "on-push.yml": job("a", []) + job("b", ["a"], `uses: ${SHARED}/review.yml@v1`) };
  assert.deepEqual(await columnsReported(t, files, { recorded: { review: 5 } }), [
    "run-graph-columns on-push.yml 6",
  ]);
  assert.deepEqual(await columnsReported(t, files), []);
});

test("a recorded reason allows four columns, not five", async (t) => {
  const repository = "melodic-software/claude-code-account-rotation";
  const gate = (length) => ({ "pr-require-checks.yml": chain(length) });
  assert.deepEqual(await columnsReported(t, gate(4), { repository }), []);
  assert.deepEqual(await columnsReported(t, gate(5), { repository }), [
    "run-graph-columns pr-require-checks.yml 5",
  ]);
  assert.equal((await columnsReported(t, gate(4))).length, 1);
});

test("ci-workflows learns when the record of a shared workflow is outdated", async (t) => {
  const repository = "melodic-software/ci-workflows";
  const files = { "_inner.yml": chain(5), "review.yml": chain(4) };
  assert.deepEqual(await columnsReported(t, files, { repository, recorded: { review: 4 } }), []);
  assert.deepEqual(await columnsReported(t, files, { repository }), [
    "run-graph-record review.yml 4",
  ]);
  assert.deepEqual(await columnsReported(t, files), []);
});

test("the record of a workflow with one column, or of a deleted one, has to go", async (t) => {
  const root = await repositoryWith(t, { "review.yml": chain(1) });
  const vocabulary = {
    ...(await loadFixtureVocabulary()),
    calledWorkflowColumns: { deleted: 3, review: 4 },
  };
  const findings = await lintRepository({
    root,
    vocabulary,
    repository: "melodic-software/ci-workflows",
    mode: "enforcing",
  });
  const fixes = findings
    .filter(({ rule }) => rule === "run-graph-record")
    .map(({ message }) => /Fix: (.+) in /u.exec(message)[1]);
  assert.deepEqual(fixes, ['remove `"deleted"`', 'remove `"review"`']);
});

test("workflows that call each other end the search", async (t) => {
  const call = (name) => job("a", [], `uses: $/.github/workflows/${name}`) + job("b", ["a"]);
  const files = {
    "_one.yml": call("_two.yml"),
    "_two.yml": call("_one.yml"),
    "on-push.yml": call("_one.yml"),
  };
  assert.deepEqual(await columnsReported(t, files), ["run-graph-columns on-push.yml 4"]);
});
