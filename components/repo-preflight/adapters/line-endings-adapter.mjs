import { existsSync } from "node:fs";
import path from "node:path";

import { createDiagnostic, execProcess, probeExecutable } from "../contracts.mjs";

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
  probeCapability: () =>
    probeExecutable({
      command: "git",
      args: ["--version"],
      remediation: "Install git on PATH to inspect tracked line endings.",
    }),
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
    const args = ["-C", repoContext.repoRoot, "ls-files", "--eol", "-z", "--", ...existingFiles];
    const result = await execProcess({ command: "git", args, cwd: repoContext.repoRoot });
    if (result.status !== 0) {
      return [];
    }
    return parseGitEolOutput(result.stdout);
  },
});
