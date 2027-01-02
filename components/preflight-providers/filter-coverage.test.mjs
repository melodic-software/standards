import assert from "node:assert/strict";
import test from "node:test";

import { parse, stringify } from "yaml";

import { commitFiles, git, useRepository } from "../policy-ratchets/test-repository.mjs";
import { getStandardsRoot } from "./automation-config.mjs";
import { findInCiWorkflows } from "./ci-workflows-checkout.mjs";
import { runFilterCoverage } from "./filter-coverage.mjs";

const WORKFLOW = ".github/workflows/pr-require-checks.yml";
const NEW_ROOT_FILE = "_typos.toml";
const ACTION_FILE = ".github/actions/check-filter-coverage/action.yml";
const actionFile = findInCiWorkflows(ACTION_FILE, process.env, getStandardsRoot());
const noCheckout = actionFile ? false : "needs a ci-workflows checkout";
const env = { ...process.env, CI_WORKFLOWS_DIR: actionFile.slice(0, -ACTION_FILE.length) };

const workflow = (patterns) => `on: pull_request
jobs:
  preflight:
    steps:
      - uses: melodic-software/ci-workflows/.github/actions/detect-changes@main
        with:
          filters: |
            code:
${patterns.map((pattern) => `              ${pattern}`).join("\n")}
  ci-status:
    steps:
      - uses: melodic-software/ci-workflows/.github/actions/check-filter-coverage@main
        with:
          documentation-roots: |
            README.md
`;

function inParallelGroup(text) {
  const content = parse(text);
  const { "ci-status": job } = content.jobs;
  job.steps = [{ run: "true" }, { parallel: job.steps }, { run: "true" }];
  return stringify(content);
}

function repositoryWith(t, files) {
  const { rootDir: root } = useRepository(t);
  const commit = (changes) => commitFiles(root, changes);
  commit(files);
  git(root, "checkout", "-q", "-b", "topic");
  return { root, commit };
}

const covered = { [WORKFLOW]: workflow([".github/**", "src/**"]), "README.md": "", "src/a": "" };

test("reports a new top-level file that no filter covers", { skip: noCheckout }, async (t) => {
  const { root, commit } = repositoryWith(t, covered);
  commit({ [NEW_ROOT_FILE]: "" });
  const found = await runFilterCoverage({ repoRoot: root, env, files: [NEW_ROOT_FILE] });
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, "error");
  assert.equal(found[0].rule, "uncovered-path");
  assert.match(found[0].message, /_typos\.toml.*Fix:/u);
});

test("reports the same file in a repository without a base", { skip: noCheckout }, async (t) => {
  const { root, commit } = repositoryWith(t, covered);
  commit({ [NEW_ROOT_FILE]: "" });
  git(root, "branch", "-D", "main");
  const [finding] = await runFilterCoverage({ repoRoot: root, env, files: [NEW_ROOT_FILE] });
  assert.equal(finding?.rule, "uncovered-path");
});

test("passes once the filter names the new file", { skip: noCheckout }, async (t) => {
  const { root, commit } = repositoryWith(t, covered);
  commit({ [NEW_ROOT_FILE]: "", [WORKFLOW]: workflow([".github/**", "src/**", NEW_ROOT_FILE]) });
  const files = [NEW_ROOT_FILE, WORKFLOW];
  assert.deepEqual(await runFilterCoverage({ repoRoot: root, env, files }), []);
});

test("reports a workflow edit that drops a pattern", { skip: noCheckout }, async (t) => {
  const { root, commit } = repositoryWith(t, covered);
  commit({ [WORKFLOW]: workflow([".github/**"]) });
  const [finding] = await runFilterCoverage({ repoRoot: root, env, files: [WORKFLOW] });
  assert.match(finding?.message ?? "", /src\/\*\*/u);
});

test("does nothing when the change cannot affect coverage", async (t) => {
  const { root, commit } = repositoryWith(t, { ...covered, [WORKFLOW]: workflow([".github/**"]) });
  commit({ "src/b": "" });
  assert.deepEqual(await runFilterCoverage({ repoRoot: root, env, files: ["src/b"] }), []);
});

test("does nothing in a repository that does not use the action", async (t) => {
  const { root } = repositoryWith(t, { [WORKFLOW]: "on: push\njobs: {}\n" });
  assert.deepEqual(await runFilterCoverage({ repoRoot: root, env, files: [WORKFLOW] }), []);
});

test("reads a step in a parallel group between other steps", { skip: noCheckout }, async (t) => {
  const grouped = { ...covered, [WORKFLOW]: inParallelGroup(covered[WORKFLOW]) };
  const { root, commit } = repositoryWith(t, grouped);
  commit({ [NEW_ROOT_FILE]: "" });
  const [finding] = await runFilterCoverage({ repoRoot: root, env, files: [NEW_ROOT_FILE] });
  assert.equal(finding?.rule, "uncovered-path");
  assert.match(finding.message, /_typos\.toml/u);

  const patterns = [".github/**", "src/**", NEW_ROOT_FILE];
  commit({ [WORKFLOW]: inParallelGroup(workflow(patterns)) });
  const files = [NEW_ROOT_FILE, WORKFLOW];
  assert.deepEqual(await runFilterCoverage({ repoRoot: root, env, files }), []);
});
