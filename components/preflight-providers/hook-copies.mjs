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
const FETCHED_FOLDER = "matching-copies";
const COMPLETE_MARKER = "complete";
const FAILURE = "failure";
export const CLONE_LIMIT_MS = 7000;
const ABANDONED_LOCK_MS = 2 * CLONE_LIMIT_MS + 1000;
const SAME_MOMENT_MS = 60_000;
const SAME_OUTAGE_MS = 2 * CLONE_LIMIT_MS;
const UNUSED_MS = 24 * 60 * 60 * 1000;
const WAIT_MS = 50;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const PROVIDER = "components/preflight-providers/provider.mjs";

const copyName = (repository) => `${repository}-${BRANCH}`;

const isSameFolder = (first, second) =>
  existsSync(first) && realpathSync.native(first) === realpathSync.native(second);

export class CopiesDoNotMatchError extends Error {
  constructor(reason, copiesDir) {
    super(reason);
    this.name = "CopiesDoNotMatchError";
    this.copiesDir = copiesDir;
  }
}

export function findCopiesDir(ciWorkflowsDir) {
  const copiesDir = path.dirname(ciWorkflowsDir);
  const isInUse =
    isSameFolder(path.join(copiesDir, copyName("standards")), getStandardsRoot()) &&
    existsSync(path.join(ciWorkflowsDir, ".git"));
  return isInUse ? copiesDir : "";
}

function git(...args) {
  const { error, status, stdout, stderr } = spawnSync("git", args, {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    timeout: CLONE_LIMIT_MS,
  });
  if (error?.code === "ETIMEDOUT") throw new Error(`no answer in ${CLONE_LIMIT_MS / 1000} seconds`);
  if (error) throw error;
  if (status !== 0) throw new Error(stderr.trim().split(/\r?\n/u)[0]);
  return stdout.trim();
}

function describeCopy(copiesDir, repository) {
  const name = copyName(repository);
  const commit = git("-C", path.join(copiesDir, name), "log", "-1", "--format=%h of %cI");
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

function cloneBoth(copiesDir, home, commits) {
  const folder = mkdtempSync(path.join(home, `${commits}-`));
  try {
    for (const repository of FETCH_ORDER) {
      const copy = path.join(copiesDir, copyName(repository));
      const url = git("-C", copy, "remote", "get-url", "origin");
      const shallow = ["--quiet", "--depth", "1", "--branch", BRANCH];
      git("clone", ...shallow, "--", url, path.join(folder, repository));
    }
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    writeFileSync(path.join(home, FAILURE), error.message);
    throw error;
  }
  writeFileSync(path.join(folder, COMPLETE_MARKER), "");
  return folder;
}

function makeDueForLefthook(copiesDir) {
  for (const repository of FETCH_ORDER) {
    const lastFetch = path.join(copiesDir, copyName(repository), ".git/FETCH_HEAD");
    if (existsSync(lastFetch)) utimesSync(lastFetch, 0, 0);
  }
}

async function fetchBoth(copiesDir) {
  const home = path.join(copiesDir, "..", FETCHED_FOLDER);
  const lock = path.join(home, "lock");
  const commits = FETCH_ORDER.map((repository) =>
    git("-C", path.join(copiesDir, copyName(repository)), "rev-parse", "--short=8", "HEAD"),
  ).join("-");
  mkdirSync(home, { recursive: true });
  while (!claim(lock)) await sleep(WAIT_MS);
  try {
    const fetched = findFetched(home, commits);
    if (fetched) return fetched;
    const failure = path.join(home, FAILURE);
    if (ageOf(failure) < SAME_OUTAGE_MS) throw new Error(readFileSync(failure, "utf8"));
    removeUnused(home);
    const folder = cloneBoth(copiesDir, home, commits);
    makeDueForLefthook(copiesDir);
    return folder;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function refuse({ checkId, copiesDir, reason, cause }) {
  const copies = FETCH_ORDER.map((repository) => describeCopy(copiesDir, repository)).join(", ");
  return makeNotCheckedDiagnostic({
    checkId,
    rule: "copies-do-not-match",
    message: `The cached copies of standards and ci-workflows are of different age and do not match: ${copies}. Fetching both again failed: ${cause}. Because of the old copy, the check stopped with: ${reason}`,
    remediation:
      "With a network, run: lefthook install. It refreshes both copies. Not a fix: changing standards or ci-workflows, whose newest versions may already match.",
  });
}

export async function runWithMatchingCopies(
  { message: reason, copiesDir },
  { checkId, repoRoot, files, baseRef, visibility, env },
) {
  let folder;
  try {
    folder = await fetchBoth(copiesDir);
  } catch (error) {
    return { refusal: refuse({ checkId, copiesDir, reason, cause: error.message }) };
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
