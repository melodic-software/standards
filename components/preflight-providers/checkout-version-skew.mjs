import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

import { getStandardsRoot } from "./automation-config.mjs";
import { makeNotCheckedDiagnostic } from "./diagnostic.mjs";

const BRANCH = "main";
// A key reaches ci-workflows before standards, so the later fetch must be ci-workflows:
// https://github.com/melodic-software/standards/blob/main/components/check-defaults/README.md#delivery
const FETCH_ORDER = Object.freeze(["standards", "ci-workflows"]);
const FETCHED_FOLDER = "fresh-checkouts";
const COMPLETE_MARKER = "complete";
const FAILURE = "failure";
export const REFRESH_LIMIT_MS = 8000;
const ABANDONED_LOCK_MS = REFRESH_LIMIT_MS + 1000;
const SAME_MOMENT_MS = 60_000;
const SAME_OUTAGE_MS = 15_000;
const UNUSED_MS = 24 * 60 * 60 * 1000;
const WAIT_MS = 50;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const PROVIDER = "components/preflight-providers/provider.mjs";

const checkoutName = (repository) => `${repository}-${BRANCH}`;

const isSameFolder = (first, second) =>
  existsSync(first) && realpathSync.native(first) === realpathSync.native(second);

export class VersionSkewError extends Error {
  constructor(reason, checkoutsDir) {
    super(reason);
    this.name = "VersionSkewError";
    this.checkoutsDir = checkoutsDir;
  }
}

export function findCheckoutsDir(ciWorkflowsDir) {
  const checkoutsDir = path.dirname(ciWorkflowsDir);
  const isInUse =
    isSameFolder(path.join(checkoutsDir, checkoutName("standards")), getStandardsRoot()) &&
    existsSync(path.join(ciWorkflowsDir, ".git"));
  return isInUse ? checkoutsDir : "";
}

function runGit(args, limitMs = REFRESH_LIMIT_MS) {
  const { error, status, stdout, stderr } = spawnSync("git", args, {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_COMMON_DIR: undefined,
      GIT_DIR: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_TERMINAL_PROMPT: "0",
      GIT_WORK_TREE: undefined,
    },
    timeout: Math.max(1, limitMs),
  });
  if (error?.code === "ETIMEDOUT")
    throw new Error(`no answer in ${REFRESH_LIMIT_MS / 1000} seconds`);
  if (error) throw error;
  if (status !== 0) throw new Error(stderr.trim().split(/\r?\n/u)[0]);
  return stdout.trim();
}

const git = (...args) => runGit(args);

function describeCheckout(checkoutsDir, repository) {
  const name = checkoutName(repository);
  const commit = git("-C", path.join(checkoutsDir, name), "log", "-1", "--format=%h of %cI");
  return `${name} is at ${commit}`;
}

const ageOf = (file) =>
  Date.now() - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Number.NEGATIVE_INFINITY);

function findFetched(home, commits) {
  const name = readdirSync(home)
    .filter((entry) => entry.startsWith(commits))
    .find((entry) => ageOf(path.join(home, entry, COMPLETE_MARKER)) < SAME_MOMENT_MS);
  return name && path.join(home, name);
}

function claim(lock) {
  try {
    mkdirSync(lock);
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const age = ageOf(lock);
  if (Number.isFinite(age) && age > ABANDONED_LOCK_MS)
    rmSync(lock, { recursive: true, force: true });
  return false;
}

function removeUnused(home) {
  for (const entry of readdirSync(home)) {
    const folder = path.join(home, entry);
    const age = ageOf(folder);
    if (Number.isFinite(age) && age > UNUSED_MS) rmSync(folder, { recursive: true, force: true });
  }
}

function cloneBoth(checkoutsDir, home, commits) {
  const folder = mkdtempSync(path.join(home, `${commits}-`));
  const deadline = Date.now() + REFRESH_LIMIT_MS;
  try {
    for (const repository of FETCH_ORDER) {
      const checkout = path.join(checkoutsDir, checkoutName(repository));
      const url = git("-C", checkout, "remote", "get-url", "origin");
      const shallow = ["--quiet", "--depth", "1", "--branch", BRANCH];
      const clone = ["clone", ...shallow, "--", url, path.join(folder, repository)];
      runGit(clone, deadline - Date.now());
    }
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    writeFileSync(path.join(home, FAILURE), error.message);
    throw error;
  }
  writeFileSync(path.join(folder, COMPLETE_MARKER), "");
  return folder;
}

function makeDueForLefthook(checkoutsDir) {
  for (const repository of FETCH_ORDER) {
    const lastFetch = path.join(checkoutsDir, checkoutName(repository), ".git/FETCH_HEAD");
    if (existsSync(lastFetch)) utimesSync(lastFetch, 0, 0);
  }
}

async function fetchBoth(checkoutsDir) {
  const home = path.join(checkoutsDir, "..", FETCHED_FOLDER);
  const lock = path.join(home, "lock");
  const commits = FETCH_ORDER.map((repository) =>
    git("-C", path.join(checkoutsDir, checkoutName(repository)), "rev-parse", "--short=8", "HEAD"),
  ).join("-");
  mkdirSync(home, { recursive: true });
  while (!claim(lock)) await sleep(WAIT_MS);
  try {
    const fetched = findFetched(home, commits);
    if (fetched) return fetched;
    const failure = path.join(home, FAILURE);
    if (ageOf(failure) < SAME_OUTAGE_MS) throw new Error(readFileSync(failure, "utf8"));
    removeUnused(home);
    const folder = cloneBoth(checkoutsDir, home, commits);
    makeDueForLefthook(checkoutsDir);
    return folder;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function refuse({ checkId, checkoutsDir, reason, cause }) {
  const checkouts = FETCH_ORDER.map((repository) =>
    describeCheckout(checkoutsDir, repository),
  ).join(", ");
  return makeNotCheckedDiagnostic({
    checkId,
    rule: "version-skew",
    message: `Version skew: the checkouts of standards and ci-workflows do not match: ${checkouts}. Fetching both again failed: ${cause}. Because of the older checkout, the check stopped with: ${reason}`,
    remediation:
      "With a network, run: lefthook install. It refreshes both checkouts. Not a fix: changing standards or ci-workflows, whose newest versions may already match.",
  });
}

export async function runWithFreshCheckouts(
  { message: reason, checkoutsDir },
  { checkId, repoRoot, files, baseRef, visibility, env },
) {
  let folder;
  try {
    folder = await fetchBoth(checkoutsDir);
  } catch (error) {
    return { refusal: refuse({ checkId, checkoutsDir, reason, cause: error.message }) };
  }
  const options = ["--repo", repoRoot, "--check", checkId, "--visibility", visibility];
  if (baseRef) options.push("--base", baseRef);
  if (files) options.push("--files-stdin");
  const run = spawnSync(
    process.execPath,
    [path.join(folder, "standards", PROVIDER), "check", ...options],
    {
      input: (files ?? []).join("\n"),
      encoding: "utf8",
      env: { ...env, PREFLIGHT_CI_WORKFLOWS_DIR: path.join(folder, "ci-workflows") },
      maxBuffer: MAX_OUTPUT_BYTES,
    },
  );
  if (run.error) throw run.error;
  return { run };
}
