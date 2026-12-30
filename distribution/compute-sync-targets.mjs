#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

import { MANIFEST as SHARED_FILES } from "../components/shared-files/fetch-shared-files.mjs";
import { lookupRetiredCopies, readDestPathsIndex } from "./dest-paths-index.mjs";

const OWNER = "melodic-software";
const SYNC_BRANCH = "chore/standards-sync";
const STUCK_PULL_REQUEST_LABEL = "standards-sync";
const STUCK_AFTER_MS = 24 * 60 * 60 * 1000;
const PRIVATE_INVENTORY_SCRIPT = path.join(
  import.meta.dirname,
  "../components/lychee/private-repo-inventory.sh",
);
const SYNC_MANIFEST_SCRIPT = path.join(import.meta.dirname, "sync-manifest.mjs");
const LOCK_ADVANCE_SCHEDULE = "17 6 * * 1";
const PLANNED_FILE = /^ {4}(\d{6}) (\S+) -> (\S+)$/u;
const NOT_FAILING = new Set([null, "success", "neutral", "skipped"]);

export function selectNightlyTargets({ manifest, privateTargets, selectedPublicTargets }) {
  if (!manifest?.components || !manifest?.targets) {
    throw new Error("the sync manifest must declare components and targets");
  }
  return Object.keys(manifest.targets)
    .sort((left, right) => left.localeCompare(right))
    .filter((target) => [...privateTargets, ...selectedPublicTargets].includes(target));
}

function readNewestConclusions(runs) {
  const newest = new Map();
  for (const run of runs) {
    const known = newest.get(run.workflow_id);
    if (known === undefined || run.run_number > known.run_number) newest.set(run.workflow_id, run);
  }
  return [...newest.values()].map(({ conclusion }) => conclusion);
}

export function hasFailingWorkflow(runs) {
  return readNewestConclusions(runs).some((conclusion) => !NOT_FAILING.has(conclusion));
}

export function hasPassed(runs) {
  const conclusions = readNewestConclusions(runs);
  const isFinished = conclusions.length > 0 && !conclusions.includes(null);
  return isFinished && !hasFailingWorkflow(runs);
}

function lacksAutoMergeTooLong({ needsAutoMerge, createdAt }) {
  return needsAutoMerge && Date.now() - Date.parse(createdAt) > STUCK_AFTER_MS;
}

function isStuck(pullRequest) {
  return hasFailingWorkflow(pullRequest.runs) || lacksAutoMergeTooLong(pullRequest);
}

function readPrivateTargets(cwd) {
  const names = execFileSync(
    "bash",
    [PRIVATE_INVENTORY_SCRIPT, "list", "--config", path.join(cwd, "lychee.toml")],
    { encoding: "utf8" },
  );
  return names
    .trim()
    .split("\n")
    .map((name) => `${OWNER}/${name}`);
}

function readGitHub(endpoint) {
  return JSON.parse(
    execFileSync("gh", ["api", endpoint], {
      encoding: "utf8",
      maxBuffer: Number.POSITIVE_INFINITY,
    }),
  );
}

function readWorkflowRuns(target, sha) {
  return readGitHub(`repos/${target}/actions/runs?head_sha=${sha}&per_page=100`).workflow_runs;
}

function readSyncPullRequests(manifest, targets) {
  return targets.flatMap((target) =>
    readGitHub(`repos/${target}/pulls?state=open&head=${OWNER}:${SYNC_BRANCH}`).map(
      ({ html_url: url, head, auto_merge: autoMerge, created_at: createdAt }) => ({
        target,
        url,
        needsAutoMerge: autoMerge === null && manifest.targets[target].automerge !== false,
        createdAt,
        sha: head.sha,
        runs: readWorkflowRuns(target, head.sha),
      }),
    ),
  );
}

function readSourceObjects(cwd) {
  const entries = execFileSync("git", ["ls-files", "--stage", "-z"], {
    cwd,
    encoding: "utf8",
    maxBuffer: Number.POSITIVE_INFINITY,
  });
  return new Map(
    entries
      .split("\0")
      .filter(Boolean)
      .map((entry) => {
        const [metadata, file] = entry.split("\t");
        return [file, metadata.split(" ")[1]];
      }),
  );
}

function runSyncManifest(cwd, args) {
  const output = execFileSync(
    process.execPath,
    [SYNC_MANIFEST_SCRIPT, ...args, "--source-root", cwd],
    { encoding: "utf8" },
  );
  return output.split("\n").filter(Boolean);
}

function readTargetTreeOrAssumeOutdated(target, ref) {
  try {
    return readGitHub(`repos/${target}/git/trees/${ref}?recursive=1`);
  } catch {
    return { tree: [], truncated: true };
  }
}

function hasSyncedContent(cwd, target, { tree, truncated }, sourceObjects) {
  const files = new Map(tree.map(({ path: file, mode, sha }) => [file, `${mode} ${sha}`]));
  const planned = runSyncManifest(cwd, ["plan", "--targets", target])
    .map((line) => PLANNED_FILE.exec(line))
    .filter(Boolean);
  const retired = lookupRetiredCopies(readDestPathsIndex(cwd), target);
  return (
    !truncated &&
    planned.every(
      ([, mode, source, destination]) =>
        files.get(destination) === `${mode} ${sourceObjects.get(source)}`,
    ) &&
    !retired.some(({ destination, versions }) =>
      versions.includes(files.get(destination)?.split(" ")[1]),
    )
  );
}

