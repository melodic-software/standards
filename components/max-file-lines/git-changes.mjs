import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

const REGULAR_FILE_MODE = /^100/;
const REGULAR_BASE_MODE = /^:100/;
const REMOTE_REPOSITORY = /[/:]([^/:]+\/[^/:]+?)(?:\.git)?\/?$/;
const NEWLINE_BYTE = 0x0a;
const UNTRACKED_STATUS = "?? ";

function git(root, args, { input = "", env = process.env } = {}) {
  return execFileSync("git", ["-C", root, ...args], {
    env,
    input,
    maxBuffer: Number.POSITIVE_INFINITY,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function gitOrNull(root, args) {
  try {
    return git(root, args);
  } catch {
    return null;
  }
}

export function resolveCommit(root, ref) {
  const commit = gitOrNull(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return commit === null ? null : commit.toString("utf8").trim();
}

export function resolveBase(root, ref) {
  const tip = resolveCommit(root, ref);
  if (tip === null) {
    throw new Error(
      `--base-ref "${ref}" does not resolve to a commit in ${root}. Fix: fetch that branch (git fetch origin <branch>), then run again`,
    );
  }
  const mergeBase = gitOrNull(root, ["merge-base", tip, "HEAD"])?.toString("utf8").trim();
  return mergeBase
    ? { ref: mergeBase, label: `merge base with ${ref}, ${mergeBase.slice(0, 12)}`, notes: [] }
    : {
        ref: tip,
        label: `tip of ${ref}, ${tip.slice(0, 12)}; no merge base in this clone`,
        notes: [
          `this clone has no merge base with ${ref}, so files that only ${ref} changed can be listed. If you did not change a listed file, do not split it: fetch the full history (git fetch --unshallow origin), then run again.`,
        ],
      };
}

export function readRepositoryName(root) {
  const url = gitOrNull(root, ["remote", "get-url", "origin"])?.toString("utf8").trim() ?? "";
  return REMOTE_REPOSITORY.exec(url)?.[1] ?? null;
}

function parseIndexEntry(entry) {
  const pathStart = entry.indexOf("\t") + 1;
  return { file: entry.slice(pathStart), blob: entry.split(" ")[1] };
}

export function listTrackedFiles(root) {
  const stdout = gitOrNull(root, ["ls-files", "--stage", "-z"]);
  if (stdout === null) {
    return null;
  }
  const entries = stdout.toString("utf8").split("\0");
  return entries.filter((entry) => REGULAR_FILE_MODE.test(entry)).map(parseIndexEntry);
}

export function readTrackedModes(root) {
  const stdout = gitOrNull(root, ["ls-files", "--stage", "-z"])?.toString("utf8") ?? "";
  const entries = stdout.split("\0").filter(Boolean);
  return new Map(
    entries.map((entry) => [parseIndexEntry(entry).file, entry.slice(0, entry.indexOf(" "))]),
  );
}

export function readFileAt(root, ref, file) {
  return gitOrNull(root, ["show", `${ref}:./${file}`])?.toString("utf8") ?? null;
}

export function readFilesAt(root, versions) {
  const names = versions.map(({ ref, file }) => `${ref}:./${file}`);
  const output = git(root, ["cat-file", "--batch=%(objectsize)"], {
    input: `${names.join("\n")}\n`,
  });
  let offset = 0;
  return names.map((name) => {
    const headerEnd = output.indexOf(NEWLINE_BYTE, offset);
    const header = output.toString("utf8", offset, headerEnd);
    offset = headerEnd + 1;
    if (header === `${name} missing`) return null;
    const contentStart = offset;
    offset += Number(header) + 1;
    return output.toString("utf8", contentStart, offset - 1);
  });
}

function parseRawDiff(stdout) {
  const tokens = stdout.split("\0");
  const changes = [];
  let index = 0;
  while (index + 1 < tokens.length) {
    const [baseMode, mode, baseBlob, blob, status] = tokens[index].split(" ");
    const pathCount = status.startsWith("R") ? 2 : 1;
    if (REGULAR_FILE_MODE.test(mode)) {
      changes.push({
        file: tokens[index + pathCount],
        baseFile: tokens[index + 1],
        blob,
        baseBlob: REGULAR_BASE_MODE.test(baseMode) ? baseBlob : null,
      });
    }
    index += pathCount + 1;
  }
  return changes;
}

export function listChanges(root, ref, { staged = false, head = null, env = process.env } = {}) {
  const against = staged ? ["--cached"] : [];
  against.push(...[ref, head].filter((commit) => commit !== null));
  const stdout = git(
    root,
    [
      "diff",
      "--raw",
      "--no-abbrev",
      "-z",
      "--find-renames",
      "--relative",
      "--diff-filter=AMRT",
      ...against,
      "--",
    ],
    { env },
  );
  return parseRawDiff(stdout.toString("utf8"));
}

export function readWorktreeStatus(root) {
  const stdout = git(root, [
    "--no-optional-locks",
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--no-renames",
    "-z",
    "--",
    ".",
  ]);
  const entries = stdout.toString("utf8").split("\0").filter(Boolean);
  return entries.map((entry) => ({
    isUntracked: entry.startsWith(UNTRACKED_STATUS),
    fileFromTop: entry.slice(UNTRACKED_STATUS.length),
  }));
}

function listUntrackedFiles(root) {
  const files = readWorktreeStatus(root)
    .filter(({ isUntracked, fileFromTop }) => isUntracked && !fileFromTop.endsWith("/"))
    .map(({ fileFromTop }) => fileFromTop);
  return new Set(files);
}

function copyIndexIfPresent(index, copy) {
  const times = statSync(index, { throwIfNoEntry: false });
  if (times !== undefined) {
    copyFileSync(index, copy);
    utimesSync(copy, times.atime, times.mtime);
  }
}

export function listWorktreeChanges(root, ref) {
  const untracked = listUntrackedFiles(root);
  if (untracked.size === 0) {
    return listChanges(root, ref);
  }
  const read = (...args) => git(root, args).toString("utf8").replace(/\n$/, "");
  const prefix = read("rev-parse", "--show-prefix");
  const emptyBlob = read("hash-object", "--stdin");
  const entries = [...untracked].map((file) => `100644 ${emptyBlob}\t${file}\0`);
  const scratch = mkdtempSync(path.join(tmpdir(), "max-file-lines-index-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index") };
    const index = path.resolve(root, read("rev-parse", "--git-path", "index"));
    copyIndexIfPresent(index, env.GIT_INDEX_FILE);
    git(root, ["update-index", "-z", "--index-info"], { env, input: entries.join("") });
    return listChanges(root, ref, { env }).map((change) => ({
      ...change,
      isUntracked: untracked.has(prefix + change.file),
    }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function exportTree(root, ref, folder) {
  const scratch = mkdtempSync(path.join(tmpdir(), "tree-index-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index") };
    git(root, ["read-tree", ref], { env });
    git(root, ["checkout-index", "--all", `--prefix=${folder}/`], { env });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function copyIgnoredFiles(root, pathspec, folder) {
  const ignored = ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"];
  const files = git(root, [...ignored, "--", pathspec])
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  for (const file of files) {
    const copy = path.join(folder, file);
    mkdirSync(path.dirname(copy), { recursive: true });
    copyFileSync(path.join(root, file), copy);
  }
}

export function readBlobSizes(root, blobs) {
  if (blobs.length === 0) {
    return new Map();
  }
  const input = `${blobs.join("\n")}\n`;
  const output = git(root, ["cat-file", "--batch-check=%(objectsize)"], { input });
  const sizes = output.toString("utf8").split("\n");
  return new Map(blobs.map((blob, index) => [blob, Number(sizes[index])]));
}

export function readBlobs(root, blobs) {
  const contents = new Map();
  if (blobs.length === 0) {
    return contents;
  }
  const output = git(root, ["cat-file", "--batch"], { input: `${blobs.join("\n")}\n` });
  let offset = 0;
  for (const blob of blobs) {
    const headerEnd = output.indexOf(NEWLINE_BYTE, offset);
    const size = Number(output.toString("latin1", offset, headerEnd).split(" ")[2]);
    if (!Number.isInteger(size)) {
      throw new Error(`git object ${blob} is missing from this clone; fetch it, then run again`);
    }
    contents.set(blob, output.subarray(headerEnd + 1, headerEnd + 1 + size));
    offset = headerEnd + 1 + size + 1;
  }
  return contents;
}
