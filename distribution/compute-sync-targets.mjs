#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

const ZERO_SHA = /^0+$/u;
const HEX_SHA = /^[0-9a-f]{40}$/iu;
const OWNER = "melodic-software";
const SYNC_BRANCH = "chore/standards-sync";
const PRIVATE_INVENTORY_SCRIPT = path.join(
  import.meta.dirname,
  "../components/lychee/private-repo-inventory.sh",
);
const NOT_FAILING = new Set([null, "success", "neutral", "skipped"]);

export const FULL_SWEEP_PATHS = new Set([
  ".github/workflows/maintenance-sync-standards.yml",
  "distribution/compute-sync-targets.mjs",
  "distribution/package-lock.json",
  "distribution/package.json",
  "distribution/sync-manifest-git.mjs",
  "distribution/sync-manifest-overrides.mjs",
  "distribution/sync-manifest.mjs",
  "distribution/sync-manifest.schema.json",
  "distribution/sync-manifest.sh",
  "distribution/validate-sync-manifest.mjs",
]);

function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.keys(value)
    .sort((left, right) => left.localeCompare(right))
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  return `{${entries.join(",")}}`;
}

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
      allTargets.filter((target) => privateTargets.includes(target)),
      "nightly-private-targets",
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
        canonicalJson(beforeManifest.components[component] ?? null) !==
        canonicalJson(afterManifest.components[component] ?? null)
      ) {
        impactedComponents.add(component);
      }
    }
    for (const [target, afterTarget] of Object.entries(afterManifest.targets)) {
      const beforeTarget = beforeManifest.targets[target];
      if (
        beforeTarget === undefined ||
        canonicalJson(beforeTarget) !== canonicalJson(afterTarget)
      ) {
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

  if (impactedTargets.size === 0) {
    return selectTargets([], "no-impacted-targets");
  }
  const selected = publicTargets.filter((target) => impactedTargets.has(target));
  if (selected.length === 0) {
    return selectTargets([], "only-private-targets-impacted");
  }
  if (selected.length === publicTargets.length) {
    return selectTargets(selected, "all-public-targets-impacted");
  }
  return selectTargets(selected, `delta:${selected.length}/${publicTargets.length}`);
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

function readFailingSyncPullRequests(targets) {
  return targets.flatMap((target) =>
    readGitHub(`repos/${target}/pulls?state=open&head=${OWNER}:${SYNC_BRANCH}`)
      .filter(({ head }) => {
        const runs = readGitHub(`repos/${target}/actions/runs?head_sha=${head.sha}&per_page=100`);
        return hasFailingWorkflow(runs.workflow_runs);
      })
      .map(({ html_url: url }) => url),
  );
}

function readGitChangedFiles(cwd, beforeSha, afterSha) {
  if (!beforeSha || ZERO_SHA.test(beforeSha) || !HEX_SHA.test(beforeSha)) {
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
  if (!ref || ZERO_SHA.test(ref)) return null;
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
    changedFiles,
    beforeManifest:
      changedFiles?.includes(manifestPath) === true
        ? readGitManifest(cwd, beforeSha, manifestPath)
        : null,
    afterManifest: parseYaml(readFileSync(path.join(cwd, manifestPath), "utf8")),
    privateTargets: readPrivateTargets(cwd),
    manifestPath,
  };
}

function reportFailingSyncPullRequests({ afterManifest, privateTargets }) {
  const failing = readFailingSyncPullRequests(
    Object.keys(afterManifest.targets).filter((target) => !privateTargets.includes(target)),
  );
  for (const url of failing) {
    process.stdout.write(
      `::error::No private repository was synced, because this public sync pull request fails: ${url}. Fix the cause in standards, let that pull request pass, then rerun this job. For an urgent fix, start this workflow by hand and name the targets.\n`,
    );
  }
  return failing.length > 0;
}

function main() {
  const eventName = process.env.EVENT_NAME || "";
  const inputTargets = process.env.INPUT_TARGETS || "";
  const inputs =
    eventName === "push" || eventName === "schedule" ? readSelectionInputs(process.cwd()) : {};
  if (eventName === "schedule" && reportFailingSyncPullRequests(inputs)) {
    process.exitCode = 1;
    return;
  }
  const result = computeImpactedTargets({ eventName, inputTargets, ...inputs });

  process.stderr.write(
    `compute-sync-targets: run=${String(result.run)} targets=${result.targets || (result.run ? "<all>" : "<none>")} (${result.reason})\n`,
  );
  writeOutput("run", String(result.run));
  writeOutput("targets", result.targets);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