function readOutdatedTargets(cwd, targets, pullRequests) {
  const sourceObjects = readSourceObjects(cwd);
  return targets.filter((target) => {
    const pullRequest = pullRequests.find((request) => request.target === target);
    const snapshot = readTargetTreeOrAssumeOutdated(target, pullRequest?.sha ?? "HEAD");
    if (
      snapshot.tree.some(({ path }) => path === SHARED_FILES) &&
      !hasFailingWorkflow(pullRequest?.runs ?? [])
    ) {
      return true;
    }
    return !hasSyncedContent(cwd, target, snapshot, sourceObjects);
  });
}

function writeOutput(key, value) {
  const line = `${key}=${value}\n`;
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, line, "utf8");
  } else {
    process.stdout.write(line);
  }
}

function describeStuckPullRequest({ target, url, runs, needsAutoMerge }) {
  if (!hasFailingWorkflow(runs)) {
    return `The sync pull request of ${target} has been open for more than a day and auto-merge is off, so nothing merges it: ${url}. For example, the merge queue removed it. Read on the pull request why that happened, correct the cause, and turn auto-merge on again. This issue closes once the pull request is merged, or its checks pass with auto-merge on. Not a fix: closing that pull request, or merging it past a rule.`;
  }
  return `The sync pull request of ${target} cannot merge, because the newest run of a workflow on it failed or was cancelled: ${url}. Fix the cause. When the fix changes a synced file in standards, the next nightly run brings it to ${target}; to send it sooner, start Maintenance Sync Standards by hand with dry-run off and targets ${target}. When the fix is in an action that actions.lock pins, the Monday run brings it; to send it sooner, start the same way with advance-own on too. When the cause was elsewhere, or the workflow was cancelled, rerun the workflow.${needsAutoMerge ? " Auto-merge is off too, so turn it on again." : ""} This issue closes once the pull request passes, with auto-merge on unless the target turns it off. Not a fix: closing that pull request, or editing the synced files in it.`;
}

function readOpenIssueBodies() {
  return readGitHub(
    `repos/${process.env.GITHUB_REPOSITORY}/issues?state=open&labels=${STUCK_PULL_REQUEST_LABEL}&per_page=100`,
  ).map(({ body }) => body ?? "");
}

function listIssueUpdates({ targets, pullRequests, stuck, openIssueBodies }) {
  return targets.flatMap((target) => {
    const marker = `stuck-sync ${target}`;
    const pullRequest = stuck.find((candidate) => candidate.target === target);
    const failed = pullRequest !== undefined;
    const isOpen = openIssueBodies.some((body) =>
      body.includes(`<!-- report-failure-issue: ${marker} -->`),
    );
    const needsIssue = failed && !isOpen;
    const isResolved =
      isOpen &&
      pullRequests
        .filter((open) => open.target === target)
        .every(({ runs, needsAutoMerge }) => hasPassed(runs) && !needsAutoMerge);
    if (!needsIssue && !isResolved) return [];
    return [
      {
        target,
        title: `Get the sync pull request of ${target} merged`,
        marker,
        failed,
        body: failed ? describeStuckPullRequest(pullRequest) : "",
        label: STUCK_PULL_REQUEST_LABEL,
      },
    ];
  });
}

function listIssueUpdatesOrWarn(pullRequestStates) {
  try {
    return listIssueUpdates({ ...pullRequestStates, openIssueBodies: readOpenIssueBodies() });
  } catch (error) {
    process.stdout.write(
      `::warning::The sync goes on, but no issue about a stuck pull request is opened or closed, because the open issues could not be read: ${error.message.split("\n").join(" ")}\n`,
    );
    return [];
  }
}

function readNightlyInputs(cwd) {
  const manifestPath = path.join(cwd, "distribution/sync-manifest.yml");
  const manifest = parseYaml(readFileSync(manifestPath, "utf8"));
  const privateTargets = readPrivateTargets(cwd);
  const publicTargets = Object.keys(manifest.targets).filter(
    (target) => !privateTargets.includes(target),
  );
  const pullRequests = readSyncPullRequests(manifest, publicTargets);
  const isLockAdvance = process.env.SCHEDULE === LOCK_ADVANCE_SCHEDULE;
  const selectedPublicTargets = isLockAdvance
    ? publicTargets
    : readOutdatedTargets(cwd, publicTargets, pullRequests);
  const arePrivateTargetsPaused = process.env.PRIVATE_TARGETS_PAUSED === "true";
  if (arePrivateTargetsPaused) {
    const pausedTargets = privateTargets.filter((target) => target in manifest.targets);
    process.stdout.write(
      `::notice::Private targets are paused, so this run leaves out: ${pausedTargets.join(", ")}. To sync one, start the workflow by hand with its name in targets.\n`,
    );
  }
  const stuck = pullRequests.filter(isStuck);
  for (const pullRequest of stuck) {
    process.stdout.write(`::warning::${describeStuckPullRequest(pullRequest)}\n`);
  }
  return {
    manifest,
    privateTargets: arePrivateTargetsPaused ? [] : privateTargets,
    selectedPublicTargets,
    issueUpdates: listIssueUpdatesOrWarn({ targets: publicTargets, pullRequests, stuck }),
  };
}

function main() {
  const { issueUpdates, ...inputs } = readNightlyInputs(process.cwd());
  const targets = selectNightlyTargets(inputs);

  process.stderr.write(`compute-sync-targets: ${targets.join(",") || "<none>"}\n`);
  writeOutput("run", String(targets.length > 0));
  writeOutput("targets", targets.join(","));
  if (issueUpdates.length > 0) writeOutput("issue-updates", JSON.stringify(issueUpdates));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
