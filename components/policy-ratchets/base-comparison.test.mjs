import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  collectChanges,
  collectGitBinaryPaths,
  parseArguments,
  runPolicyRatchets,
} from "./check-policy-ratchets.mjs";
import {
  automation,
  commitFiles,
  functionOf,
  git,
  removeObject,
  useDirectory,
  usePullRequest,
  useRepository,
  writeFiles,
} from "./test-repository.mjs";

const BASE_CONFIG_SOURCE = "refs/remotes/origin/main:automation.json";
const autoWithMaxParams = (maxParams) => automation({ mode: "auto", maxParams });

function blockingPairs(result) {
  return result.blockingFindings.map((finding) => [finding.rule, finding.file]);
}

function messageOf(run) {
  try {
    run();
  } catch (error) {
    return error.message;
  }
  return "";
}

for (const file of ["automation.json", "src/a.js"]) {
  test(`an unreadable base ${file} fails the check until the stated refetch restores it`, (t) => {
    const { parent, rootDir: upstream } = useRepository(t);
    commitFiles(upstream, { "automation.json": autoWithMaxParams(2), "src/a.js": functionOf(4) });
    const rootDir = path.join(parent, "clone");
    git(parent, "init", "-q", "-b", "feature", rootDir);
    git(rootDir, "remote", "add", "origin", upstream);
    git(rootDir, "fetch", "-q", "origin");
    git(rootDir, "reset", "-q", "--hard", "origin/main");
    commitFiles(rootDir, { "automation.json": autoWithMaxParams(3), "src/a.js": functionOf(5) });
    removeObject(rootDir, `origin/main:${file}`);

    const run = () => runPolicyRatchets({ rootDir, baseRef: "main" });
    const message = messageOf(run);
    assert.match(message, /^git cat-file blob [0-9a-f]{40} failed in /u);
    assert.match(message, /\. Fix: \S.*\. Not a fix: \S.*\.$/u);

    const refetch = /git (fetch --refetch origin) restores/u.exec(message);
    git(rootDir, ...refetch[1].split(" "));
    assert.deepEqual(blockingPairs(run()), [["max-params", "src/a.js"]]);
  });
}

test("a directory that git cannot list fails the check", (t) => {
  const rootDir = useDirectory(t);
  assert.match(
    messageOf(() => runPolicyRatchets({ rootDir })),
    /^git ls-files -z failed in .*not a git repository/u,
  );
});

test("a base config that is a symbolic link fails the check", (t) => {
  const rootDir = usePullRequest(t, {
    base: { "settings.json": automation({}), "automation.json": { symlink: "settings.json" } },
    head: {},
  });
  assert.match(
    messageOf(() => runPolicyRatchets({ rootDir, baseRef: "main" })),
    /origin\/main:automation\.json has mode 120000.*\. Fix: \S.*\. Not a fix: \S.*\.$/u,
  );
});

for (const baseRef of ["main", "origin/main", "refs/heads/main", "refs/remotes/origin/main"]) {
  test(`base ref ${baseRef} means the fetched branch, not a tag or local branch`, (t) => {
    const rootDir = usePullRequest(t, {
      base: { "automation.json": automation({ maxParams: 2 }) },
      head: { "automation.json": automation({ maxParams: 9 }), "src/a.js": functionOf(4) },
    });
    git(rootDir, "branch", "-f", "main", "HEAD");
    git(rootDir, "tag", "main");
    git(rootDir, "tag", "origin/main");
    const result = runPolicyRatchets({ rootDir, baseRef });
    assert.equal(result.configSource, BASE_CONFIG_SOURCE);
    assert.deepEqual(blockingPairs(result), [["max-params", "src/a.js"]]);
  });
}

test("a scan rooted in a subdirectory still sees what changed", (t) => {
  const rootDir = usePullRequest(t, {
    base: { "sub/automation.json": autoWithMaxParams(3), "sub/a.js": functionOf(1) },
    head: { "sub/a.js": functionOf(4) },
  });
  const result = runPolicyRatchets({ rootDir: path.join(rootDir, "sub"), baseRef: "main" });
  assert.deepEqual(blockingPairs(result), [["max-params", "a.js"]]);
});

