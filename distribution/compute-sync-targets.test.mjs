import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import { computeImpactedTargets, hasFailingWorkflow } from "./compute-sync-targets.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT_PATH = path.join(import.meta.dirname, "compute-sync-targets.mjs");

const MANIFEST = {
  version: 2,
  components: {
    base: { files: { "base.txt": "base.txt" } },
    go: { files: { ".golangci.yml": ".golangci.yml" } },
    launcher: {
      requires: ["runtime"],
      files: { "launcher.js": "tools/launcher.js" },
    },
    "private-only": { files: { "private.txt": "private.txt" } },
    runtime: { files: { ".node-version": ".node-version" } },
  },
  targets: {
    "melodic-software/alpha": { managed: ["base", "go"] },
    "melodic-software/beta": { managed: ["base", "runtime", "launcher"] },
    "melodic-software/gamma": { managed: ["base"] },
    "melodic-software/vault": { managed: ["base", "private-only"] },
  },
};
const PRIVATE_TARGETS = ["melodic-software/vault", "melodic-software/not-a-target"];
const ALL_PUBLIC = "melodic-software/alpha,melodic-software/beta,melodic-software/gamma";

const PRIVATE_INVENTORY = `exclude = [
  '^https?://github\\.com/melodic-software/(vault)(\\.git)?([/#?]|$)',
  '^https?://raw\\.githubusercontent\\.com/melodic-software/(vault)/',
]
`;

function readRepoYaml(relative) {
  return parseYaml(readFileSync(path.join(REPO_ROOT, relative), "utf8"));
}

