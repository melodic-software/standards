import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { GIT_ENV } from "../policy-ratchets/test-repository.mjs";
import { runCheck } from "./provider.mjs";

const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../..");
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

const homePath = ["", "home", "jdoe", "demo"].join("/");

const NO_COLON_ON_WINDOWS = {
  skip: process.platform === "win32" && "a file name cannot hold a colon",
};

function followAdvice(repo, { remediation }) {
  const command = /, run: (git .+?)\. /u.exec(remediation)?.[1];
  assert.ok(command, remediation);
  return spawnSync("bash", ["-c", command], { cwd: repo, env: GIT_ENV }).status;
}

const hasGhPreflight = spawnSync("gh", ["preflight", "version"]).status === 0;
const NEEDS_GH_PREFLIGHT = {
  skip: !process.env.CI && !hasGhPreflight && "not installed: gh preflight",
};
const CHECKS_OF_OTHER_TOOLS = ["typos", "yamllint"];
const SKIP_ADVICE =
  /: (gh preflight check --skip [\w-]+)\.?(?: Every other check that reports ([\w-]+) belongs in the same --skip, joined by commas\.)?$/u;

function useOwnChecks(t, repo) {
  const settings = path.join(makeFolder(t), "gh-preflight");
  mkdirSync(settings);
  const providerManifests = [path.join(import.meta.dirname, "manifest.json")];
  writeFileSync(path.join(settings, "config.json"), JSON.stringify({ providerManifests }));
  const disabledChecks = CHECKS_OF_OTHER_TOOLS;
  writeFileSync(path.join(repo, ".preflight.json"), JSON.stringify({ disabledChecks }));
  const env = { ...GIT_ENV, XDG_CONFIG_HOME: path.dirname(settings), GH_PREFLIGHT_PROVIDERS: "" };
  return (command) => spawnSync("bash", ["-c", command], { cwd: repo, env, encoding: "utf8" });
}

