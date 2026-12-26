import { spawnSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { isRunCheckEnabled, loadRepoAutomation } from "./automation-config.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "exec-bit";
const SHEBANG_BYTES = 2;
const SHEBANG_HASH_BYTE = 0x23;
const SHEBANG_BANG_BYTE = 0x21;
const GIT_MODE_NON_EXECUTABLE = "100644";
const POSIX_EXEC_MASK = 0o111;

function hasShebang(fullPath) {
  let fd;
  try {
    fd = openSync(fullPath, "r");
    const buf = Buffer.allocUnsafe(SHEBANG_BYTES);
    const bytesRead = readSync(fd, buf, 0, SHEBANG_BYTES, 0);
    return (
      bytesRead === SHEBANG_BYTES && buf[0] === SHEBANG_HASH_BYTE && buf[1] === SHEBANG_BANG_BYTE
    );
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
  }
}

function listAllTrackedFiles(repoRoot) {
  const res = spawnSync("git", ["-C", repoRoot, "-c", "core.quotePath=false", "ls-files", "-z"], {
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`git ls-files failed: ${(res.stderr || "").trim()}`);
  }
  return res.stdout.split("\0").filter((entry) => entry.length > 0);
}

function readGitIndexModes(repoRoot, candidatePaths) {
  if (candidatePaths.length === 0) {
    return new Map();
  }
  const res = spawnSync(
    "git",
    [
      "-C",
      repoRoot,
      "-c",
      "core.quotePath=false",
      "ls-files",
      "--stage",
      "-z",
      "--",
      ...candidatePaths,
    ],
    { encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw new Error(`git ls-files --stage failed: ${(res.stderr || "").trim()}`);
  }
  const modes = new Map();
  for (const entry of res.stdout.split("\0")) {
    const tabIdx = entry.indexOf("\t");
    if (tabIdx <= 0) {
      continue;
    }
    const mode = entry.slice(0, entry.indexOf(" "));
    const filePath = entry.slice(tabIdx + 1);
    modes.set(filePath, mode);
  }
  return modes;
}

function shellQuote(filePath) {
  return filePath.replaceAll("'", "'\\''");
}

function buildRemediation(filePath, tracked) {
  const quoted = shellQuote(filePath);
  if (tracked) {
    return `Run "chmod +x -- '${quoted}' && git update-index --chmod=+x -- '${quoted}'", or remove the shebang if the file is only sourced (use '# shellcheck shell=<shell>' for shell libraries).`;
  }
  return `Run "chmod +x -- '${quoted}'", or remove the shebang if the file is only sourced.`;
}

function collectShebangCandidates(repoRoot, candidateFiles) {
  const shebangEntries = [];
  for (const relPath of candidateFiles) {
    const fullPath = path.join(repoRoot, relPath);
    let stat;
    try {
      stat = lstatSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || !hasShebang(fullPath)) {
      continue;
    }
    shebangEntries.push({ relPath, stat });
  }
  return shebangEntries;
}

function evaluateShebangEntry(relPath, stat, indexMode) {
  if (indexMode !== undefined) {
    if (indexMode !== GIT_MODE_NON_EXECUTABLE) {
      return null;
    }
    return makeDiagnostic({
      checkId: CHECK_ID,
      rule: "shebang-not-executable",
      severity: "error",
      file: relPath,
      line: 1,
      message: `${relPath} has a shebang but git index mode is ${GIT_MODE_NON_EXECUTABLE}.`,
      remediation: buildRemediation(relPath, true),
    });
  }
  if (process.platform === "win32" || (stat.mode & POSIX_EXEC_MASK) !== 0) {
    return null;
  }
  return makeDiagnostic({
    checkId: CHECK_ID,
    rule: "shebang-not-executable",
    severity: "error",
    file: relPath,
    line: 1,
    message: `${relPath} has a shebang but is not marked executable on disk.`,
    remediation: buildRemediation(relPath, false),
  });
}

export async function runExecBit({ repoRoot, files }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  const automation = loadRepoAutomation(repoRoot);
  if (!isRunCheckEnabled(automation, "execBit")) {
    return [];
  }
  const isGitRepo = existsSync(path.join(repoRoot, ".git"));
  const candidates = files ?? (isGitRepo ? listAllTrackedFiles(repoRoot) : []);
  if (candidates.length === 0) {
    return [];
  }

  const shebangEntries = collectShebangCandidates(repoRoot, candidates);
  if (shebangEntries.length === 0) {
    return [];
  }

  const indexModes = isGitRepo
    ? readGitIndexModes(
        repoRoot,
        shebangEntries.map((item) => item.relPath),
      )
    : new Map();

  const diagnostics = [];
  for (const { relPath, stat } of shebangEntries) {
    const diag = evaluateShebangEntry(relPath, stat, indexModes.get(relPath));
    if (diag !== null) {
      diagnostics.push(diag);
    }
  }
  return diagnostics;
}