function makeTempDirectory(t) {
  const temp = mkdtempSync(path.join(tmpdir(), "compute-sync-targets-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  return temp;
}

function makeGit(t, cwd) {
  const gitConfig = path.join(makeTempDirectory(t), "gitconfig");
  writeFileSync(gitConfig, "");
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const git = (args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const commit = (files, message) => {
    git(["add", ...files]);
    git(["commit", "-q", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };
  return { git, commit, env };
}

const DAILY_SCHEDULE = "17 6 * * 0,2-6";
const MONDAY_SCHEDULE = "17 6 * * 1";

function runSelection(
  t,
  eventName,
  responses,
  { laterChange, schedule = "", targets = ["alpha", "vault"] } = {},
) {
  const temp = makeTempDirectory(t);
  const { git, commit, env } = makeGit(t, temp);
  mkdirSync(path.join(temp, "distribution"));
  writeFileSync(
    path.join(temp, "distribution", "sync-manifest.yml"),
    `version: 2
components:
  base:
    files:
      base.txt: base.txt
    previous-destinations:
      - old-base.txt
targets:
${targets.map((name) => `  melodic-software/${name}:\n    managed:\n      - base\n`).join("")}`,
  );
  writeFileSync(path.join(temp, "lychee.toml"), PRIVATE_INVENTORY);
  writeFileSync(path.join(temp, "base.txt"), "v2\n");
  git(["init", "-q", "-b", "main"]);
  const beforeSha = commit(["base.txt", "distribution", "lychee.toml"], "initial");
  writeFileSync(path.join(temp, "unsynced.txt"), "v1\n");
  const afterSha = commit(["unsynced.txt"], "change a file that no target receives");
  if (laterChange) {
    writeFileSync(path.join(temp, laterChange), "v3\n");
    commit([laterChange], "a later push");
  }
  git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  git(["checkout", "-q", "--detach", afterSha]);
  for (const [endpoint, response] of Object.entries(responses)) {
    if (response === undefined) continue;
    writeFileSync(path.join(temp, endpoint.replaceAll("/", "_")), JSON.stringify(response));
  }
  writeFileSync(
    path.join(temp, "gh"),
    '#!/usr/bin/env bash\ncat "$GH_RESPONSES/$(tr / _ <<<"$2")" || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }\n',
    { mode: 0o755 },
  );
  const outputFile = path.join(temp, "github-output.txt");
  writeFileSync(outputFile, "");
  const result = spawnSync(process.execPath, [SCRIPT_PATH], {
    cwd: temp,
    encoding: "utf8",
    env: {
      ...env,
      EVENT_NAME: eventName,
      SCHEDULE: schedule,
      BEFORE_SHA: eventName === "push" ? beforeSha : "",
      AFTER_SHA: afterSha,
      GH_RESPONSES: temp,
      GITHUB_OUTPUT: outputFile,
      GITHUB_REPOSITORY: "melodic-software/standards",
      PATH: `${temp}${path.delimiter}${process.env.PATH}`,
    },
  });
  return { ...result, output: readFileSync(outputFile, "utf8") };
}

const SYNC_ISSUES =
  "repos/melodic-software/standards/issues?state=open&labels=standards-sync&per_page=100";
const runNightly = (t, responses, options) =>
  runSelection(
    t,
    "schedule",
    { [SYNC_ISSUES]: [], ...responses },
    { schedule: DAILY_SCHEDULE, ...options },
  );
const runPush = (t, responses, laterChange) => runSelection(t, "push", responses, { laterChange });

const ALPHA_PULLS =
  "repos/melodic-software/alpha/pulls?state=open&head=melodic-software:chore/standards-sync";
const ALPHA_RUNS = "repos/melodic-software/alpha/actions/runs?head_sha=abc123&per_page=100";
const ALPHA_PULL = {
  html_url: "https://github.com/melodic-software/alpha/pull/7",
  head: { sha: "abc123" },
};
const ALPHA_PASSING_RUNS = {
  workflow_runs: [{ workflow_id: 1, run_number: 1, conclusion: "success" }],
};
const ALPHA_FAILS = {
  [ALPHA_PULLS]: [ALPHA_PULL],
  [ALPHA_RUNS]: { workflow_runs: [{ workflow_id: 1, run_number: 1, conclusion: "failure" }] },
};

function alphaTree(ref) {
  return `repos/melodic-software/alpha/git/trees/${ref}?recursive=1`;
}

function treeWithBase(content, overrides = {}) {
  const sha = execFileSync("git", ["hash-object", "--stdin"], { input: content, encoding: "utf8" });
  return {
    truncated: false,
    tree: [{ path: "base.txt", mode: "100644", type: "blob", sha: sha.trim(), ...overrides }],
  };
}
const CURRENT_TREE = treeWithBase("v2\n");
const OUTDATED_TREE = treeWithBase("v1\n");

test("the nightly run selects every private target and only the outdated public ones", () => {
  const nightly = (outdatedTargets) =>
    computeImpactedTargets({
      eventName: "schedule",
      afterManifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
      outdatedTargets,
    });
  const reason = "nightly-private-and-outdated-targets";

  assert.deepEqual(nightly([]), { run: true, targets: "melodic-software/vault", reason });
  assert.deepEqual(nightly(["melodic-software/beta"]), {
    run: true,
    targets: "melodic-software/beta,melodic-software/vault",
    reason,
  });
});

test("a manual start keeps its targets, private ones included", () => {
  for (const inputTargets of ["melodic-software/vault", "melodic-software/alpha", ""]) {
    assert.deepEqual(computeImpactedTargets({ eventName: "workflow_dispatch", inputTargets }), {
      run: true,
      targets: inputTargets,
      reason: "event:workflow_dispatch",
    });
  }
});

test("a push that changes only private targets waits for the nightly run", () => {
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["private.txt"],
      afterManifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: false, targets: "", reason: "only-private-targets-impacted" },
  );
});

test("a push without a usable manifest fails instead of selecting every target", () => {
  assert.throws(
    () =>
      computeImpactedTargets({
        eventName: "push",
        changedFiles: ["base.txt"],
        afterManifest: null,
        privateTargets: PRIVATE_TARGETS,
      }),
    /components and targets/u,
  );
});

test("push editing a 1-repo component scopes sync to that single target", () => {
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: [".golangci.yml"],
      afterManifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: true, targets: "melodic-software/alpha", reason: "delta:1/3" },
  );
});

test("push editing a component shared by all targets names every public target", () => {
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["base.txt"],
      afterManifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: true, targets: ALL_PUBLIC, reason: "all-public-targets-impacted" },
  );
});

test("push editing a required dependency propagates to targets managing dependent components", () => {
  const manifest = structuredClone(MANIFEST);
  manifest.targets["melodic-software/beta"].managed = ["base", "launcher"];
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: [".node-version"],
      afterManifest: manifest,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: true, targets: "melodic-software/beta", reason: "delta:1/3" },
  );
});