function readProblems({ stdout, stderr }) {
  assert.match(stdout, /^\{/u, stderr);
  const findings = JSON.parse(stdout).results.flatMap((result) => result.diagnostics);
  return findings.filter((item) => item.severity === "error");
}

function makeSkipCommand({ checkId, remediation }, problems) {
  const [, command, sharedRule] = SKIP_ADVICE.exec(remediation) ?? [];
  assert.equal(command, `gh preflight check --skip ${checkId}`, remediation);
  const named = problems.filter((item) => item.checkId === checkId || item.rule === sharedRule);
  return `gh preflight check --skip ${named.map((item) => item.checkId).join(",")}`;
}

const NO_BASE_CASES = {
  "a new repository on trunk without a remote": { make: makeTrunk },
  "a new repository on trunk with an empty origin": {
    make(t) {
      const repo = makeTrunk(t);
      const empty = makeFolder(t);
      git(empty, "init", "-q", "--bare");
      git(repo, "remote", "add", "origin", pathToFileURL(empty).href);
      return repo;
    },
  },
  "a remote that is not named origin": {
    make(t) {
      const repo = cloneBranch(t, makeOrigin(t));
      git(repo, "remote", "rename", "origin", "upstream");
      return repo;
    },
  },
  "a clone of a shallow clone": {
    make(t) {
      const shallow = cloneBranch(t, makeOrigin(t), "--depth=1", "--no-single-branch");
      git(shallow, "switch", "-q", "-c", "main", "origin/main");
      return cloneBranch(t, shallow, "--no-single-branch");
    },
    advice: "git fetch --unshallow origin",
  },
  "a clone of one branch": {
    make: (t) => cloneBranch(t, makeOrigin(t)),
    advice: "git fetch origin refs/heads/main:refs/remotes/origin/main",
    isRepaired: true,
  },
  "a clone of one branch of a repository on master": {
    make(t) {
      const origin = makeOrigin(t);
      git(origin, "branch", "-m", "master");
      return cloneBranch(t, origin);
    },
    advice: "git fetch origin refs/heads/master:refs/remotes/origin/master",
    isRepaired: true,
  },
  "a branch that shares no commit with main": {
    make(t) {
      const repo = makeRepository(t);
      git(repo, "switch", "-q", "--orphan", "separate");
      commitFile(repo, "app.js", "export const value = 1;\n");
      return repo;
    },
    advice: "git rebase --root --onto main",
    isRepaired: true,
  },
};

function makeTrunk(t) {
  const repo = makeRepository(t);
  git(repo, "branch", "-m", "trunk");
  return repo;
}

function makeOrigin(t) {
  const origin = makeRepository(t);
  git(origin, "switch", "-q", "-c", "change");
  commitFile(origin, "app.js", "export const value = 1;\n");
  git(origin, "switch", "-q", "main");
  commitFile(origin, "main.js", "export const main = 1;\n");
  return origin;
}

function cloneBranch(t, origin, ...options) {
  const repo = path.join(makeFolder(t), "clone");
  const args = ["--single-branch", ...options, "-b", "change", pathToFileURL(origin).href, repo];
  git(origin, "clone", "-q", ...args);
  return repo;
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
      assert.doesNotMatch(problem.remediation, /provider\.mjs|git fetch/u);
    }
    const [problem] = notRun(await run("unrelated"));
    followAdvice(repo, problem);
    assert.deepEqual(await run("unrelated"), []);
  });

  for (const [clone, depth] of [
    ["shallow", ["--depth=1"]],
    ["full", []],
  ]) {
    test(`${checkId} fails in a ${clone} clone of one branch until its base is fetched`, async (t) => {
      const origin = makeRepository(t);
      git(origin, "switch", "-q", "-c", "change");
      commitFile(origin, "app.js", "export const value = 1;\n");
      git(origin, "switch", "-q", "main");
      commitFile(origin, "main.js", "export const main = 1;\n");
      const url = pathToFileURL(origin).href;
      for (const baseRef of [undefined, "origin/main"]) {
        const repo = path.join(makeFolder(t), "clone");
        git(origin, "clone", "-q", ...depth, "--single-branch", "-b", "change", url, repo);
        const run = () => runCheck({ checkId, repoRoot: repo, files: ["app.js"], baseRef });
        const [problem, ...others] = notRun(await run());
        assert.deepEqual(others, []);
        assert.equal(problem?.rule, "no-merge-base");
        followAdvice(repo, problem);
        assert.deepEqual(await run(), []);
      }
    });
  }

  for (const [name, { make, advice, isRepaired = false }] of Object.entries(NO_BASE_CASES)) {
    test(`${checkId} gives a way out in ${name}`, async (t) => {
      const repo = make(t);
      const run = () => runCheck({ checkId, repoRoot: repo, files: ["app.js"] });
      const [problem, ...others] = notRun(await run());
      assert.deepEqual(others, []);
      assert.equal(problem?.rule, "no-merge-base");
      assert.equal(/run: (git .+?)\. /u.exec(problem.remediation)?.[1], advice);
      if (advice) followAdvice(repo, problem);
      assert.equal(notRun(await run()).length, isRepaired ? 0 : 1);
    });
  }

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
    const [problem] = notRun(await run());
    assert.equal(problem?.rule, "no-merge-base");
    followAdvice(clone, problem);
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

for (const [name, { make, advice, isRepaired = false }] of Object.entries(NO_BASE_CASES)) {
  test(`one command leaves out every check without a base in ${name}`, NEEDS_GH_PREFLIGHT, (t) => {
    const repo = make(t);
    const run = useOwnChecks(t, repo);
    const findProblems = () => readProblems(run("gh preflight check --json"));
    const leaveOut = (problems) => {
      const reported = problems.map((item) => item.checkId);
      for (const checkId of CHECKS) assert.ok(reported.includes(checkId), reported.join());
      const commands = new Set(problems.map((problem) => makeSkipCommand(problem, problems)));
      for (const command of commands) {
        const { status, stdout } = run(command);
        assert.equal(status, 0, stdout);
        assert.match(stdout, /^gh-preflight check: ok/u);
        for (const checkId of reported) assert.ok(!stdout.includes(checkId), stdout);
      }
    };

    const problems = findProblems();
    leaveOut(problems);
    if (!advice) return;
    followAdvice(repo, problems[0]);
    if (isRepaired) assert.deepEqual(findProblems(), []);
    else leaveOut(findProblems());
  });
}

