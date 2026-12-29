import { execFileSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { readWorktreeStatus } from "../../max-file-lines/git-changes.mjs";
import { MARKDOWN_EXT_RE, resolveRelativeTarget } from "./links.mjs";
import { extractRelativeLinks } from "./markdown.mjs";

const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const CHECKED_OUT_REGULAR_FILE = /^H 100/u;

export function runGit(repoRoot, args) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
    stdio: "pipe",
  });
}

export async function readTextIfExists(absPath) {
  return existsSync(absPath) ? readFile(absPath, "utf8") : null;
}

export async function readRegularTextIfExists(absPath) {
  return lstatSync(absPath, { throwIfNoEntry: false })?.isFile() ? readFile(absPath, "utf8") : null;
}

async function walkDirectoryFiles(rootDir, currentRel, ignoreSet, out) {
  const absDir = currentRel ? path.join(rootDir, currentRel) : rootDir;
  for (const entry of await readdir(absDir, { withFileTypes: true })) {
    const rel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!ignoreSet.has(entry.name)) {
        await walkDirectoryFiles(rootDir, rel, ignoreSet, out);
      }
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
}

function listGitFiles(repoRoot) {
  const present = new Set();
  const uncertain = new Set(readWorktreeStatus(repoRoot).map(({ fileFromTop }) => fileFromTop));
  const tracked = runGit(repoRoot, ["ls-files", "-t", "--stage", "-z"]);
  for (const entry of tracked.split("\0").filter(Boolean)) {
    const file = entry.slice(entry.indexOf("\t") + 1);
    (CHECKED_OUT_REGULAR_FILE.test(entry) ? present : uncertain).add(file);
  }
  const missing = [...uncertain].filter((file) => !existsSync(path.join(repoRoot, file)));
  return [...present.union(uncertain).difference(new Set(missing))];
}

export async function listRepoFiles(repoRoot, ignoreDirectories = []) {
  if (existsSync(path.join(repoRoot, ".git"))) {
    return listGitFiles(repoRoot)
      .map((file) => file.replaceAll("\\", "/"))
      .sort((a, b) => a.localeCompare(b));
  }
  const out = [];
  await walkDirectoryFiles(repoRoot, "", new Set(ignoreDirectories), out);
  return out.sort((a, b) => a.localeCompare(b));
}

export async function loadReferencedFiles({
  repoRoot,
  trackedPaths,
  seedPaths,
  readFilePort,
  checkRelativeLinks = true,
}) {
  const trackedSet = new Set(trackedPaths);
  const files = new Map();
  const loadPaths = async (paths) => {
    await Promise.all(
      paths.map(async (relPath) => {
        const text = await readFilePort(path.join(repoRoot, relPath));
        if (text !== null) {
          files.set(relPath, text);
        }
      }),
    );
  };

  await loadPaths(seedPaths);
  if (!checkRelativeLinks) return files;
  const extraTargets = new Set();
  for (const [sourceFile, content] of files.entries()) {
    for (const link of extractRelativeLinks(content)) {
      if (link.anchor === "" || link.filePart === "") {
        continue;
      }
      const resolved = resolveRelativeTarget(sourceFile, link.filePart);
      if (
        resolved &&
        trackedSet.has(resolved) &&
        MARKDOWN_EXT_RE.test(resolved) &&
        !files.has(resolved)
      ) {
        extraTargets.add(resolved);
      }
    }
  }
  await loadPaths([...extraTargets]);
  return files;
}