function useDivergedHistory(t, { oldLimit, newLimit, changedParams }) {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, {
    "automation.json": autoWithMaxParams(oldLimit),
    "src/untouched.js": functionOf(4),
    "src/changed.js": functionOf(2),
  });
  git(rootDir, "checkout", "-q", "-b", "feature");
  commitFiles(rootDir, { "src/changed.js": functionOf(changedParams) });
  git(rootDir, "checkout", "-q", "main");
  commitFiles(rootDir, {
    "automation.json": autoWithMaxParams(newLimit),
    "src/untouched.js": functionOf(2),
  });
  git(rootDir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(rootDir, "checkout", "-q", "feature");
  return rootDir;
}

test("a repair on the moving base does not fail a branch that never touched that file", (t) => {
  const rootDir = useDivergedHistory(t, { oldLimit: 3, newLimit: 3, changedParams: 3 });
  const result = runPolicyRatchets({ rootDir, baseRef: "main" });
  assert.deepEqual(blockingPairs(result), []);
  assert.deepEqual(
    result.advisoryFindings.map((finding) => finding.file),
    ["src/untouched.js"],
  );
});

test("a limit tightened on the moving base holds for the files the branch changed", (t) => {
  const rootDir = useDivergedHistory(t, { oldLimit: 5, newLimit: 3, changedParams: 4 });
  const result = runPolicyRatchets({ rootDir, baseRef: "main" });
  assert.equal(result.configSource, BASE_CONFIG_SOURCE);
  assert.deepEqual(blockingPairs(result), [["max-params", "src/changed.js"]]);
});

test("a shallow checkout of a pull request merge compares with its first parent", (t) => {
  const { parent, rootDir: upstream } = useRepository(t);
  const oldBase = commitFiles(upstream, {
    "automation.json": autoWithMaxParams(5),
    "src/untouched.js": functionOf(4),
    "src/changed.js": functionOf(2),
  });
  git(upstream, "checkout", "-q", "-b", "feature");
  const featureHead = commitFiles(upstream, { "src/changed.js": functionOf(3) });
  git(upstream, "checkout", "-q", "--detach", oldBase);
  git(upstream, "merge", "-q", "--no-ff", "-m", "merge", featureHead);
  git(upstream, "update-ref", "refs/pull/1/merge", "HEAD");
  git(upstream, "checkout", "-q", "main");
  commitFiles(upstream, {
    "automation.json": autoWithMaxParams(3),
    "src/untouched.js": functionOf(2),
  });

  const rootDir = path.join(parent, "checkout");
  git(parent, "init", "-q", rootDir);
  git(rootDir, "remote", "add", "origin", `file://${upstream}`);
  git(rootDir, "fetch", "-q", "--depth=2", "origin", "refs/pull/1/merge");
  git(rootDir, "checkout", "-q", "--detach", "FETCH_HEAD");
  git(rootDir, "fetch", "-q", "--depth=1", "origin", "+main:refs/remotes/origin/main");

  const run = (env) =>
    blockingPairs(
      runPolicyRatchets(parseArguments(["--root", rootDir, "--base-ref", "main"], env)),
    );
  const mergeEnv = {
    GITHUB_REF: "refs/pull/1/merge",
    GITHUB_SHA: git(rootDir, "rev-parse", "HEAD"),
  };
  assert.deepEqual(run(mergeEnv), []);
  const movedBaseFinding = [["max-params", "src/untouched.js"]];
  assert.deepEqual(run({ ...mergeEnv, GITHUB_REF: "refs/heads/feature" }), movedBaseFinding);
  assert.deepEqual(run({ ...mergeEnv, GITHUB_SHA: oldBase }), movedBaseFinding);
  writeFiles(rootDir, { "src/changed.js": functionOf(4) });
  assert.deepEqual(run(mergeEnv), [["max-params", "src/changed.js"]]);
});