const longFile = (count) => "export const value = 1;\n".repeat(count);
const editorConfig = readFileSync(path.join(STANDARDS_ROOT, ".editorconfig"), "utf8");
const managed = {
  checkId: "managed-files-guard",
  file: ".editorconfig",
  committed: "root = false\n",
  env: { ...process.env, PREFLIGHT_REPOSITORY: "melodic-software/.github" },
  rule: "managed-file-edit",
};

for (const { checkId, given = "", file, committed, uncommitted, rule, ...options } of [
  {
    checkId: "policy-ratchets",
    file: "app.js",
    committed: "// eslint-disable-next-line no-console\nconsole.log(1);\n",
    rule: "no-suppression-growth",
  },
  {
    checkId: "max-file-lines",
    file: "app.js",
    committed: longFile(6000),
    rule: "max-file-lines-exceeded",
  },
  { ...managed, given: " without a list of files", files: null },
  { ...managed, given: " with a copy that is not committed", uncommitted: editorConfig },
]) {
  test(`${checkId}${given} fails in a clone of one branch until its base is fetched`, async (t) => {
    const origin = makeRepository(t);
    commitFile(origin, file, "first\n");
    git(origin, "switch", "-q", "-c", "change");
    commitFile(origin, file, committed);
    git(origin, "switch", "-q", "main");
    const repo = cloneBranch(t, origin);
    if (uncommitted) writeFileSync(path.join(repo, file), uncommitted);

    const run = () => runCheck({ checkId, repoRoot: repo, files: [file], ...options });
    const [problem, ...others] = notRun(await run());
    assert.deepEqual(others, []);
    assert.equal(problem?.rule, "no-merge-base");
    followAdvice(repo, problem);
    const findings = await run();
    assert.deepEqual(
      findings.map((item) => [item.rule, item.file]),
      [[rule, file]],
    );
  });
}

