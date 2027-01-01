import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { after, test } from "node:test";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "check-caller-tests-"));
after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const identity = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.com"];
  const settings = [...identity, "-c", "commit.gpgsign=false"];
  execFileSync("git", [...settings, ...args], { cwd, stdio: "pipe" });
}

function commitFiles(directory: string, files: Readonly<Record<string, string>>): void {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(directory, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  git(directory, "init", "--quiet", "--initial-branch=main");
  git(directory, "add", "--all");
  git(directory, "commit", "--quiet", "--allow-empty", "--message=fixture");
}

const LABEL = "components/rule/label.txt";
const EXPECTS_OLD = `grep -q old "$REAL_STANDARDS_ROOT/${LABEL}" || { echo "want old"; exit 1; }\n`;
const EXPECTS_OLD_IN_POWERSHELL = `if ((Get-Content "$env:REAL_STANDARDS_ROOT/${LABEL}") -ne 'old') { exit 1 }\n`;
const EXPECTS_FETCHED_OLD = `import { execFileSync } from "node:child_process";
// The tests of ci-workflows get standards with download-standards/checkout.sh.
const args = ["-C", process.env.STANDARDS_URL, "show", "main:${LABEL}"];
if (execFileSync("git", args, { encoding: "utf8" }) !== "old") throw new Error("want old");
`;

function check(change: Readonly<Record<string, string>>, tests: Readonly<Record<string, string>>) {
  const root = fs.mkdtempSync(path.join(work, "case-"));
  const standards = path.join(root, "standards");
  const ciWorkflows = path.join(root, "ci-workflows");
  commitFiles(standards, { [LABEL]: "old", "README.md": "old" });
  git(standards, "remote", "add", "origin", "https://github.com/octo/standards");
  git(standards, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitFiles(standards, change);
  commitFiles(ciWorkflows, {
    ".github/scripts/with-test-git-settings.sh": 'exec "$@"\n',
    ...tests,
  });
  const script = path.join(import.meta.dirname, "check-caller-tests.ts");
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  return spawnSync(process.execPath, [script], {
    cwd: standards,
    encoding: "utf8",
    env: { ...env, BASE_REF: "refs/heads/main", CI_WORKFLOWS_DIR: ciWorkflows, RUNNER_TEMP: root },
  });
}

test("a change that breaks a test of ci-workflows fails and names the test and its output", () => {
  const { status, stdout, stderr } = check(
    { [LABEL]: "new" },
    {
      "a.test.sh": EXPECTS_OLD,
      "b.test.mjs": EXPECTS_FETCHED_OLD,
      "c.test.sh": "exit 1\n",
      "d.test.ps1": EXPECTS_OLD_IN_POWERSHELL,
    },
  );
  assert.equal(status, 1, stderr);
  assert.match(stdout, /want old\n::error title=Callers::This change breaks a\.test\.sh in/u);
  assert.match(stdout, /^::error title=Callers::This change breaks b\.test\.mjs in/mu);
  assert.match(stdout, /^::error title=Callers::This change breaks d\.test\.ps1 in/mu);
  assert.doesNotMatch(stdout, /c\.test\.sh/u);
});

test("a test that looks at the remote sees the address of standards, not the path of a copy", () => {
  const readsRemote = `[ "$(git -C "$REAL_STANDARDS_ROOT" remote get-url origin)" = https://github.com/octo/standards ]\n`;
  const { status, stdout, stderr } = check({ [LABEL]: "new" }, { "a.test.sh": readsRemote });
  assert.equal(status, 0, stderr);
  assert.equal(stdout, "a.test.sh: passes\n");
});

test("a test that fails without the change too only warns", () => {
  const broken = `echo broken; ${EXPECTS_OLD.replaceAll("old", "other")}`;
  const { status, stdout, stderr } = check({ [LABEL]: "new" }, { "a.test.sh": broken });
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^::warning title=Callers::a\.test\.sh .* with and without this change/mu);
});

test("no test that reads standards is an error, because the check would prove nothing", () => {
  const { status, stdout } = check({ [LABEL]: "new" }, { "c.test.sh": "exit 1\n" });
  assert.equal(status, 1);
  assert.match(stdout, /^::error title=Callers::No test in .* reads standards/mu);
});

test("a change to documents runs no test", () => {
  const { status, stdout, stderr } = check({ "README.md": "new" }, { "a.test.sh": "exit 1\n" });
  assert.equal(status, 0, stderr);
  assert.equal(stdout, "");
});