test("push editing only one target entry in sync-manifest.yml scopes sync to that target", () => {
  const after = structuredClone(MANIFEST);
  after.targets["melodic-software/gamma"].managed.push("go");
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["distribution/sync-manifest.yml"],
      beforeManifest: MANIFEST,
      afterManifest: after,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: true, targets: "melodic-software/gamma", reason: "delta:1/3" },
  );
});

test("push that only reorders keys in sync-manifest.yml selects no target", () => {
  const reversed = (value) => Object.fromEntries(Object.entries(value).reverse());
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["distribution/sync-manifest.yml"],
      beforeManifest: {
        ...MANIFEST,
        components: {
          ...MANIFEST.components,
          launcher: reversed(MANIFEST.components.launcher),
        },
        targets: reversed(MANIFEST.targets),
      },
      afterManifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: false, targets: "", reason: "no-impacted-targets" },
  );
});

test("push editing a component definition in sync-manifest.yml scopes sync to targets managing it", () => {
  const after = structuredClone(MANIFEST);
  after.components.go.files[".golangci.yml"] = ".github/standards/.golangci.yml";
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["distribution/sync-manifest.yml"],
      beforeManifest: MANIFEST,
      afterManifest: after,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: true, targets: "melodic-software/alpha", reason: "delta:1/3" },
  );
});

test("push editing engine/workflow files or with unavailable diff names every public target", () => {
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["distribution/sync-manifest.mjs"],
      afterManifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: true, targets: ALL_PUBLIC, reason: "engine-or-workflow-changed" },
  );
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: null,
      afterManifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: true, targets: ALL_PUBLIC, reason: "diff-unavailable" },
  );
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["distribution/sync-manifest.yml"],
      beforeManifest: null,
      afterManifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: true, targets: ALL_PUBLIC, reason: "before-manifest-unavailable" },
  );
});

test("push touching only unsynced files skips sync cleanly", () => {
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["README.md"],
      afterManifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
    }),
    { run: false, targets: "", reason: "no-impacted-targets" },
  );
});

test("CLI computes delta targets from real git diff between commits", (t) => {
  const temp = makeTempDirectory(t);
  const repo = path.join(temp, "repo");
  mkdirSync(path.join(repo, "distribution"), { recursive: true });
  const { git, commit, env } = makeGit(t, repo);

  git(["init", "-q", "-b", "main"]);
  writeFileSync(
    path.join(repo, "distribution", "sync-manifest.yml"),
    `version: 2
components:
  base:
    files:
      base.txt: base.txt
  go:
    files:
      go.yml: go.yml
targets:
  melodic-software/alpha:
    managed:
      - base
      - go
  melodic-software/beta:
    managed:
      - base
  melodic-software/vault:
    managed:
      - base
      - go
`,
    "utf8",
  );
  writeFileSync(path.join(repo, "lychee.toml"), PRIVATE_INVENTORY, "utf8");
  writeFileSync(path.join(repo, "base.txt"), "v1\n", "utf8");
  writeFileSync(path.join(repo, "go.yml"), "v1\n", "utf8");
  const beforeSha = commit(["."], "initial");

  writeFileSync(path.join(repo, "go.yml"), "v2\n", "utf8");
  const afterSha = commit(["go.yml"], "update go");

  const outputFile = path.join(temp, "github-output.txt");
  const res = spawnSync(process.execPath, [SCRIPT_PATH], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...env,
      EVENT_NAME: "push",
      BEFORE_SHA: beforeSha,
      AFTER_SHA: afterSha,
      GITHUB_OUTPUT: outputFile,
    },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(outputFile, "utf8"), "run=true\ntargets=melodic-software/alpha\n");
});

test("a pull request fails only on the newest run of a workflow", () => {
  const run = (workflow_id, run_number, conclusion) => ({ workflow_id, run_number, conclusion });

  assert.equal(hasFailingWorkflow([]), false);
  assert.equal(hasFailingWorkflow([run(1, 5, "success"), run(2, 9, "skipped")]), false);
  assert.equal(hasFailingWorkflow([run(1, 5, null)]), false);
  assert.equal(hasFailingWorkflow([run(1, 5, "cancelled"), run(1, 6, "success")]), false);
  assert.equal(hasFailingWorkflow([run(1, 6, "failure"), run(1, 5, "success")]), true);
  assert.equal(hasFailingWorkflow([run(1, 5, "success"), run(2, 1, "startup_failure")]), true);
});