for (const baseRef of ["HEAD", "HEAD~1", "HEAD^", "@~1", "feature~1"]) {
  test(`base ref ${baseRef} is read as git reads it, not as a branch on origin`, (t) => {
    const { parent, rootDir: upstream } = useRepository(t);
    commitFiles(upstream, { "automation.json": autoWithMaxParams(3), "src/a.js": functionOf(4) });
    commitFiles(upstream, {});
    const rootDir = path.join(parent, "clone");
    git(parent, "clone", "-q", upstream, rootDir);
    git(rootDir, "rev-parse", "--verify", "refs/remotes/origin/HEAD");
    git(rootDir, "checkout", "-q", "-b", "feature");
    commitFiles(rootDir, { "src/a.js": functionOf(1) });
    if (baseRef === "HEAD") writeFiles(rootDir, { "src/a.js": functionOf(4) });
    else commitFiles(rootDir, { "src/a.js": functionOf(4) });

    const result = runPolicyRatchets({ rootDir, baseRef });
    assert.equal(result.configSource, `${baseRef}:automation.json`);
    assert.deepEqual(blockingPairs(result), [["max-params", "src/a.js"]]);
  });
}

test("a file that git does not track yet has no baseline", (t) => {
  const rootDir = usePullRequest(t, {
    base: { "automation.json": autoWithMaxParams(3) },
    head: {},
  });
  writeFiles(rootDir, { "src/new.js": functionOf(4) });
  const result = runPolicyRatchets({ rootDir, baseRef: "main", files: ["src/new.js"] });
  assert.deepEqual(blockingPairs(result), [["max-params", "src/new.js"]]);
});

test("a history that git cannot walk fails the check", (t) => {
  const rootDir = usePullRequest(t, { base: { "automation.json": "{}" }, head: {} });
  commitFiles(rootDir, { "src/a.js": functionOf(1) });
  removeObject(rootDir, "HEAD~1");
  assert.match(
    messageOf(() => runPolicyRatchets({ rootDir, baseRef: "main" })),
    /^git merge-base refs\/remotes\/origin\/main HEAD failed in /u,
  );
});

test("attributes that git cannot read fail the check", (t) => {
  const rootDir = usePullRequest(t, { base: { "notes.unknown": "text\n" }, head: {} });
  assert.match(
    messageOf(() => collectGitBinaryPaths(rootDir, ["notes.unknown", "../notes.unknown"], "main")),
    /^git check-attr --source=main --stdin -z binary text failed in .*outside repository/u,
  );
});

test("the comparison holds both sides of every changed file, at the path of today", (t) => {
  const rootDir = usePullRequest(t, {
    base: { "same.sh": "same\n", "edited.sh": "old\n", "gone.sh": "gone\n", "old.sh": "moved\n" },
    head: { "edited.sh": "new\n", "added.sh": "added\n" },
  });
  git(rootDir, "rm", "-q", "gone.sh");
  git(rootDir, "mv", "old.sh", "new.sh");
  commitFiles(rootDir, {});
  const { files, baseFiles } = collectChanges(rootDir, "main");
  const contents = (side) => Object.fromEntries(side.map(({ path, content }) => [path, content]));
  assert.deepEqual(contents(files), {
    "added.sh": "added\n",
    "edited.sh": "new\n",
    "new.sh": "moved\n",
  });
  assert.deepEqual(contents(baseFiles), {
    "edited.sh": "old\n",
    "gone.sh": "gone\n",
    "new.sh": "moved\n",
  });
});

test("a new or updated workflow is judged unless it is identical to a shared one", (t) => {
  const shared = readFileSync(
    path.join(import.meta.dirname, "../pr-review/on-pull-request-review-version-bump.yml"),
    "utf8",
  );
  const file = ".github/workflows/on-pull-request-review.yml";
  const judge = (content, existingBase = undefined) => {
    const base = {
      "automation.json": automation({ maxIfOperators: 2 }),
      ...(existingBase === undefined ? {} : { [file]: existingBase }),
    };
    const rootDir = usePullRequest(t, { base, head: { [file]: content } });
    return blockingPairs(runPolicyRatchets({ rootDir, baseRef: "main" }));
  };

  assert.deepEqual(judge(shared), []);
  assert.deepEqual(judge(`${shared}\n`)[0], ["max-if-operators", file]);
  assert.deepEqual(
    judge(shared, "name: Old\non: push\njobs:\n  a:\n    runs-on: ubuntu-24.04\n"),
    [],
  );
  assert.deepEqual(
    judge(`${shared}\n`, "name: Old\non: push\njobs:\n  a:\n    runs-on: ubuntu-24.04\n")[0],
    ["max-if-operators", file],
  );
});
