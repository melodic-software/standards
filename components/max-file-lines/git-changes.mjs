import { execFileSync } from "node:child_process";

const REGULAR_FILE_MODE = /^100/;
const REGULAR_BASE_MODE = /^:100/;
const REMOTE_REPOSITORY = /[/:]([^/:]+\/[^/:]+?)(?:\.git)?\/?$/;
const NEWLINE_BYTE = 0x0a;

function git(root, args, { input = "" } = {}) {
  return execFileSync("git", ["-C", root, ...args], {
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

export function readFileAt(root, ref, file) {
  return gitOrNull(root, ["show", `${ref}:./${file}`])?.toString("utf8") ?? null;
}

export function parseRawDiff(stdout) {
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

export function listChanges(root, ref, { staged = false } = {}) {
  const against = staged ? ["--cached"] : [];
  if (ref !== null) {
    against.push(ref);
  }
  const stdout = git(root, [
    "diff",
    "--raw",
    "--no-abbrev",
    "-z",
    "--find-renames",
    "--relative",
    "--diff-filter=AMRT",
    ...against,
    "--",
  ]);
  return parseRawDiff(stdout.toString("utf8"));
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
