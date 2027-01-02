import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT = fileURLToPath(new URL("time-git-hooks.sh", import.meta.url));
const temp = mkdtempSync(path.join(os.tmpdir(), "time-git-hooks-"));
test.after(() => rmSync(temp, { recursive: true, force: true }));

const bin = path.join(temp, "bin");
const hyperfineCall = path.join(temp, "hyperfine-call");
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  PATH: `${bin}${path.delimiter}${process.env.PATH}`,
};

function run(command, ...args) {
  return spawnSync(command, args, { encoding: "utf8", env });
}

function git(directory, ...args) {
  const identity = ["-c", "user.name=Fixture", "-c", "user.email=fixture@noreply.github.com"];
  const { status, stdout, stderr } = run("git", "-C", directory, ...identity, ...args);
  assert.equal(status, 0, stderr);
  return stdout.trim();
}

function commitFile(directory, name, text = "text\n") {
  mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
  writeFileSync(path.join(directory, name), text);
  git(directory, "add", name);
  git(directory, "commit", "-q", "-m", `test: add ${name}`);
  return git(directory, "rev-parse", "HEAD");
}

function makeShallowRepository() {
  const origin = path.join(temp, "origin");
  const shallow = path.join(temp, "shallow");
  git(temp, "init", "-q", "-b", "main", origin);
  commitFile(origin, "first.txt");
  const base = commitFile(origin, "README.md");
  git(temp, "clone", "-q", "--depth", "1", pathToFileURL(origin).href, shallow);
  commitFile(shallow, "unpushed.txt");
  git(shallow, "checkout", "-q", "--detach", base);
  const change = commitFile(shallow, "changed.txt");
  git(shallow, "checkout", "-q", "--detach", base);
  return { shallow, base, change };
}

function copyScriptWithBudgets(gitHookBudgetMs) {
  const components = path.join(temp, "components");
  for (const component of [
    "check-defaults",
    "performance-regression",
    "lefthook/lib",
    "literal-ban-policy/lib",
    "max-file-lines",
  ])
    cpSync(new URL(`../${component}`, import.meta.url), path.join(components, component), {
      recursive: true,
    });
  const defaultsFile = path.join(components, "check-defaults", "check-defaults.json");
  const defaults = JSON.parse(readFileSync(defaultsFile, "utf8"));
  writeFileSync(defaultsFile, JSON.stringify({ ...defaults, gitHookBudgetMs }));
  return path.join(components, "performance-regression", "time-git-hooks.sh");
}

function stubTimes(times) {
  const results = Object.entries(times).map(([side, median]) => ({
    parameters: { side: { value: side } },
    summary: { time_wall_clock: { median } },
  }));
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "lefthook"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(
    path.join(bin, "hyperfine"),
    `#!/bin/sh\necho "$*" >'${hyperfineCall}'\nprintf '%s\\n' '${JSON.stringify({ results })}'\n`,
    { mode: 0o755 },
  );
}

const { shallow, base, change } = makeShallowRepository();

test("times origin/main of the repository and a commit that no branch of it holds", () => {
  for (const [name, times, expected] of [
    ["equal", { base: 1, change: 1 }, 0],
    ["slower", { base: 1, change: 9 }, 1],
  ]) {
    stubTimes(times);
    const trees = path.join(temp, name);
    const { status, stdout, stderr } = run("bash", SCRIPT, trees, shallow, "origin/main", change);
    assert.equal(status, expected, stdout + stderr);
    assert.equal(git(path.join(trees, "base"), "rev-parse", "main"), base);
    assert.equal(git(path.join(trees, "change"), "rev-parse", "main"), change);
    for (const side of ["base", "change"]) {
      const defaultBranch = git(path.join(trees, side), "symbolic-ref", "refs/remotes/origin/HEAD");
      assert.equal(defaultBranch, "refs/remotes/origin/main", "the push hooks know what is new");
    }
    assert.match(
      readFileSync(hyperfineCall, "utf8"),
      /--parameter-list side base,change .*--parameter-list round 1,/u,
      "hyperfine changes the first parameter fastest, so base and change run in turn",
    );
  }
});

for (const [slowHook, budgets] of [
  ["pre-commit", { "pre-commit": 1000, "pre-push": 3000 }],
  ["pre-push", { "pre-commit": 3000, "pre-push": 1000 }],
]) {
  test(`only the budget of ${slowHook} decides on the notice for ${slowHook}`, () => {
    stubTimes({ base: 2, change: 2 });
    const script = copyScriptWithBudgets(budgets);
    const trees = path.join(temp, `slow-${slowHook}`);
    const { status, stdout, stderr } = run("bash", script, trees, shallow, "origin/main", change);
    assert.equal(status, 0, stdout + stderr);
    assert.deepEqual(
      stdout.split("\n").filter((line) => line.startsWith("NOTICE")),
      [`NOTICE: this computer needs more than the 1 s budget of ${slowHook}.`],
    );
  });
}

function timeWithSettings(settings, file = "automation.json") {
  stubTimes({ base: 2, change: 2 });
  git(shallow, "checkout", "-q", "--detach", base);
  const commit = commitFile(shallow, file, JSON.stringify(settings));
  const script = copyScriptWithBudgets({ "pre-commit": 3000, "pre-push": 1000 });
  const trees = mkdtempSync(path.join(temp, "override-"));
  const { status, stdout, stderr } = run("bash", script, trees, shallow, "origin/main", commit);
  const notices = stdout.split("\n").filter((line) => line.startsWith("NOTICE"));
  return { status, stderr, notices };
}

const noticeOf = (hook, seconds) =>
  `NOTICE: this computer needs more than the ${seconds} s budget of ${hook}.`;

for (const [description, settings, expected, file] of [
  [
    "an override of pre-commit keeps the default of pre-push",
    { checks: { gitHookBudgetMs: { "pre-commit": 1500 } } },
    [noticeOf("pre-commit", 1.5), noticeOf("pre-push", 1)],
  ],
  [
    "overrides of both hooks replace the defaults",
    { checks: { gitHookBudgetMs: { "pre-commit": 1500, "pre-push": 2500 } } },
    [noticeOf("pre-commit", 1.5)],
  ],
  [
    "an override in .github/automation.json counts",
    { checks: { gitHookBudgetMs: { "pre-push": 1500 } } },
    [noticeOf("pre-push", 1.5)],
    ".github/automation.json",
  ],
  [
    "a budget outside checks is ignored",
    { gitHookBudgetMs: { "pre-commit": 1, "pre-push": 0 }, checks: {} },
    [noticeOf("pre-push", 1)],
  ],
]) {
  test(description, () => {
    const { status, stderr, notices } = timeWithSettings(settings, file);
    assert.equal(status, 0, stderr);
    assert.deepEqual(notices, expected);
  });
}

for (const gitHookBudgetMs of [
  { "pre-push": 0 },
  { "pre-push": 1.5 },
  { "pre-push": "1500" },
  { "pre-push": null },
  1500,
  null,
  [1500],
]) {
  test(`the override ${JSON.stringify(gitHookBudgetMs)} is refused`, () => {
    const { status, stderr } = timeWithSettings({ checks: { gitHookBudgetMs } });
    assert.equal(status, 1);
    assert.match(
      stderr,
      /change.automation\.json: checks\.gitHookBudgetMs\["pre-push"\] must be a whole number above 0.* Fix: below checks, write "gitHookBudgetMs": \{ "pre-push": <milliseconds> \}/u,
    );
  });
}
