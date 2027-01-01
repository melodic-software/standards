#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

import { MANIFEST as SHARED_FILES } from "../components/shared-files/fetch-shared-files.mjs";
import { lookupDestPaths, lookupRetiredCopies, readDestPathsIndex } from "./dest-paths-index.mjs";

const OWNER = "melodic-software";
const SYNC_BRANCH = "chore/standards-sync";
const STUCK_PULL_REQUEST_LABEL = "standards-sync";
const ISSUES = `repos/${process.env.GITHUB_REPOSITORY}/issues`;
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

function readNewestRuns(runs) {
  const newest = new Map();
  for (const run of runs) {
    const known = newest.get(run.workflow_id);
    if (known === undefined || run.run_number > known.run_number) newest.set(run.workflow_id, run);
  }
  return [...newest.values()];
}

function hasFailed({ conclusion }) {
  return !NOT_FAILING.has(conclusion);
}

export function hasFailingWorkflow(runs) {
  return readNewestRuns(runs).some(hasFailed);
}

export function hasPassed(runs) {
  const newest = readNewestRuns(runs);
  const isFinished = newest.length > 0 && newest.every(({ conclusion }) => conclusion !== null);
  return isFinished && !newest.some(hasFailed);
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

function readGitHub(endpoint, flags = []) {
  return JSON.parse(
    execFileSync("gh", ["api", endpoint, ...flags], {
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

function readFailedChecks({ target, runs }) {
  return readNewestRuns(runs)
    .filter(hasFailed)
    .flatMap((run) => {
      const { jobs } = readGitHub(`repos/${target}/actions/runs/${run.id}/jobs?per_page=100`);
      const failedJobs = jobs.filter(hasFailed);
      return failedJobs.length > 0 ? failedJobs : [run];
    });
}

function listReportMarkers({ url, runs }) {
  const failedRuns = readNewestRuns(runs).filter(hasFailed);
  const reasons =
    failedRuns.length > 0
      ? failedRuns.map(({ html_url: link }) => `failed-run: ${link}`)
      : [`auto-merge-off: ${url}`];
  return reasons.map((reason) => `<!-- ${reason} -->`);
}

function describeStuckPullRequest(pullRequest, syncedFiles) {
  const { target, url, runs, needsAutoMerge } = pullRequest;
  const markers = listReportMarkers(pullRequest).join("\n");
  if (!hasFailingWorkflow(runs)) {
    return `The sync pull request of ${target} has been open for more than a day and auto-merge is off, so nothing merges it: ${url}. For example, the merge queue removed it. Read on the pull request why that happened, correct the cause, and turn auto-merge on again. This issue closes once the pull request is merged, or its checks pass with auto-merge on. Not a fix: closing that pull request, or merging it past a rule.\n\n${markers}`;
  }
  const checks = readFailedChecks(pullRequest).map(
    ({ name, html_url: link }) => `[${name}](${link})`,
  );
  return `The sync pull request of ${target} cannot merge: ${url}. Failed or cancelled on its newest commit: ${checks.join(", ")}.

Open the log of the failed check. The file that its error names decides where to repair it:

- It is ${syncedFiles.map((file) => `\`${file}\``).join(", ")}, or a file that \`shared-files.json\` fetches from this repository: repair it in this repository.
- It belongs to an action or a workflow that \`actions.lock\` pins, for example one of melodic-software/ci-workflows: repair it in the repository of that action. Then turn advance-own on for the sync below.
- It is any other file, for example a test that a synced change breaks: ${target} owns it. Repair it there, in a pull request of its own.

Once the repair is merged, start Maintenance Sync Standards by hand with dry-run off and targets ${target}. That builds the sync pull request again on the newest commits of both repositories; a rerun of the failed check would test the old ones. Only when no file is at fault, for example because the workflow was cancelled, rerun it.${needsAutoMerge ? " Auto-merge is off too, so turn it on again." : ""}

This issue closes once the pull request passes, with auto-merge on unless the target turns it off. Not a fix: closing that pull request, or editing the synced files in it.

${markers}`;
}

function isWrittenByWorkflow({ user }) {
  return user.login === "github-actions[bot]";
}

function readOpenIssues() {
  return readGitHub(`${ISSUES}?state=open&labels=${STUCK_PULL_REQUEST_LABEL}&per_page=100`).filter(
    isWrittenByWorkflow,
  );
}

function isReported(pullRequest, issue) {
  const pages = readGitHub(`${ISSUES}/${issue.number}/comments?per_page=100`, [
    "--paginate",
    "--slurp",
  ]);
  const comments = pages.flat().filter(isWrittenByWorkflow);
  const text = [issue, ...comments].map(({ body }) => body).join("\n");
  return listReportMarkers(pullRequest).every((marker) => text.includes(marker));
}

function listIssueUpdates({ targets, pullRequests, openIssues, destPaths }) {
  return targets.flatMap((target) => {
    const marker = `stuck-sync ${target}`;
    const open = pullRequests.filter((pullRequest) => pullRequest.target === target);
    const stuck = open.find(isStuck);
    const issue = openIssues.find(({ body }) =>
      body?.includes(`<!-- report-failure-issue: ${marker} -->`),
    );
    const needsReport = stuck && !(issue && isReported(stuck, issue));
    const isResolved =
      issue && open.every(({ runs, needsAutoMerge }) => hasPassed(runs) && !needsAutoMerge);
    if (!needsReport && !isResolved) return [];
    return [
      {
        target,
        title: `Get the sync pull request of ${target} merged`,
        marker,
        failed: Boolean(needsReport),
        body: needsReport
          ? describeStuckPullRequest(stuck, lookupDestPaths(destPaths, target))
          : "",
        label: STUCK_PULL_REQUEST_LABEL,
      },
    ];
  });
}

function readTargets(cwd) {
  const manifestPath = path.join(cwd, "distribution/sync-manifest.yml");
  const manifest = parseYaml(readFileSync(manifestPath, "utf8"));
  const privateTargets = readPrivateTargets(cwd);
  const publicTargets = Object.keys(manifest.targets).filter(
    (target) => !privateTargets.includes(target),
  );
  const pullRequests = readSyncPullRequests(manifest, publicTargets);
  return { manifest, privateTargets, publicTargets, pullRequests };
}

function readNightlyInputs(cwd) {
  const { manifest, privateTargets, publicTargets, pullRequests } = readTargets(cwd);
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
  for (const { target, url } of pullRequests.filter(isStuck)) {
    process.stdout.write(
      `::warning::The sync pull request of ${target} cannot merge: ${url}. The hourly PR Automerge Dependabot Fleet run opens an issue here that says how to repair it.\n`,
    );
  }
  return {
    manifest,
    privateTargets: arePrivateTargetsPaused ? [] : privateTargets,
    selectedPublicTargets,
  };
}

function writeNightlyTargets(cwd) {
  const targets = selectNightlyTargets(readNightlyInputs(cwd));

  process.stderr.write(`compute-sync-targets: ${targets.join(",") || "<none>"}\n`);
  writeOutput("run", String(targets.length > 0));
  writeOutput("targets", targets.join(","));
}

function writeIssueUpdates(cwd) {
  const { publicTargets, pullRequests } = readTargets(cwd);
  const issueUpdates = listIssueUpdates({
    targets: publicTargets,
    pullRequests,
    openIssues: readOpenIssues(),
    destPaths: readDestPathsIndex(cwd),
  });
  if (issueUpdates.length > 0) writeOutput("issue-updates", JSON.stringify(issueUpdates));
}

function main() {
  const write = process.argv[2] === "report" ? writeIssueUpdates : writeNightlyTargets;
  write(process.cwd());
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
