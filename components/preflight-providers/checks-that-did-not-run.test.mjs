import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { GIT_ENV } from "../policy-ratchets/test-repository.mjs";
import { runCheck } from "./provider.mjs";

const CHECKS = ["pre-commit-content", "comment-lint"];
const REPORT_POLICY = "comment_lint: report\ncomment_posture: necessary\n";
const BLOCK_POLICY = "comment_lint: block\ncomment_posture: necessary\n";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: "pipe" }).trim();

const realTool = (name) =>
  execFileSync("bash", ["-c", 'type -P "$1"', "_", name], { encoding: "utf8" }).trim();

function makeFolder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "preflight-did-not-run-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function commitFile(repo, file, text) {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), text);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", `chore: change ${file}`);
}

function makeRepository(t, policy = BLOCK_POLICY) {
  const repo = path.join(makeFolder(t), "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test User");
  commitFile(repo, "docs/conventions/comment-policy.yaml", policy);
  return repo;
}

function standIn(t, name, script) {
  const dir = makeFolder(t);
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\nreal='${realTool(name)}'\n${script}\n`);
  chmodSync(file, 0o755);
  return { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
}

const notRun = (findings) => findings.filter((item) => item.severity === "error" && !item.file);

for (const checkId of CHECKS) {
  test(`${checkId} fails when the base shares no commit with HEAD and says what to do`, async (t) => {
    const repo = makeRepository(t);
    git(repo, "switch", "-q", "--orphan", "unrelated");
    commitFile(repo, "other.txt", "other\n");
    git(repo, "switch", "-q", "main");
    git(repo, "switch", "-q", "-c", "change");
    commitFile(repo, "app.js", "export const value = 1;\n");

    const run = (baseRef) => runCheck({ checkId, repoRoot: repo, files: ["app.js"], baseRef });
    assert.deepEqual(await run("main"), []);
    for (const baseRef of ["no-such-branch", "unrelated"]) {
      const [problem, ...others] = notRun(await run(baseRef));
      assert.deepEqual(others, []);
      assert.equal(problem.rule, "no-merge-base");
      assert.ok(problem.message.includes(`'${baseRef}'`), problem.message);
      assert.match(problem.remediation, /git fetch --unshallow.*--base/u);
    }
  });

  test(`${checkId} fails in a clone without the commits it needs and passes once they are there`, async (t) => {
    const origin = makeRepository(t);
    commitFile(origin, "main.js", "export const main = 1;\n");
    git(origin, "switch", "-q", "-c", "change", "HEAD~1");
    commitFile(origin, "app.js", "export const value = 1;\n");
    const clone = path.join(makeFolder(t), "clone");
    const url = pathToFileURL(origin).href;
    git(origin, "clone", "-q", "--depth=1", "--no-single-branch", url, clone);

    const run = () =>
      runCheck({ checkId, repoRoot: clone, files: ["app.js"], baseRef: "origin/main" });
    assert.equal(notRun(await run())[0]?.rule, "no-merge-base");
    git(clone, "fetch", "-q", "--unshallow", "origin");
    assert.deepEqual(await run(), []);
  });

  test(`${checkId} has no committed changes to check before the first commit`, async (t) => {
    const repo = makeFolder(t);
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(path.join(repo, "app.js"), "export const value = 1;\n");
    assert.deepEqual(await runCheck({ checkId, repoRoot: repo, files: ["app.js"] }), []);
  });

  test(`${checkId} fails with the message of a script that stops early`, async (t) => {
    const repo = makeRepository(t);
    writeFileSync(path.join(repo, "app.js"), "export const value = 1;\n");
    const env = { ...process.env, TMPDIR: path.join(repo, "missing") };
    const [problem] = notRun(await runCheck({ checkId, repoRoot: repo, files: ["app.js"], env }));
    assert.match(problem?.message ?? "", /could not write to a temp directory/u);
    assert.match(problem.remediation, /Correct the cause/u);
  });

  test(`${checkId} fails when its script is killed`, async (t) => {
    const repo = makeRepository(t);
    writeFileSync(path.join(repo, "app.js"), "export const value = 1;\n");
    const env = standIn(
      t,
      "bash",
      'case "$1" in */pre-commit-content.sh | */comment-lint.sh) kill -9 $$ ;; esac\nexec "$real" "$@"',
    );
    const [problem] = notRun(await runCheck({ checkId, repoRoot: repo, files: ["app.js"], env }));
    assert.match(problem?.message ?? "", /SIGKILL/u);
  });
}

test("pre-commit-content fails when Git cannot list the changed lines", async (t) => {
  const repo = makeRepository(t);
  writeFileSync(path.join(repo, "app.js"), "export const value = 1;\n");
  git(repo, "add", ".");
  const env = standIn(t, "git", 'case " $* " in *" -U0 "*) exit 128 ;; esac\nexec "$real" "$@"');
  const options = { checkId: "pre-commit-content", repoRoot: repo, files: ["app.js"], env };
  const [problem] = notRun(await runCheck(options));
  assert.match(problem?.message ?? "", /git exited 128 while .*not fully checked/u);
});

test("pre-commit-content keeps a finding whose file name is withheld", async (t) => {
  const repo = makeRepository(t);
  const file = `docs/${["ghp", "A".repeat(36)].join("_")}.txt`;
  writeFileSync(path.join(repo, file), "clean\n");
  const findings = await runCheck({ checkId: "pre-commit-content", repoRoot: repo, files: [file] });
  assert.match(notRun(findings)[0]?.message ?? "", /rename it/u);
});

test("pre-commit-content keeps the findings of a file named like its script", async (t) => {
  const repo = makeRepository(t);
  const file = "pre-commit-content.sh";
  writeFileSync(path.join(repo, file), `cd ${["", "home", "jdoe", "demo"].join("/")}\n`);
  const findings = await runCheck({ checkId: "pre-commit-content", repoRoot: repo, files: [file] });
  assert.deepEqual(
    findings.map((item) => [item.file, item.line]),
    [[file, 1]],
  );
});

test("pre-commit-content fails when it cannot read the findings of its script", {
  skip: process.platform === "win32" && "a file name cannot hold a colon",
}, async (t) => {
  const repo = makeRepository(t);
  const file = "guardrails:x.txt";
  writeFileSync(path.join(repo, file), `cd ${["", "home", "jdoe", "demo"].join("/")}\n`);
  const options = { checkId: "pre-commit-content", repoRoot: repo, files: [file] };
  assert.equal(notRun(await runCheck(options)).length, 1);
});

test("comment-lint reports its findings and fails when it could not judge every file", async (t) => {
  const repo = makeRepository(t, REPORT_POLICY);
  writeFileSync(path.join(repo, "app.js"), "// Set value to one\nexport const value = 1;\n");
  const env = standIn(
    t,
    "python3",
    '[ "$1" != -c ] || exit 0\necho "app.js:1: comment outside the necessary posture"\nexit 5',
  );
  const options = { checkId: "comment-lint", repoRoot: repo, files: ["app.js"], env };
  const findings = await runCheck(options);
  assert.ok(findings.some((item) => item.file === "app.js" && item.severity === "warning"));
  assert.match(notRun(findings)[0]?.message ?? "", /comment-lint\.py exited 5/u);
});