test("the nightly run leaves an up-to-date public target alone", (t) => {
  const withoutPullRequest = runNightly(t, {
    [ALPHA_PULLS]: [],
    [alphaTree("HEAD")]: CURRENT_TREE,
  });
  assert.equal(withoutPullRequest.status, 0, withoutPullRequest.stderr);
  assert.equal(withoutPullRequest.output, "run=true\ntargets=melodic-software/vault\n");

  const stillRunning = runNightly(t, {
    [ALPHA_PULLS]: [ALPHA_PULL],
    [ALPHA_RUNS]: { workflow_runs: [{ workflow_id: 1, run_number: 1, conclusion: null }] },
    [alphaTree("abc123")]: CURRENT_TREE,
  });
  assert.equal(stillRunning.status, 0, stillRunning.stderr);
  assert.equal(stillRunning.output, "run=true\ntargets=melodic-software/vault\n");
});

test("the Monday run syncs an up-to-date public target too, so that its lock advances", (t) => {
  const monday = runNightly(
    t,
    { [ALPHA_PULLS]: [], [alphaTree("HEAD")]: CURRENT_TREE },
    { schedule: MONDAY_SCHEDULE },
  );
  assert.equal(monday.status, 0, monday.stderr);
  assert.equal(monday.output, "run=true\ntargets=melodic-software/alpha,melodic-software/vault\n");
});

test("the nightly run syncs a public target again after a deferred sync", (t) => {
  const both = "run=true\ntargets=melodic-software/alpha,melodic-software/vault\n";
  const mergedOutdated = {
    "old content": OUTDATED_TREE,
    "a missing file": { truncated: false, tree: [] },
    "a wrong file mode": treeWithBase("v2\n", { mode: "100755" }),
    "a list that GitHub cut short": { ...CURRENT_TREE, truncated: true },
    "a list that cannot be read": undefined,
  };
  for (const [what, tree] of Object.entries(mergedOutdated)) {
    const nightly = runNightly(t, { [ALPHA_PULLS]: [], [alphaTree("HEAD")]: tree });
    assert.equal(nightly.status, 0, nightly.stderr);
    assert.equal(nightly.output, both, what);
  }

  const openPullRequestOutdated = runNightly(t, {
    [ALPHA_PULLS]: [ALPHA_PULL],
    [ALPHA_RUNS]: ALPHA_PASSING_RUNS,
    [alphaTree("abc123")]: OUTDATED_TREE,
  });
  assert.equal(openPullRequestOutdated.status, 0, openPullRequestOutdated.stderr);
  assert.equal(openPullRequestOutdated.output, both);
});

test("the nightly run syncs a public target that still has a retired file", (t) => {
  const retired = { path: "old-base.txt", mode: "100644", type: "blob", sha: "0".repeat(40) };
  const nightly = runNightly(t, {
    [ALPHA_PULLS]: [],
    [alphaTree("HEAD")]: { ...CURRENT_TREE, tree: [...CURRENT_TREE.tree, retired] },
  });
  assert.equal(nightly.status, 0, nightly.stderr);
  assert.equal(nightly.output, "run=true\ntargets=melodic-software/alpha,melodic-software/vault\n");
});

test("the nightly run skips only the public target whose sync pull request fails", (t) => {
  const responses = {
    ...ALPHA_FAILS,
    [alphaTree("abc123")]: OUTDATED_TREE,
    "repos/melodic-software/beta/pulls?state=open&head=melodic-software:chore/standards-sync": [],
    "repos/melodic-software/beta/git/trees/HEAD?recursive=1": OUTDATED_TREE,
  };
  for (const schedule of [DAILY_SCHEDULE, MONDAY_SCHEDULE]) {
    const nightly = runNightly(t, responses, { schedule, targets: ["alpha", "beta", "vault"] });
    assert.equal(nightly.status, 0, nightly.stderr);
    assert.match(
      nightly.output,
      /^run=true\ntargets=melodic-software\/beta,melodic-software\/vault\n/u,
    );
    assert.match(
      nightly.stdout,
      /^::warning::.*https:\/\/github\.com\/melodic-software\/alpha\/pull\/7\. Fix .* Not a fix: /mu,
    );
  }
});

