#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parse as parseYaml } from "yaml";

const ZERO_SHA = /^0+$/u;
const HEX_SHA = /^[0-9a-f]{40}$/iu;
const OWNER = "melodic-software";
const SYNC_BRANCH = "chore/standards-sync";
const SKIPPED_TARGET_LABEL = "standards-sync";
const PRIVATE_INVENTORY_SCRIPT = path.join(
  import.meta.dirname,
  "../components/lychee/private-repo-inventory.sh",
);
const SYNC_MANIFEST_SCRIPT = path.join(import.meta.dirname, "sync-manifest.mjs");
const LOCK_ADVANCE_SCHEDULE = "17 6 * * 1";
const PLANNED_FILE = /^ {4}(\d{6}) (\S+) -> (\S+)$/u;
const NOT_FAILING = new Set([null, "success", "neutral", "skipped"]);

export const FULL_SWEEP_PATHS = new Set([
  ".github/workflows/maintenance-sync-standards.yml",
  "distribution/compute-sync-targets.mjs",
  "distribution/package-lock.json",
  "distribution/package.json",
  "distribution/sync-manifest-git.mjs",
  "distribution/sync-manifest-overrides.mjs",
  "distribution/sync-manifest-yaml.mjs",
  "distribution/sync-manifest.mjs",
  "distribution/sync-manifest.schema.json",
  "distribution/sync-manifest.sh",
  "distribution/validate-sync-manifest.mjs",
]);

function selectTargets(targets, reason) {
  return { run: targets.length > 0, targets: targets.join(","), reason };
}

export function computeImpactedTargets({
  eventName,
  inputTargets = "",
  changedFiles,
  beforeManifest,
  afterManifest,
  privateTargets,
  outdatedTargets = [],
  manifestPath = "distribution/sync-manifest.yml",
}) {
  if (eventName !== "push" && eventName !== "schedule") {
    return {
      run: true,
      targets: inputTargets.trim(),
      reason: `event:${eventName || "unknown"}`,
    };
  }
  if (!afterManifest?.components || !afterManifest?.targets) {
    throw new Error(`${manifestPath} must declare components and targets`);
  }
  const allTargets = Object.keys(afterManifest.targets).sort((left, right) =>
    left.localeCompare(right),
  );
  if (eventName === "schedule") {
    return selectTargets(
      allTargets.filter(
        (target) => privateTargets.includes(target) || outdatedTargets.includes(target),
      ),
      "nightly-private-and-outdated-targets",
    );
  }
  const publicTargets = allTargets.filter((target) => !privateTargets.includes(target));
  if (!Array.isArray(changedFiles)) {
    return selectTargets(publicTargets, "diff-unavailable");
  }
  if (changedFiles.some((filePath) => FULL_SWEEP_PATHS.has(filePath))) {
    return selectTargets(publicTargets, "engine-or-workflow-changed");
  }

  const changedSet = new Set(changedFiles);
  const impactedComponents = new Set();
  const impactedTargets = new Set();

  if (changedSet.has(manifestPath)) {
    if (!beforeManifest?.components || !beforeManifest?.targets) {
      return selectTargets(publicTargets, "before-manifest-unavailable");
    }
    const allComponentNames = new Set([
      ...Object.keys(beforeManifest.components),
      ...Object.keys(afterManifest.components),
    ]);
    for (const component of allComponentNames) {
      if (
        !isDeepStrictEqual(
          beforeManifest.components[component] ?? null,
          afterManifest.components[component] ?? null,
        )
      ) {
        impactedComponents.add(component);
      }
    }
    for (const [target, afterTarget] of Object.entries(afterManifest.targets)) {
      if (!isDeepStrictEqual(beforeManifest.targets[target], afterTarget)) {
        impactedTargets.add(target);
      }
    }
  }

  for (const [component, definition] of Object.entries(afterManifest.components)) {
    const sources = Object.keys(definition?.files ?? {});
    if (sources.some((source) => changedSet.has(source))) {
      impactedComponents.add(component);
    }
  }

  let grew = true;
  while (grew) {
    grew = false;
    for (const [component, definition] of Object.entries(afterManifest.components)) {
      if (impactedComponents.has(component)) continue;
      const deps = definition?.requires ?? [];
      if (deps.some((dep) => impactedComponents.has(dep))) {
        impactedComponents.add(component);
        grew = true;
      }
    }
  }

  for (const target of allTargets) {
    const managed = afterManifest.targets[target]?.managed ?? [];
    if (managed.some((component) => impactedComponents.has(component))) {
      impactedTargets.add(target);
    }
  }

  const affected = publicTargets.filter((target) => impactedTargets.has(target));
  const selected = publicTargets.filter(
    (target) => impactedTargets.has(target) || outdatedTargets.includes(target),
  );
  if (selected.length === 0) {
    return selectTargets(
      [],
      impactedTargets.size === 0 ? "no-impacted-targets" : "only-private-targets-impacted",
    );
  }
  if (affected.length === publicTargets.length) {
    return selectTargets(selected, "all-public-targets-impacted");
  }
  const delta = `delta:${affected.length}/${publicTargets.length}`;
  const outdatedCount = selected.length - affected.length;
  return selectTargets(selected, outdatedCount > 0 ? `${delta} outdated:${outdatedCount}` : delta);
}

