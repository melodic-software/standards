import assert from "node:assert/strict";
import test from "node:test";

import { ROOT } from "../../distribution/dest-paths-index.mjs";
import { useDirectory, writeFiles } from "../policy-ratchets/test-repository.mjs";
import { runManagedFilesGuard } from "./managed-files-guard.mjs";

const FILE = ".lefthook/repository.yml";
const env = { PREFLIGHT_REPOSITORY: "melodic-software/tools" };

async function findingsOf(t, content, options = {}) {
  const repoRoot = useDirectory(t);
  writeFiles(repoRoot, { [FILE]: content });
  return runManagedFilesGuard({ repoRoot, files: [FILE], env, standardsRoot: ROOT, ...options });
}

const inHook = (text) => `pre-commit:\n  ${text}\n`;
const inJob = (name) =>
  `jobs:\n    - name: standards-lint\n      group:\n        jobs:\n          - name: ${name}\n            exclude: [docs/**]`;
const mentions = [
  ["a protected tag", inHook("exclude_tags: [security]"), "pre-commit.exclude_tags: security"],
  ["the tag as text", inHook("exclude_tags: guardrails"), "pre-commit.exclude_tags: guardrails"],
  ["another of its tags", inHook("exclude_tags: [gitleaks]"), "pre-commit.exclude_tags: gitleaks"],
  ["a tag of its group", inHook("exclude_tags: [lint]"), "pre-commit.exclude_tags: lint"],
  [
    "the name of its group",
    inHook("exclude_tags: [standards-lint]"),
    "pre-commit.exclude_tags: standards-lint",
  ],
  [
    "the name of the outer group",
    inHook("exclude_tags: [standards-pipeline]"),
    "pre-commit.exclude_tags: standards-pipeline",
  ],
  [
    "the preflight job",
    "pre-push:\n  exclude_tags: [standards-pre-push-preflight]\n",
    "pre-push.exclude_tags: standards-pre-push-preflight",
  ],
  ["skip of the hook", "pre-push:\n  skip: true\n", "pre-push.skip"],
  ["only of the hook", inHook("only: [{ ref: never }]"), "pre-commit.only"],
  ["another file list", inHook("files: git ls-files docs"), "pre-commit.files"],
  ["an exclude of everything", inHook('exclude: ["docs/**", "**/*"]'), "pre-commit.exclude: **/*"],
  [
    "a job entry, also in a group",
    inHook(inJob("standards-gitleaks")),
    "pre-commit.jobs: standards-gitleaks",
  ],
];

for (const [name, content, setting] of mentions) {
  test(`the own hook file cannot reach a protected job by ${name}`, async (t) => {
    const [finding, ...others] = await findingsOf(t, content);
    assert.equal(finding?.rule, "protected-hook-job");
    assert.ok(finding.message.startsWith(`'${setting}' `), finding.message);
    assert.match(finding.remediation, /ESCAPE-HATCHES\.md/u);
    assert.deepEqual(others, []);
  });
}

const VALID = `pre-commit:
  exclude_tags: [standards-format-shell-extensionless]
  exclude: ["captures/**"]
  jobs:
    - name: look-at-files
      glob: "*.ts"
      skip: merge
      run: node look.ts
    - name: standards-pipeline
      group:
        jobs:
          - name: standards-lint
            group:
              jobs:
                - name: standards-lint-python
                  exclude: ["**"]
pre-push:
  jobs:
    - name: lint
      run: npm run lint
skip_lfs: false
`;

test("own jobs and exceptions for other shared jobs pass", async (t) => {
  assert.deepEqual(await findingsOf(t, VALID), []);
  assert.deepEqual(await findingsOf(t, ""), []);
});

test("a repository whose lefthook.yml the sync does not manage records its reason in the manifest", async (t) => {
  const closed = { PREFLIGHT_REPOSITORY: "melodic-software/not-in-the-manifest" };
  assert.deepEqual(await findingsOf(t, inHook("skip: true"), { env: closed }), []);
});
