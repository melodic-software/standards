import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const ABSENT_REVISION_STATUS = 1;
const COMPARE_INDEX = "--cached";
const ABSENT_MODE = "000000";
const SUBMODULE_MODE = "160000";
const FOLDER_ENTRY = { mode: "040000", type: "tree", oid: "" };

export function runGit(rootDir, args, input) {
  return spawnSync("git", args, { cwd: rootDir, input, maxBuffer: Number.POSITIVE_INFINITY });
}

export function gitReadError(rootDir, args, result) {
  const reason = (result.error?.message ?? result.stderr.toString("utf8")).trim();
  return new Error(
    `git ${args.join(" ")} failed in ${rootDir}: ${reason}. Fix: run that command there and correct what it reports; git fetch --refetch origin restores a missing object. Not a fix: running without --base-ref.`,
  );
}

export function readGit(rootDir, args, input) {
  const result = runGit(rootDir, args, input);
  if (result.status !== 0) throw gitReadError(rootDir, args, result);
  return result.stdout.toString("utf8");
}

export function resolveCommit(rootDir, revision) {
  const args = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`];
  const result = runGit(rootDir, args);
  if (result.status === 0) return result.stdout.toString("utf8").trim();
  if (result.status === ABSENT_REVISION_STATUS && result.stderr.length === 0) return "";
  throw gitReadError(rootDir, args, result);
}

/** The commits that a commit made now gets as parents; each is empty where there is none. */
export function readParents(rootDir) {
  const args = ["rev-parse", "--git-path", "MERGE_HEAD", "HEAD^{commit}"];
  const { status, stdout } = runGit(rootDir, args);
  if (status !== 0) {
    return {
      head: resolveCommit(rootDir, "HEAD"),
      mergeHead: resolveCommit(rootDir, "MERGE_HEAD"),
    };
  }
  const [, mergeFile, head] = /^(.*)\n(\w+)\n$/su.exec(stdout.toString("utf8"));
  const isMerge = existsSync(path.resolve(rootDir, mergeFile));
  return { head, mergeHead: isMerge ? resolveCommit(rootDir, "MERGE_HEAD") : "" };
}

function parseEntries(output) {
  const entries = new Map();
  for (const record of output.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, oid] = record.slice(0, tab).split(" ");
    entries.set(record.slice(tab + 1), { mode, oid });
  }
  return entries;
}

export function listIndex(rootDir, filePaths = []) {
  return parseEntries(readGit(rootDir, ["ls-files", "--stage", "-z", "--", ...filePaths]));
}

/**
 * What the index changes since a commit. index and baseTree hold a renamed file as one new and one
 * deleted path; changedPaths holds it as one pair.
 */
export function readStagedDiff(rootDir, revision) {
  const args = [
    "diff",
    COMPARE_INDEX,
    "--raw",
    "--no-abbrev",
    "--find-renames",
    "--relative",
    "-z",
  ];
  const fields = readGit(rootDir, [...args, ...[revision].filter(Boolean), "--"]).split("\0");
  const index = new Map();
  const baseTree = new Map();
  const changedPaths = [];
  for (let at = 0; fields[at]; at += 2) {
    const [baseMode, mode, baseOid, oid, status] = fields[at].slice(1).split(" ");
    const basePath = fields[at + 1];
    if (status.startsWith("R")) at += 1;
    const headPath = fields[at + 1];
    changedPaths.push({ basePath, headPath });
    if (mode !== ABSENT_MODE) index.set(headPath, { mode, oid });
    if (baseMode !== ABSENT_MODE) {
      const type = baseMode === SUBMODULE_MODE ? "commit" : "blob";
      baseTree.set(basePath, { mode: baseMode, type, oid: baseOid });
    }
  }
  return { index, baseTree, changedPaths };
}

export const holdsFolder = (paths, folder) => paths.some((known) => known.startsWith(`${folder}/`));

/** The entry that filePath has in the commit, told from the index and what it changes since then. */
export function findBaseEntry(filePath, stagedEntries, { index, baseTree }) {
  const unchanged = new Map([...stagedEntries].filter(([staged]) => !index.has(staged)));
  const isFolder = holdsFolder([...baseTree.keys(), ...unchanged.keys()], filePath);
  return baseTree.get(filePath) ?? unchanged.get(filePath) ?? (isFolder ? FOLDER_ENTRY : undefined);
}

function parseBatch(output, oids) {
  const contents = new Map();
  let start = 0;
  for (const oid of oids) {
    const headerEnd = output.indexOf("\n", start);
    const size = Number(output.toString("utf8", start, headerEnd).split(" ")[2]);
    start = headerEnd + 1;
    if (Number.isNaN(size)) continue;
    contents.set(oid, output.subarray(start, start + size));
    start += size + 1;
  }
  return contents;
}

/** Reads objects and keeps them. An object named only in nextOids is read ahead, so it may be missing. */
export function openBlobs(rootDir) {
  const contents = new Map();
  return (oids, nextOids = []) => {
    const unread = [...new Set([...oids, ...nextOids])].filter((oid) => !contents.has(oid));
    if (unread.length > 0) {
      const args = ["cat-file", "--batch"];
      const result = runGit(rootDir, args, `${unread.join("\n")}\n`);
      if (result.status !== 0) throw gitReadError(rootDir, args, result);
      for (const [oid, content] of parseBatch(result.stdout, unread)) contents.set(oid, content);
    }
    return oids.map(
      (oid) => contents.get(oid) ?? Buffer.from(readGit(rootDir, ["cat-file", "blob", oid])),
    );
  };
}
