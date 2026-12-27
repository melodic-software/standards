import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const NUL = String.fromCharCode(0);
export const CONTROL_RE = new RegExp(
  `[${NUL}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
);
const SPAWN_OPTS = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 };

export class SyncManifestError extends Error {
  constructor(message) {
    super(message);
    this.name = "SyncManifestError";
  }
}

export function die(message) {
  throw new SyncManifestError(message);
}

export function runGit(args) {
  return spawnSync("git", args, {
    ...SPAWN_OPTS,
    env: { ...process.env, LC_ALL: "C" },
  });
}

export function requireCommand(name) {
  const probe = spawnSync(name, ["--version"], SPAWN_OPTS);
  if (probe.error) die(`required command not found: ${name}`);
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

export function realPath(p) {
  return fs.realpathSync.native(p);
}

export function gitToplevel(dir) {
  const probe = runGit(["-C", dir, "rev-parse", "--show-toplevel"]);
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.replace(/\r?\n$/, "");
}

export function canonicalGitRoot(requested) {
  if (!isDirectory(requested)) die(`Git root does not exist: ${requested}`);
  const physical = realPath(requested);
  const toplevel = gitToplevel(physical);
  if (toplevel === null) die(`not a Git worktree: ${requested}`);
  const gitRoot = realPath(toplevel);
  if (physical !== gitRoot) {
    die(`path must be the Git worktree root (got ${physical}, root is ${gitRoot})`);
  }
  return physical;
}

let indexCacheRoot = "";
let indexEntryCache = new Map();
let worktreeHashCache = new Map();

export function resetIndexCache() {
  indexCacheRoot = "";
  indexEntryCache = new Map();
  worktreeHashCache = new Map();
}

function useIndexCacheRoot(root) {
  if (indexCacheRoot === root) return;
  indexCacheRoot = root;
  indexEntryCache = new Map();
  worktreeHashCache = new Map();
}

// A directory pathspec also selects its descendants, so only exact path matches are attributed.
// https://git-scm.com/docs/gitglossary
export function prefetchIndexEntries(root, paths) {
  if (paths.length === 0) return true;
  useIndexCacheRoot(root);
  const toFetch = [...new Set(paths)].filter((p) => !indexEntryCache.has(p));
  for (const p of toFetch) indexEntryCache.set(p, []);
  if (toFetch.length === 0) return true;
  const want = new Set(toFetch);
  const result = runGit([
    "-C",
    root,
    "--literal-pathspecs",
    "-c",
    "core.quotePath=false",
    "ls-files",
    "--stage",
    "-z",
    "--",
    ...toFetch,
  ]);
  if (result.error || result.status !== 0) return false;
  for (const line of result.stdout.split(NUL)) {
    const tab = line.indexOf("\t");
    if (tab === -1) continue;
    const metadata = line.slice(0, tab);
    const recorded = line.slice(tab + 1);
    if (!want.has(recorded)) continue;
    indexEntryCache.get(recorded).push(metadata.split(" ").filter(Boolean));
  }
  return true;
}

export function readExactIndexEntries(root, p) {
  if (!prefetchIndexEntries(root, [p])) {
    die(`could not inspect Git index path: ${p}`);
  }
  return indexEntryCache.get(p);
}

export function prefetchWorktreeHashes(root, paths) {
  if (paths.length === 0) return true;
  useIndexCacheRoot(root);
  const toHash = [...new Set(paths)].filter((p) => !worktreeHashCache.has(p));
  if (toHash.length === 0) return true;
  const result = runGit(["-C", root, "hash-object", "--no-filters", "--", ...toHash]);
  if (result.error || result.status !== 0) return false;
  const hashes = result.stdout.split("\n").filter((line) => line !== "");
  if (hashes.length !== toHash.length) return false;
  for (let i = 0; i < toHash.length; i += 1) {
    worktreeHashCache.set(toHash[i], hashes[i]);
  }
  return true;
}

export function isRegularMode(mode) {
  return mode === "100644" || mode === "100755";
}

function assertTrackedRegularShape(root, p, purpose) {
  const entries = readExactIndexEntries(root, p);
  if (entries.length !== 1) {
    die(`${purpose} must be exactly one tracked stage-0 file: ${p}`);
  }
  const [mode, object, stage] = entries[0];
  if (stage !== "0") die(`${purpose} is unmerged in the Git index: ${p}`);
  if (!isRegularMode(mode)) {
    die(`${purpose} must be a regular Git file (mode is ${mode}): ${p}`);
  }
  if (/^0+$/.test(object)) die(`${purpose} has no indexed object yet: ${p}`);
  const stat = lstatOrNull(path.join(root, p));
  if (!stat?.isFile() || stat.isSymbolicLink()) {
    die(`${purpose} must exist as a non-symlink regular worktree file: ${p}`);
  }
  return entries[0];
}

export function trackedRegularMode(root, p, purpose) {
  const [mode, object] = assertTrackedRegularShape(root, p, purpose);
  prefetchWorktreeHashes(root, [p]);
  const worktreeObject = worktreeHashCache.get(p);
  if (worktreeObject === undefined) {
    die(`could not hash ${purpose} worktree file: ${p}`);
  }
  if (worktreeObject !== object) {
    die(`${purpose} worktree bytes differ from the indexed object: ${p}`);
  }
  return mode;
}
