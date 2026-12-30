import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import { hasFailingWorkflow, hasPassed, selectNightlyTargets } from "./compute-sync-targets.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT_PATH = path.join(import.meta.dirname, "compute-sync-targets.mjs");

const MANIFEST = {
  version: 2,
  components: { base: { files: { "base.txt": "base.txt" } } },
  targets: {
    "melodic-software/alpha": { managed: ["base"] },
    "melodic-software/beta": { managed: ["base"] },
    "melodic-software/vault": { managed: ["base"] },
  },
};
const PRIVATE_TARGETS = ["melodic-software/vault", "melodic-software/not-a-target"];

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
  };
  return { git, commit, env };
}

const RETIRED_BLOB = "1".repeat(40);
const DAILY_SCHEDULE = "17 6 * * 0,2-6";
const MONDAY_SCHEDULE = "17 6 * * 1";

const SYNC_ISSUES =
  "repos/melodic-software/standards/issues?state=open&labels=standards-sync&per_page=100";

function runNightly(
  t,
  responses,
  {
    schedule = DAILY_SCHEDULE,
    targets = ["alpha", "vault"],
    privateTargetsPaused = "",
    targetOptions = "",
  } = {},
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
targets:
${targets.map((name) => `  melodic-software/${name}:\n    managed:\n      - base\n${targetOptions}`).join("")}`,
  );
  writeFileSync(
    path.join(temp, "distribution", "dest-paths.json"),
    JSON.stringify({
      schemaVersion: 1,
      targets: {},
      retired: { "melodic-software/alpha": { "old-base.txt": "old-base.txt" } },
      retiredVersions: { "old-base.txt": [RETIRED_BLOB] },
    }),
  );
  writeFileSync(path.join(temp, "lychee.toml"), PRIVATE_INVENTORY);
  writeFileSync(path.join(temp, "base.txt"), "v2\n");
  git(["init", "-q", "-b", "main"]);
  commit(["base.txt", "distribution", "lychee.toml"], "initial");
  for (const [endpoint, response] of Object.entries({ [SYNC_ISSUES]: [], ...responses })) {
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
      SCHEDULE: schedule,
      PRIVATE_TARGETS_PAUSED: privateTargetsPaused,
      GH_RESPONSES: temp,
      GITHUB_OUTPUT: outputFile,
      GITHUB_REPOSITORY: "melodic-software/standards",
      PATH: `${temp}${path.delimiter}${process.env.PATH}`,
    },
  });
  return { ...result, output: readFileSync(outputFile, "utf8") };
}

const ALPHA_PULLS =
  "repos/melodic-software/alpha/pulls?state=open&head=melodic-software:chore/standards-sync";
const ALPHA_RUNS = "repos/melodic-software/alpha/actions/runs?head_sha=abc123&per_page=100";
const ALPHA_PULL = {
  html_url: "https://github.com/melodic-software/alpha/pull/7",
  head: { sha: "abc123" },
  auto_merge: { merge_method: "squash" },
  created_at: "2026-01-01T00:00:00Z",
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
  const nightly = (selectedPublicTargets) =>
    selectNightlyTargets({
      manifest: MANIFEST,
      privateTargets: PRIVATE_TARGETS,
      selectedPublicTargets,
    });

  assert.deepEqual(nightly([]), ["melodic-software/vault"]);
  assert.deepEqual(nightly(["melodic-software/beta"]), [
    "melodic-software/beta",
    "melodic-software/vault",
  ]);
});

test("a manifest without targets fails instead of selecting every target", () => {
  assert.throws(
    () =>
      selectNightlyTargets({
        manifest: null,
        privateTargets: PRIVATE_TARGETS,
        selectedPublicTargets: [],
      }),
    /components and targets/u,
  );
});

test("a pull request fails only on the newest run of a workflow", () => {
  const run = (workflow_id, run_number, conclusion) => ({ workflow_id, run_number, conclusion });

  assert.equal(hasFailingWorkflow([]), false);
  assert.equal(hasFailingWorkflow([run(1, 5, "success"), run(2, 9, "skipped")]), false);
  assert.equal(hasFailingWorkflow([run(1, 5, null)]), false);
  assert.equal(hasFailingWorkflow([run(1, 5, "cancelled"), run(1, 6, "success")]), false);
  assert.equal(hasFailingWorkflow([run(1, 6, "failure"), run(1, 5, "success")]), true);
  assert.equal(hasFailingWorkflow([run(1, 5, "success"), run(2, 1, "startup_failure")]), true);

  assert.equal(hasPassed([]), false);
  assert.equal(hasPassed([run(1, 5, "failure"), run(1, 6, null)]), false);
  assert.equal(hasPassed([run(1, 5, "success"), run(2, 1, "failure")]), false);
  assert.equal(hasPassed([run(1, 5, "failure"), run(1, 6, "success")]), true);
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

test("while private targets are paused, every scheduled run leaves them out and says so", (t) => {
  for (const schedule of [DAILY_SCHEDULE, MONDAY_SCHEDULE]) {
    const paused = (tree) =>
      runNightly(
        t,
        { [ALPHA_PULLS]: [], [alphaTree("HEAD")]: tree },
        { schedule, privateTargetsPaused: "true" },
      );
    const outdated = paused(OUTDATED_TREE);
    assert.equal(outdated.status, 0, outdated.stderr);
    assert.equal(outdated.output, "run=true\ntargets=melodic-software/alpha\n");
    assert.match(outdated.stdout, /^::notice::.*melodic-software\/vault/mu);
  }

  const nothingToSync = runNightly(
    t,
    { [ALPHA_PULLS]: [], [alphaTree("HEAD")]: CURRENT_TREE },
    { privateTargetsPaused: "true" },
  );
  assert.equal(nothingToSync.status, 0, nothingToSync.stderr);
  assert.equal(nothingToSync.output, "run=false\ntargets=\n");
});

test("the nightly run checks a root shared-files.json even when managed files match", (t) => {
  const withList = (path) => ({
    ...CURRENT_TREE,
    tree: [...CURRENT_TREE.tree, { ...CURRENT_TREE.tree[0], path }],
  });
  const nightly = (file) =>
    runNightly(t, { [ALPHA_PULLS]: [], [alphaTree("HEAD")]: withList(file) });
  const nested = nightly("review/shared-files.json");
  assert.equal(nested.status, 0, nested.stderr);
  assert.equal(nested.output, "run=true\ntargets=melodic-software/vault\n");
  const root = nightly("shared-files.json");
  assert.equal(root.status, 0, root.stderr);
  assert.equal(root.output, "run=true\ntargets=melodic-software/alpha,melodic-software/vault\n");
  const failing = runNightly(t, {
    ...ALPHA_FAILS,
    [alphaTree("abc123")]: withList("shared-files.json"),
  });
  assert.equal(failing.status, 0, failing.stderr);
  assert.match(failing.output, /^run=true\ntargets=melodic-software\/vault\nissue-updates=/u);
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

test("the nightly run syncs a public target that still has a retired copy, but not one that changed it", (t) => {
  const nightlyWith = (sha) => {
    const leftover = { path: "old-base.txt", mode: "100644", type: "blob", sha };
    const nightly = runNightly(t, {
      [ALPHA_PULLS]: [],
      [alphaTree("HEAD")]: { ...CURRENT_TREE, tree: [...CURRENT_TREE.tree, leftover] },
    });
    assert.equal(nightly.status, 0, nightly.stderr);
    return nightly.output;
  };
  assert.equal(
    nightlyWith(RETIRED_BLOB),
    "run=true\ntargets=melodic-software/alpha,melodic-software/vault\n",
  );
  assert.equal(nightlyWith("2".repeat(40)), "run=true\ntargets=melodic-software/vault\n");
});

test("the nightly run skips only the public target whose sync pull request fails", (t) => {
  const responses = {
    ...ALPHA_FAILS,
    [alphaTree("abc123")]: CURRENT_TREE,
    "repos/melodic-software/beta/pulls?state=open&head=melodic-software:chore/standards-sync": [],
    "repos/melodic-software/beta/git/trees/HEAD?recursive=1": OUTDATED_TREE,
  };
  const nightly = runNightly(t, responses, { targets: ["alpha", "beta", "vault"] });
  assert.equal(nightly.status, 0, nightly.stderr);
  assert.match(
    nightly.output,
    /^run=true\ntargets=melodic-software\/beta,melodic-software\/vault\n/u,
  );
  assert.match(
    nightly.stdout,
    /^::warning::.*https:\/\/github\.com\/melodic-software\/alpha\/pull\/7\. Fix .* Not a fix: /mu,
  );
});

test("the Monday run skips no target, because a newer action in its lock may be the fix", (t) => {
  const monday = runNightly(
    t,
    { ...ALPHA_FAILS, [alphaTree("abc123")]: CURRENT_TREE },
    { schedule: MONDAY_SCHEDULE },
  );
  assert.equal(monday.status, 0, monday.stderr);
  assert.match(
    monday.output,
    /^run=true\ntargets=melodic-software\/alpha,melodic-software\/vault\n/u,
  );
});

function readIssueUpdates({ status, stderr, output }) {
  assert.equal(status, 0, stderr);
  return JSON.parse(/^issue-updates=(.*)$/mu.exec(output)?.[1] ?? "[]");
}

const ALPHA_ISSUE = { body: "<!-- report-failure-issue: stuck-sync melodic-software/alpha -->" };

test("a failing sync pull request with older files is synced again, and gets an issue in case the newer files do not fix it", (t) => {
  const responses = { ...ALPHA_FAILS, [alphaTree("abc123")]: OUTDATED_TREE };
  for (const schedule of [DAILY_SCHEDULE, MONDAY_SCHEDULE]) {
    for (const openIssues of [[], [ALPHA_ISSUE]]) {
      const nightly = runNightly(t, { ...responses, [SYNC_ISSUES]: openIssues }, { schedule });
      assert.match(
        nightly.output,
        /^run=true\ntargets=melodic-software\/alpha,melodic-software\/vault\n/u,
      );
      assert.equal(readIssueUpdates(nightly).length, 1 - openIssues.length);
    }
  }
});

test("a sync pull request that passes but that nothing merges for a day gets an issue", (t) => {
  const nightlyWith = (pull, openIssues = [], targetOptions = "") =>
    readIssueUpdates(
      runNightly(
        t,
        {
          [ALPHA_PULLS]: [{ ...ALPHA_PULL, ...pull }],
          [ALPHA_RUNS]: ALPHA_PASSING_RUNS,
          [alphaTree("abc123")]: CURRENT_TREE,
          [SYNC_ISSUES]: openIssues,
        },
        { targetOptions },
      ),
    );
  const isRemovedFromQueue = { auto_merge: null };

  const [opened] = nightlyWith(isRemovedFromQueue);
  assert.equal(opened.failed, true);
  assert.match(opened.body, /alpha\/pull\/7\. .* turn auto-merge on again/u);
  assert.deepEqual(nightlyWith(isRemovedFromQueue, [ALPHA_ISSUE]), []);
  const isYoung = { ...isRemovedFromQueue, created_at: new Date().toISOString() };
  assert.deepEqual(nightlyWith(isYoung), []);
  assert.deepEqual(nightlyWith(isYoung, [ALPHA_ISSUE]), []);
  assert.deepEqual(nightlyWith(isRemovedFromQueue, [], "    automerge: false\n"), []);
  assert.equal(nightlyWith({}, [ALPHA_ISSUE])[0].failed, false);
});

test("the nightly run still syncs when the open issues cannot be read", (t) => {
  const nightly = runNightly(t, {
    [ALPHA_PULLS]: [],
    [alphaTree("HEAD")]: OUTDATED_TREE,
    [SYNC_ISSUES]: undefined,
  });
  assert.equal(nightly.status, 0, nightly.stderr);
  assert.equal(nightly.output, "run=true\ntargets=melodic-software/alpha,melodic-software/vault\n");
  assert.match(nightly.stdout, /^::warning::The sync goes on, .*HTTP 404/mu);
});

test("a failing sync pull request gets one issue, which closes once it passes", (t) => {
  const readUpdates = (responses) =>
    readIssueUpdates(runNightly(t, { [alphaTree("abc123")]: CURRENT_TREE, ...responses }));
  const passes = { [ALPHA_PULLS]: [ALPHA_PULL], [ALPHA_RUNS]: ALPHA_PASSING_RUNS };

  const [opened, ...others] = readUpdates(ALPHA_FAILS);
  assert.deepEqual(others, []);
  assert.equal(opened.target, "melodic-software/alpha");
  assert.equal(opened.failed, true);
  assert.match(opened.body, /melodic-software\/alpha\/pull\/7\. Fix .* Not a fix: /u);

  const issue = { body: `## Summary\n\n<!-- report-failure-issue: ${opened.marker} -->` };
  assert.deepEqual(readUpdates({ ...ALPHA_FAILS, [SYNC_ISSUES]: [issue] }), []);
  assert.doesNotMatch(opened.body, /turn it on again/u);
  const [withoutAutoMerge] = readUpdates({
    ...ALPHA_FAILS,
    [ALPHA_PULLS]: [{ ...ALPHA_PULL, auto_merge: null }],
  });
  assert.match(withoutAutoMerge.body, /Fix the cause\. .* turn it on again\./u);
  assert.deepEqual(readUpdates({ ...passes, [SYNC_ISSUES]: [{ body: null }] }), []);
  const closed = [{ ...opened, failed: false, body: "" }];
  const isRerunning = {
    ...passes,
    [ALPHA_RUNS]: { workflow_runs: [{ workflow_id: 1, run_number: 2, conclusion: null }] },
  };
  const isMerged = { [ALPHA_PULLS]: [], [alphaTree("HEAD")]: CURRENT_TREE };
  assert.deepEqual(readUpdates({ ...isRerunning, [SYNC_ISSUES]: [issue] }), []);
  assert.deepEqual(readUpdates({ ...passes, [SYNC_ISSUES]: [issue] }), closed);
  assert.deepEqual(readUpdates({ ...isMerged, [SYNC_ISSUES]: [issue] }), closed);
});