test("a skipped target gets one issue, which closes once its sync pull request passes", (t) => {
  const readUpdates = (responses) => {
    const { status, stderr, output } = runNightly(t, {
      [alphaTree("abc123")]: CURRENT_TREE,
      ...responses,
    });
    assert.equal(status, 0, stderr);
    return JSON.parse(/^issue-updates=(.*)$/mu.exec(output)?.[1] ?? "[]");
  };
  const passes = { [ALPHA_PULLS]: [ALPHA_PULL], [ALPHA_RUNS]: ALPHA_PASSING_RUNS };

  const [opened, ...others] = readUpdates(ALPHA_FAILS);
  assert.deepEqual(others, []);
  assert.equal(opened.target, "melodic-software/alpha");
  assert.equal(opened.failed, true);
  assert.match(opened.body, /melodic-software\/alpha\/pull\/7\. Fix .* Not a fix: /u);

  const issue = { body: `## Summary\n\n<!-- report-failure-issue: ${opened.marker} -->` };
  assert.deepEqual(readUpdates({ ...ALPHA_FAILS, [SYNC_ISSUES]: [issue] }), []);
  assert.deepEqual(readUpdates({ ...passes, [SYNC_ISSUES]: [{ body: null }] }), []);
  assert.deepEqual(readUpdates({ ...passes, [SYNC_ISSUES]: [issue] }), [
    { ...opened, failed: false, body: "" },
  ]);
});

test("only the job that reports skipped targets may write issues, and the sync does not wait for it", () => {
  const { jobs, permissions } = readRepoYaml(".github/workflows/maintenance-sync-standards.yml");
  const { "report-skipped-targets": report, ...others } = jobs;

  assert.deepEqual(report.permissions, { issues: "write" });
  for (const scope of [permissions, ...Object.values(others).map((job) => job.permissions)]) {
    assert.notEqual(scope?.issues, "write");
  }
  assert.equal(others["maintenance-sync-standards"].needs, "select-targets");
});

test("the nightly run syncs nothing when GitHub cannot be read", (t) => {
  const unread = runNightly(t, {});
  assert.notEqual(unread.status, 0);
  assert.equal(unread.output, "");
});

test("a push adds the outdated public targets to the ones it affects", () => {
  const push = (changedFiles, outdatedTargets) =>
    computeImpactedTargets({
      eventName: "push",
      changedFiles,
      afterManifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
      outdatedTargets,
    });

  assert.deepEqual(push([".golangci.yml"], ["melodic-software/gamma"]), {
    run: true,
    targets: "melodic-software/alpha,melodic-software/gamma",
    reason: "delta:1/3 outdated:1",
  });
  for (const changedFiles of [["README.md"], ["private.txt"]]) {
    assert.deepEqual(push(changedFiles, ["melodic-software/gamma"]), {
      run: true,
      targets: "melodic-software/gamma",
      reason: "delta:0/3 outdated:1",
    });
  }
});

test("a push that affects no target syncs a public target again after a deferred sync", (t) => {
  const merged = { [ALPHA_PULLS]: [], [alphaTree("HEAD")]: OUTDATED_TREE };
  const outdatedPullRequest = {
    [ALPHA_PULLS]: [ALPHA_PULL],
    [ALPHA_RUNS]: ALPHA_PASSING_RUNS,
    [alphaTree("abc123")]: OUTDATED_TREE,
  };
  for (const responses of [merged, outdatedPullRequest]) {
    const push = runPush(t, responses);
    assert.equal(push.status, 0, push.stderr);
    assert.equal(push.output, "run=true\ntargets=melodic-software/alpha\n");
  }
});

test("a push leaves an unaffected public target alone when a sync would not help", (t) => {
  const failingPullRequest = {
    [ALPHA_PULLS]: [ALPHA_PULL],
    [ALPHA_RUNS]: { workflow_runs: [{ workflow_id: 1, run_number: 1, conclusion: "failure" }] },
    [alphaTree("abc123")]: OUTDATED_TREE,
  };
  const current = { [ALPHA_PULLS]: [], [alphaTree("HEAD")]: CURRENT_TREE };
  for (const responses of [failingPullRequest, current]) {
    const push = runPush(t, responses);
    assert.equal(push.status, 0, push.stderr);
    assert.equal(push.output, "run=false\ntargets=\n");
    assert.equal(push.stdout, "");
  }
});