for (const checkId of [...CHECKS, "policy-ratchets", "max-file-lines"]) {
  test(`${checkId} without a default branch uses the base of gh preflight, but not HEAD`, async (t) => {
    const repo = makeTrunk(t);
    const base = git(repo, "rev-parse", "HEAD");
    commitFile(repo, "app.js", "export const value = 1;\n");
    const run = (GH_PREFLIGHT_BASE_REF) => {
      const env = { ...process.env, GH_PREFLIGHT_BASE_REF };
      return runCheck({ checkId, repoRoot: repo, files: ["app.js"], env });
    };
    assert.deepEqual(await run(base), []);
    assert.equal(notRun(await run("HEAD"))[0]?.rule, "no-merge-base");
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
  writeFileSync(path.join(repo, file), `cd ${homePath}\n`);
  const findings = await runCheck({ checkId: "pre-commit-content", repoRoot: repo, files: [file] });
  assert.deepEqual(
    findings.map((item) => [item.file, item.line]),
    [[file, 1]],
  );
});

test(
  "pre-commit-content places a finding whatever the name of the file",
  NO_COLON_ON_WINDOWS,
  async (t) => {
    for (const file of ["a: b.txt", " lead.txt", "l:12: x.txt", "guardrails:x.txt", "a\\b.txt"]) {
      const repo = makeRepository(t);
      writeFileSync(path.join(repo, file), `cd ${homePath}\n`);
      const run = (files) => runCheck({ checkId: "pre-commit-content", repoRoot: repo, files });
      const listed = [file.trim().replaceAll("\\", "/")];
      const findings = await run(listed);
      assert.deepEqual(
        findings.map((item) => [item.file.trim(), item.line]),
        [[...listed, 1]],
      );
      assert.deepEqual(await run(["app.js"]), []);
    }
  },
);

test("pre-commit-content keeps the file of a finding with and without a line number", async (t) => {
  const repo = makeRepository(t);
  const finding = "secret or credential pattern:";
  const inPath = "secret or credential pattern in the path:";
  for (const [printed, file, line] of [
    [`notes.md:7: ${finding} GitHub PAT`, "notes.md", 7],
    [`notes.md: ${inPath} GitHub PAT`, "notes.md", undefined],
    [`notes:7: ${inPath} GitHub PAT`, "notes:7", undefined],
  ]) {
    const env = standIn(
      t,
      "bash",
      `case "$1" in */pre-commit-content.sh) echo '${printed}' >&2; echo 'guardrails: remove the secrets' >&2; exit 1 ;; esac\nexec "$real" "$@"`,
    );
    const options = { checkId: "pre-commit-content", repoRoot: repo, files: [file], env };
    const findings = await runCheck(options);
    assert.deepEqual(
      findings.map((item) => [item.file, item.line]),
      [[file, line]],
    );
  }
});

test(
  "pre-commit-content reports a finding that it cannot place without a file",
  NO_COLON_ON_WINDOWS,
  async (t) => {
    const repo = makeRepository(t);
    const file = "a:1: machine-specific path (b).txt";
    writeFileSync(path.join(repo, file), `cd ${homePath}\n`);
    const options = { checkId: "pre-commit-content", repoRoot: repo, files: [file] };
    const [problem, ...others] = notRun(await runCheck(options));
    assert.deepEqual(others, []);
    assert.ok(problem?.message.includes(file), problem?.message);
  },
);

test(
  "comment-lint reports the finding of a file with a colon in its name",
  NO_COLON_ON_WINDOWS,
  async (t) => {
    for (const [file, place] of [
      ["g:x.js", "g:x.js"],
      [" lead.js", " lead.js"],
      ["l:12: x.js", undefined],
    ]) {
      const repo = makeRepository(t);
      writeFileSync(path.join(repo, file), "// Set value to one\nexport const value = 1;\n");
      const options = { checkId: "comment-lint", repoRoot: repo, files: [file.trim()] };
      const findings = await runCheck(options);
      assert.deepEqual(
        findings.map((item) => [item.rule, item.file]),
        [["comment-policy", place]],
      );
      assert.match(
        findings[0].message,
        /comment outside the necessary posture: .*clearer name, type or structure, .*a test or a check .*an issue; .*the link to it/u,
      );
      assert.equal(findings[0].remediation, undefined);
    }
  },
);

test("comment-lint fails when its script exits with the code for findings but names none", async (t) => {
  const repo = makeRepository(t);
  writeFileSync(path.join(repo, "app.js"), "export const value = 1;\n");
  const env = standIn(
    t,
    "bash",
    'case "$1" in */comment-lint.sh) echo "stopped here" >&2; exit 1 ;; esac\nexec "$real" "$@"',
  );
  const options = { checkId: "comment-lint", repoRoot: repo, files: ["app.js"], env };
  assert.match(notRun(await runCheck(options))[0]?.message ?? "", /exit 1\): stopped here/u);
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

const PINNED_PYGMENTS = /^pygments==([^\s;\\]+)/mu.exec(
  readFileSync(
    path.join(STANDARDS_ROOT, "components/lefthook/comment-lint/requirements.txt"),
    "utf8",
  ),
)[1];
const PYGMENTS_VERSION = "import pygments; print(pygments.__version__)";
const pygmentsOnPath = spawnSync("python3", ["-c", PYGMENTS_VERSION], { encoding: "utf8" });
const NEEDS_PINNED_PYGMENTS = {
  skip:
    !process.env.CI &&
    pygmentsOnPath.stdout?.trim() !== PINNED_PYGMENTS &&
    `python3 has no pygments ${PINNED_PYGMENTS}`,
};

test(
  "comment-lint judges where the repository's own python3 comes first",
  NEEDS_PINNED_PYGMENTS,
  async (t) => {
    const repo = makeRepository(t);
    writeFileSync(path.join(repo, "app.js"), "// Set value to one\nexport const value = 1;\n");
    const own = path.join(makeFolder(t), "own");
    execFileSync("python3", ["-m", "venv", "--without-pip", own]);
    const env = {
      ...process.env,
      PATH: `${path.join(own, "bin")}${path.delimiter}${process.env.PATH}`,
    };
    assert.equal(spawnSync("python3", ["-c", "import pygments"], { env }).status, 1);
    const options = { checkId: "comment-lint", repoRoot: repo, files: ["app.js"], env };
    const findings = await runCheck(options);
    assert.deepEqual(
      findings.map(({ file, line, severity }) => ({ file, line, severity })),
      [{ file: "app.js", line: 1, severity: "error" }],
    );
  },
);