test("only the job that reports stuck pull requests may write issues, and the sync does not wait for it", () => {
  const { jobs, permissions } = readRepoYaml(".github/workflows/maintenance-sync-standards.yml");
  const { "report-stuck-pull-requests": report, ...others } = jobs;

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
    "Run components/lychee/private-repo-inventory.sh generate --write. A private target missing from lychee.toml stops the nightly run, because its token cannot read that repository.",
  );
  assert.deepEqual(
    inventory.filter((target) => targets[target]?.managed.includes("gardening-schedule-caller")),
    [],
    "Remove gardening-schedule-caller from private repositories.",
  );
});

test("the sync starts once a night or by hand, and only the nightly run asks this script for targets", () => {
  const { on, jobs } = readRepoYaml(".github/workflows/maintenance-sync-standards.yml");
  const { steps } = jobs["select-targets"];
  const select = steps.find(({ id }) => id === "select");

  assert.deepEqual(Object.keys(on), ["workflow_dispatch", "schedule"]);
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

  assert.equal(checkout.with.ref, "main");
});

test("every sync that writes waits in one queue, whatever its targets", () => {
  const { concurrency } = readRepoYaml(".github/workflows/maintenance-sync-standards.yml");

  assert.doesNotMatch(concurrency.group, /targets/u);
  assert.equal(concurrency.queue, "max");
});
