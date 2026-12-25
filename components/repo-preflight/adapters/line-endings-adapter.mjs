import { existsSync } from "node:fs";
import path from "node:path";

import { batchPaths, createDiagnostic, execProcess, probeExecutable } from "../contracts.mjs";

const CHECK_ID = "line-endings";
const EOL_RECORD_RE = /^i\/(\S+)\s+w\/(\S+)\s+attr\/([^\t]*)\t(.+)$/u;

function allowsCrlf(attributes) {
  return /(?:^|\s)(?:eol=crlf|-text|binary)(?:\s|$)/u.test(attributes);
}

export function parseGitEolOutput(stdout) {
  const diagnostics = [];
  for (const record of stdout.split("\0")) {
    if (record.length === 0) {
      continue;
    }
    const match = EOL_RECORD_RE.exec(record);
    if (!match) {
      continue;
    }
    const [, indexEol, worktreeEol, attributes, file] = match;
    if (indexEol === "-text" || worktreeEol === "-text" || allowsCrlf(attributes)) {
      continue;
    }
    if (
      indexEol === "crlf" ||
      indexEol === "mixed" ||
      worktreeEol === "crlf" ||
      worktreeEol === "mixed"
    ) {
      diagnostics.push(
        createDiagnostic({
          checkId: CHECK_ID,
          severity: "error",
          file,
          line: null,
          message: `CRLF or mixed line endings detected (index=${indexEol}, worktree=${worktreeEol}).`,
          remediation: `Normalize line endings to LF (e.g. git add --renormalize -- ${file}).`,
        }),
      );
    }
  }
  return diagnostics;
}

export const lineEndingsAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["fast", "full"]),
  surfaces: Object.freeze(["describe", "check"]),
  matchFiles: (files) => [...files],
  probeCapability: async (repoContext = {}) => {
    if (repoContext.repoRoot && !existsSync(path.join(repoContext.repoRoot, ".git"))) {
      return {
        available: false,
        reason: "line-endings check requires a git repository",
        remediation: "Run inside a git working tree to check tracked line endings.",
      };
    }
    return probeExecutable({
      command: "git",
      args: ["--version"],
      env: repoContext.env,
      remediation: "Install git on PATH to inspect tracked line endings.",
    });
  },
  describe: () => ({
    checkId: CHECK_ID,
    summary: "Checks git index and worktree line endings via git ls-files --eol",
    fileGlobs: ["**/*"],
  }),
  run: async (matchedFiles, repoContext) => {
    const existingFiles = matchedFiles.filter((file) =>
      existsSync(path.join(repoContext.repoRoot, file)),
    );
    if (existingFiles.length === 0) {
      return [];
    }
    const diagnostics = [];
    for (const batch of batchPaths(existingFiles)) {
      const args = ["-C", repoContext.repoRoot, "ls-files", "--eol", "-z", "--", ...batch];
      const result = await execProcess({
        command: "git",
        args,
        cwd: repoContext.repoRoot,
        env: repoContext.env,
      });
      if (result.status !== 0) {
        const detail = (result.stderr || result.stdout || "no output").trim().split(/\r?\n/u)[0];
        diagnostics.push(
          createDiagnostic({
            checkId: CHECK_ID,
            severity: "error",
            file: null,
            line: null,
            message: `git ls-files --eol failed (exit ${String(result.status ?? result.errorCode)}): ${detail}`,
            remediation: "Verify git working tree health and run 'git ls-files --eol' directly.",
          }),
        );
        return diagnostics;
      }
      diagnostics.push(...parseGitEolOutput(result.stdout));
    }
    return diagnostics;
  },
});