test("a push leaves a target to the waiting run of a later push that affects it", (t) => {
  const outdated = { [ALPHA_PULLS]: [], [alphaTree("HEAD")]: OUTDATED_TREE };

  assert.equal(runPush(t, outdated, "base.txt").output, "run=false\ntargets=\n");
  assert.equal(
    runPush(t, outdated, "unsynced.txt").output,
    "run=true\ntargets=melodic-software/alpha\n",
  );
});

test("a push warns and syncs only what it affects when GitHub cannot be read", (t) => {
  const unreadablePullRequests = {};
  const unreadableTree = { [ALPHA_PULLS]: [] };
  for (const responses of [unreadablePullRequests, unreadableTree]) {
    const unread = runPush(t, responses);
    assert.equal(unread.status, 0, unread.stderr);
    assert.equal(unread.output, "run=false\ntargets=\n");
    assert.match(unread.stdout, /^::warning::.*\S\. .* once GitHub answers again\.$/mu);
  }
});

test("the private repository inventory names every target with a private caller, and no other", () => {
  const inventory = execFileSync(
    "bash",
    ["components/lychee/private-repo-inventory.sh", "list", "--config", "lychee.toml"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .map((name) => `melodic-software/${name}`);
  const { targets } = readRepoYaml("distribution/sync-manifest.yml");
  const withPrivateCaller = Object.entries(targets)
    .filter(([, { managed, "locally-owned": owned = {} }]) =>
      [...managed, ...Object.keys(owned)].includes("security-scan-caller"),
    )
    .map(([target]) => target);

  assert.ok(withPrivateCaller.length > 0);
  assert.deepEqual(
    Object.keys(targets).filter((target) => inventory.includes(target)),
    withPrivateCaller,
    "Run components/lychee/private-repo-inventory.sh generate --write. A private target missing from lychee.toml is synced on every push instead of once a night.",
  );
});

test("the sync workflow runs once a night and hands every event but a manual start to this script", () => {
  const { on, jobs } = readRepoYaml(".github/workflows/maintenance-sync-standards.yml");
  const { steps } = jobs["select-targets"];
  const select = steps.find(({ id }) => id === "select");

  assert.deepEqual(on.schedule, [{ cron: MONDAY_SCHEDULE }, { cron: DAILY_SCHEDULE }]);
  assert.match(select.env.SCHEDULE, /github\.event\.schedule/u);
  assert.equal(on.workflow_dispatch.inputs["advance-own"].default, false);
  assert.match(select.env.GH_TOKEN, /github\.token/u);
  assert.deepEqual(
    steps.map((step) => step.if),
    [
      ...steps.slice(0, -1).map(() => "github.event_name != 'workflow_dispatch'"),
      "github.event_name == 'workflow_dispatch'",
    ],
  );
});

test("a rerun of the nightly run compares with main, which the sync writes", () => {
  const { jobs } = readRepoYaml(".github/workflows/maintenance-sync-standards.yml");
  const checkout = jobs["select-targets"].steps.find(({ uses }) =>
    uses?.startsWith("actions/checkout@"),
  );

  assert.match(checkout.with.ref, /github\.event_name == 'schedule' && 'main' \|\| github\.sha/u);
});

test("every sync that writes waits in one queue, whatever its targets", () => {
  const { concurrency } = readRepoYaml(".github/workflows/maintenance-sync-standards.yml");

  assert.doesNotMatch(concurrency.group, /targets/u);
  assert.equal(concurrency.queue, "max");
});

test("the sync workflow triggers on every file the manifest distributes", () => {
  const { components } = readRepoYaml("distribution/sync-manifest.yml");
  const { paths } = readRepoYaml(".github/workflows/maintenance-sync-standards.yml").on.push;
  const sources = Object.values(components).flatMap(({ files }) => Object.keys(files ?? {}));
  const triggers = (source) =>
    paths.some((glob) =>
      glob.endsWith("/**") ? source.startsWith(glob.slice(0, -2)) : glob === source,
    );
  const untriggered = sources.filter((source) => !triggers(source));

  assert.ok(sources.length > 0);
  assert.deepEqual(
    untriggered,
    [],
    "Add these files to push.paths in .github/workflows/maintenance-sync-standards.yml, or a change to them never reaches the other repositories.",
  );
});
