import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { loadFixtureVocabulary } from "./fixture-vocabulary.mjs";
import { lintRepository } from "./naming-lint.mjs";
import { originRepository } from "./origin-repository.mjs";

const vocabulary = await loadFixtureVocabulary();
const ANALYZER = path.join(import.meta.dirname, "naming-lint.mjs");
const WORKFLOW = `name: Unstaged Name
on: workflow_dispatch
permissions: {}
jobs:
  run-checks:
    name: Run Checks
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`;
const LOCAL_ENVIRONMENT = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(?:GIT_|GITHUB_)/u.test(name)),
);

async function temporaryDirectory(t, files) {
  const root = await mkdtemp(path.join(tmpdir(), "naming-lint-clone-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  return root;
}

const gitIn =
  (root) =>
  (...args) =>
    execFileSync("git", ["-C", root, ...args], { env: LOCAL_ENVIRONMENT });

test("the origin remote names the repository, and no remote names none", async (t) => {
  const root = await temporaryDirectory(t, {});
  const git = gitIn(root);
  assert.equal(originRepository(root), "", "no Git repository");
  git("init", "--quiet");
  assert.equal(originRepository(root), "", "no origin remote");
  git("remote", "add", "origin", "https://github.com/example-owner/example.repo");
  for (const url of [
    "https://github.com/example-owner/example.repo",
    "https://github.com/example-owner/example.repo.git",
    "https://github.com/example-owner/example.repo/",
    "git@github.com:example-owner/example.repo.git",
    "ssh://git@github.com/example-owner/example.repo.git",
  ]) {
    git("remote", "set-url", "origin", url);
    assert.equal(originRepository(root), "example-owner/example.repo", url);
  }
});

test("a local run takes the repository from the clone unless it is given one", async (t) => {
  const file = ".github/workflows/unstaged-name.yml";
  const exemption = {
    path: file,
    repository: "example-owner/example.repo",
    rules: ["workflow-filename"],
    reason: "Names one repository.",
  };
  const root = await temporaryDirectory(t, {
    [file]: WORKFLOW,
    "vocabulary.json": JSON.stringify({ ...vocabulary, exemptions: [exemption] }),
  });
  const git = gitIn(root);
  git("init", "--quiet");
  git("remote", "add", "origin", "https://github.com/example-owner/example.repo");
  const lint = (environment, ...extra) => {
    const options = ["--root", root, "--mode", "enforcing", "--format", "json", ...extra];
    const { stdout } = spawnSync(
      process.execPath,
      [ANALYZER, "--vocabulary", path.join(root, "vocabulary.json"), ...options],
      { encoding: "utf8", env: { ...LOCAL_ENVIRONMENT, ...environment } },
    );
    return JSON.parse(stdout).findings.map((item) => `${item.rule} ${item.file}`);
  };
  const otherRepository = "example-owner/other";
  const withoutExemption = [`workflow-filename ${file}`];

  assert.deepEqual(lint({ GIT_DIR: path.join(root, "absent") }), []);
  assert.deepEqual(lint({ GITHUB_REPOSITORY: otherRepository }), withoutExemption);
  assert.deepEqual(lint({}, "--repository", otherRepository), withoutExemption);
});

test("yaml-platform-boundary skips linked worktrees and nothing else under .claude", async (t) => {
  const root = await temporaryDirectory(t, {
    ".claude/worktrees/some-branch/.github/workflows/pr-run-checks.yml": WORKFLOW,
    ".claude/settings.yml": "key: value\n",
    ".claude/plugins/worktrees/config.yml": "key: value\n",
    "tools/.claude/worktrees/config.yml": "key: value\n",
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(findings.map((item) => `${item.rule} ${item.file}`).sort(), [
    "yaml-platform-boundary .claude/plugins/worktrees/config.yml",
    "yaml-platform-boundary .claude/settings.yml",
    "yaml-platform-boundary tools/.claude/worktrees/config.yml",
  ]);
});

test("yaml-platform-boundary accepts the two chezmoi sources of the GitHub CLI config.yml and no other", async (t) => {
  const root = await temporaryDirectory(t, {
    "dot_config/gh/modify_config.yml": "key: value\n",
    "AppData/Roaming/GitHub CLI/modify_config.yml": "key: value\n",
    "dot_config/gh/modify_hosts.yml": "key: value\n",
    "dot_config/other/modify_config.yml": "key: value\n",
    "home/dot_config/gh/modify_config.yml": "key: value\n",
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(findings.map((item) => `${item.rule} ${item.file}`).sort(), [
    "yaml-platform-boundary dot_config/gh/modify_hosts.yml",
    "yaml-platform-boundary dot_config/other/modify_config.yml",
    "yaml-platform-boundary home/dot_config/gh/modify_config.yml",
  ]);
});
