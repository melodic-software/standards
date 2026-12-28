import { execFileSync, spawn } from "node:child_process";
import process from "node:process";

// Why: prevents partial clones from fetching missing objects from a promisor remote.
const GIT_NO_LAZY_FETCH_ENV = Object.freeze({ GIT_NO_LAZY_FETCH: "1" });
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const REGULAR_FILE_MODES = new Set(["100644", "100755"]);
const MISSING_SUFFIX = " missing";
const NEWLINE = 0x0a;

function gitEnv() {
  return { ...process.env, ...GIT_NO_LAZY_FETCH_ENV };
}

function runGit(repoRoot, args) {
  return execFileSync("git", ["-C", repoRoot, ...args], {
    encoding: "utf8",
    env: gitEnv(),
    maxBuffer: GIT_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function resolveTree(repoRoot, ref) {
  try {
    return runGit(repoRoot, [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${ref}^{tree}`,
    ]).trim();
  } catch {
    throw new Error(`--ref: unknown git ref "${ref}" in ${repoRoot}.`);
  }
}

function listBlobs(repoRoot, tree) {
  const blobs = new Map();
  const raw = runGit(repoRoot, ["ls-tree", "-r", "-z", "--full-tree", tree]);
  for (const record of raw.split("\0").filter(Boolean)) {
    const tab = record.indexOf("\t");
    const [mode, , oid] = record.slice(0, tab).split(" ");
    if (REGULAR_FILE_MODES.has(mode)) {
      blobs.set(record.slice(tab + 1), oid);
    }
  }
  return blobs;
}

// Invariant: git cat-file --batch replies strictly in FIFO request order.
function createBlobReader(repoRoot) {
  let child = null;
  let buffered = Buffer.alloc(0);
  const pending = [];

  function failAll(error) {
    for (const request of pending.splice(0)) {
      request.reject(error);
    }
  }

  function drain() {
    while (pending.length > 0) {
      const headerEnd = buffered.indexOf(NEWLINE);
      if (headerEnd === -1) {
        return;
      }
      const header = buffered.subarray(0, headerEnd).toString("utf8");
      if (header.endsWith(MISSING_SUFFIX)) {
        buffered = buffered.subarray(headerEnd + 1);
        pending.shift().resolve(null);
        continue;
      }
      const bodyStart = headerEnd + 1;
      const bodyEnd = bodyStart + Number(header.split(" ")[2]);
      // Invariant: git cat-file --batch appends one trailing LF after each object body.
      if (buffered.length <= bodyEnd) {
        return;
      }
      const content = buffered.subarray(bodyStart, bodyEnd).toString("utf8");
      buffered = buffered.subarray(bodyEnd + 1);
      pending.shift().resolve(content);
    }
  }

  function start() {
    child = spawn("git", ["-C", repoRoot, "cat-file", "--batch"], {
      env: gitEnv(),
      stdio: ["pipe", "pipe", "ignore"],
    });
    child.stdout.on("data", (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      drain();
    });
    child.on("error", failAll);
    child.stdin.on("error", failAll);
    child.on("close", () => failAll(new Error("git cat-file --batch exited early.")));
  }

  return {
    read(oid) {
      if (child === null) {
        start();
      }
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
        child.stdin.write(`${oid}\n`);
      });
    },
    close() {
      child?.stdin.end();
    },
  };
}

/**
 * List and read ports over the tree of a git ref. Paths are relative to the repository
 * root. No working-tree file is read and no smudge, clean or textconv filter runs.
 */
export function createGitTreeSource({ repoRoot, ref }) {
  const blobs = listBlobs(repoRoot, resolveTree(repoRoot, ref));
  const reader = createBlobReader(repoRoot);

  return {
    listFilesPort: async () => [...blobs.keys()].sort((a, b) => a.localeCompare(b)),
    async readFilePort(relPath) {
      const oid = blobs.get(relPath);
      if (oid === undefined) {
        return null;
      }
      const content = await reader.read(oid);
      if (content === null) {
        throw new Error(
          `--ref ${ref}: blob ${oid} for "${relPath}" is missing from the local repository. Fetch the blob (git cat-file -p ${oid}) or run without --ref.`,
        );
      }
      return content;
    },
    close: () => reader.close(),
  };
}