export function hasFailingWorkflow(runs) {
  const newest = new Map();
  for (const run of runs) {
    const known = newest.get(run.workflow_id);
    if (known === undefined || run.run_number > known.run_number) newest.set(run.workflow_id, run);
  }
  return [...newest.values()].some(({ conclusion }) => !NOT_FAILING.has(conclusion));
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

function readSyncPullRequests(targets) {
  return targets.flatMap((target) =>
    readGitHub(`repos/${target}/pulls?state=open&head=${OWNER}:${SYNC_BRANCH}`).map(
      ({ html_url: url, head }) => ({ target, url, sha: head.sha }),
    ),
  );
}

function isFailing({ target, sha }) {
  const runs = readGitHub(`repos/${target}/actions/runs?head_sha=${sha}&per_page=100`);
  return hasFailingWorkflow(runs.workflow_runs);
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

function readTargetTree(target, ref) {
  return readGitHub(`repos/${target}/git/trees/${ref}?recursive=1`);
}

function readTargetTreeOrAssumeOutdated(target, ref) {
  try {
    return readTargetTree(target, ref);
  } catch {
    return { tree: [], truncated: true };
  }
}

function hasSyncedContent(cwd, target, { tree, truncated }, sourceObjects) {
  const files = new Map(tree.map(({ path: file, mode, sha }) => [file, `${mode} ${sha}`]));
  const planned = runSyncManifest(cwd, ["plan", "--targets", target])
    .map((line) => PLANNED_FILE.exec(line))
    .filter(Boolean);
  const retired = runSyncManifest(cwd, ["retired-paths", "--target", target]);
  return (
    !truncated &&
    planned.every(
      ([, mode, source, destination]) =>
        files.get(destination) === `${mode} ${sourceObjects.get(source)}`,
    ) &&
    !retired.some((file) => files.has(file))
  );
}

function readOutdatedTargets(cwd, targets, pullRequests, readTree) {
  const sourceObjects = readSourceObjects(cwd);
  return targets.filter((target) => {
    const ref = pullRequests.find((pullRequest) => pullRequest.target === target)?.sha ?? "HEAD";
    return !hasSyncedContent(cwd, target, readTree(target, ref), sourceObjects);
  });
}

function readGitChangedFiles(cwd, beforeSha, afterSha) {
  if (ZERO_SHA.test(beforeSha) || !HEX_SHA.test(beforeSha)) {
    return null;
  }
  try {
    const out = execFileSync("git", ["diff", "--name-only", beforeSha, afterSha], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return null;
  }
}

function readGitManifest(cwd, ref, manifestPath) {
  try {
    const raw = execFileSync("git", ["show", `${ref}:${manifestPath}`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return parseYaml(raw);
  } catch {
    return null;
  }
}

function writeOutput(key, value) {
  const line = `${key}=${value}\n`;
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, line, "utf8");
  } else {
    process.stdout.write(line);
  }
}

function readSelectionInputs(cwd) {
  const beforeSha = (process.env.BEFORE_SHA || "").trim();
  const afterSha = (process.env.AFTER_SHA || "HEAD").trim() || "HEAD";
  const manifestPath = process.env.MANIFEST_PATH || "distribution/sync-manifest.yml";
  const changedFiles = readGitChangedFiles(cwd, beforeSha, afterSha);
  return {
    beforeSha,
    changedFiles,
    beforeManifest: changedFiles?.includes(manifestPath)
      ? readGitManifest(cwd, beforeSha, manifestPath)
      : null,
    afterManifest: parseYaml(readFileSync(path.join(cwd, manifestPath), "utf8")),
    privateTargets: readPrivateTargets(cwd),
    manifestPath,
  };
}

function listPublicTargets({ afterManifest, privateTargets }) {
  return Object.keys(afterManifest.targets).filter((target) => !privateTargets.includes(target));
}

function listTargetsAffectedUntilMain(cwd, inputs) {
  const changedFiles = readGitChangedFiles(cwd, inputs.beforeSha, "origin/main");
  return computeImpactedTargets({ ...inputs, eventName: "push", changedFiles }).targets.split(",");
}

function readUnaffectedOutdatedTargets(cwd, inputs) {
  const affected = listTargetsAffectedUntilMain(cwd, inputs);
  const unaffected = listPublicTargets(inputs).filter((target) => !affected.includes(target));
  const pullRequests = readSyncPullRequests(unaffected);
  const outdated = readOutdatedTargets(cwd, unaffected, pullRequests, readTargetTree);
  const failing = pullRequests
    .filter(({ target }) => outdated.includes(target))
    .filter(isFailing)
    .map(({ target }) => target);
  return outdated.filter((target) => !failing.includes(target));
}

function readPushInputs(cwd) {
  const inputs = readSelectionInputs(cwd);
  try {
    return { ...inputs, outdatedTargets: readUnaffectedOutdatedTargets(cwd, inputs) };
  } catch (error) {
    process.stdout.write(
      `::warning::This run syncs only the repositories that its push affects, because the others could not be checked for an earlier sync that is still missing: ${error.message.trim().split("\n").join(" ")}. The next push or nightly run checks them again. To check sooner, rerun this job once GitHub answers again.\n`,
    );
    return inputs;
  }
}

function describeSkippedTarget({ target, url }) {
  return `The nightly run skips ${target}, because the newest run of a workflow on its sync pull request failed or was cancelled: ${url}. Fix the cause, usually in standards, then start Maintenance Sync Standards by hand with dry-run off and targets ${target}. If the workflow was cancelled, rerun it. The first nightly run after the pull request passes includes ${target} again. Not a fix: closing that pull request, or editing the synced files in it.`;
}

function readOpenIssueBodies() {
  return readGitHub(
    `repos/${process.env.GITHUB_REPOSITORY}/issues?state=open&labels=${SKIPPED_TARGET_LABEL}&per_page=100`,
  ).map(({ body }) => body ?? "");
}

function listIssueUpdates(targets, failing, openIssueBodies) {
  return targets.flatMap((target) => {
    const marker = `skipped-sync ${target}`;
    const pullRequest = failing.find((candidate) => candidate.target === target);
    const failed = pullRequest !== undefined;
    const isOpen = openIssueBodies.some((body) =>
      body.includes(`<!-- report-failure-issue: ${marker} -->`),
    );
    if (failed === isOpen) return [];
    return [
      {
        target,
        title: `Fix the failing sync pull request of ${target}`,
        marker,
        failed,
        body: failed ? describeSkippedTarget(pullRequest) : "",
        label: SKIPPED_TARGET_LABEL,
      },
    ];
  });
}

function readNightlyInputs(cwd) {
  const inputs = readSelectionInputs(cwd);
  const publicTargets = listPublicTargets(inputs);
  const pullRequests = readSyncPullRequests(publicTargets);
  const failing = pullRequests.filter(isFailing);
  for (const pullRequest of failing) {
    process.stdout.write(`::warning::${describeSkippedTarget(pullRequest)}\n`);
  }
  const passing = publicTargets.filter(
    (target) => !failing.some((pullRequest) => pullRequest.target === target),
  );
  const outdatedTargets =
    process.env.SCHEDULE === LOCK_ADVANCE_SCHEDULE
      ? passing
      : readOutdatedTargets(cwd, passing, pullRequests, readTargetTreeOrAssumeOutdated);
  const issueUpdates = listIssueUpdates(publicTargets, failing, readOpenIssueBodies());
  return { ...inputs, outdatedTargets, issueUpdates };
}

const INPUT_READERS = new Map([
  ["push", readPushInputs],
  ["schedule", readNightlyInputs],
]);

function main() {
  const eventName = process.env.EVENT_NAME || "";
  const inputTargets = process.env.INPUT_TARGETS || "";
  const { issueUpdates = [], ...inputs } = INPUT_READERS.has(eventName)
    ? INPUT_READERS.get(eventName)(process.cwd())
    : {};
  const result = computeImpactedTargets({ eventName, inputTargets, ...inputs });

  process.stderr.write(
    `compute-sync-targets: run=${String(result.run)} targets=${result.targets || (result.run ? "<all>" : "<none>")} (${result.reason})\n`,
  );
  writeOutput("run", String(result.run));
  writeOutput("targets", result.targets);
  if (issueUpdates.length > 0) writeOutput("issue-updates", JSON.stringify(issueUpdates));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
