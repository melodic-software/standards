import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { getStandardsRoot } from "./automation-config.mjs";
import {
  dedupeDiagnostics,
  makeDiagnostic,
  makeNotCheckedDiagnostic,
  makeUnfinishedDiagnostic,
  namesToolFailure,
} from "./diagnostic.mjs";
import {
  makeNoMergeBaseDiagnostic,
  resolveDefaultBaseRef,
  resolveGitSha,
  resolveMergeBase,
} from "./git-base.mjs";

const CHECK_ID = "pre-commit-content";
const GUARDRAILS_DIR = path.join(getStandardsRoot(), "components/lefthook/guardrails");
const PRE_COMMIT_SCRIPT = path.join(GUARDRAILS_DIR, "pre-commit-content.sh");
const PRE_PUSH_SCRIPT = path.join(GUARDRAILS_DIR, "pre-push-content.sh");

const REMEDIATION =
  "Remove the secret or machine-specific path (use a placeholder, environment variable, or portable path).";
const SUMMARY_PREFIX_RE = /^(?:guardrails:|NOTICE:)/u;
const FINISHED_RE = /^guardrails: remove the secrets/mu;
const WITHHELD_NAME_RE = /\[a (?:file|folder) whose name contains a secret; rename it\]/u;
const FILE_LINE_RE = /^([^:\s][^:]*?):(\d+):\s*(.+)$/u;
const FILE_MSG_RE = /^([^:\s][^:]*?):\s+(.+)$/u;

function classifyRule(message) {
  if (/secret|token|credential|gitleaks|private key/iu.test(message)) {
    return "secret-pattern";
  }
  if (/path|home|users|hardcoded/iu.test(message)) {
    return "machine-specific-path";
  }
  return "content-scan";
}

export function parseContentScanStderr(stderrText) {
  const diagnostics = [];
  for (const rawLine of stderrText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0 || SUMMARY_PREFIX_RE.test(line) || namesToolFailure(line)) {
      continue;
    }
    const namesFile = !WITHHELD_NAME_RE.test(line);
    const fileLineMatch = namesFile && FILE_LINE_RE.exec(line);
    if (fileLineMatch) {
      const [, file, lineNum, message] = fileLineMatch;
      diagnostics.push(
        makeDiagnostic({
          checkId: CHECK_ID,
          rule: classifyRule(message),
          severity: "error",
          file,
          line: Number.parseInt(lineNum, 10),
          message,
          remediation: REMEDIATION,
        }),
      );
      continue;
    }
    const fileMsgMatch = namesFile && FILE_MSG_RE.exec(line);
    if (fileMsgMatch) {
      const [, file, message] = fileMsgMatch;
      diagnostics.push(
        makeDiagnostic({
          checkId: CHECK_ID,
          rule: classifyRule(message),
          severity: "error",
          file,
          message,
          remediation: REMEDIATION,
        }),
      );
      continue;
    }
    diagnostics.push(
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: classifyRule(line),
        severity: "error",
        message: line,
        remediation: REMEDIATION,
      }),
    );
  }
  return diagnostics;
}

function runGuardrailScript({ scriptPath, args, repoRoot, env, stdinText = "" }) {
  const result = spawnSync("bash", [scriptPath, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    input: stdinText,
    env: { ...process.env, ...env, CHECKS_UNSKIPPABLE: "1" },
  });
  if (result.error) {
    if (result.error.code === "ENOENT") {
      return {
        status: 0,
        diagnostics: [
          makeNotCheckedDiagnostic({
            checkId: CHECK_ID,
            message: "bash is not available on PATH; skipped pre-commit-content scan.",
            remediation: "Install bash on PATH to enable pre-commit content guardrails.",
          }),
        ],
      };
    }
    throw result.error;
  }
  if (result.status === 0) {
    return { status: 0, diagnostics: [] };
  }
  const diagnostics = parseContentScanStderr(result.stderr);
  const finished = FINISHED_RE.test(result.stderr) && !namesToolFailure(result.stderr);
  if (!finished || diagnostics.length === 0) {
    const script = path.basename(scriptPath);
    diagnostics.push(
      makeUnfinishedDiagnostic({ checkId: CHECK_ID, rule: "content-scan-error", script, result }),
    );
  }
  return { status: result.status, diagnostics };
}

export async function runPreCommitContent({ repoRoot, files, baseRef, env }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  if (!existsSync(path.join(repoRoot, ".git"))) {
    return [];
  }

  const all = [];
  const worktreeRun = runGuardrailScript({
    scriptPath: PRE_COMMIT_SCRIPT,
    args: ["--worktree"],
    repoRoot,
    env,
  });
  all.push(...worktreeRun.diagnostics);

  const headSha = resolveGitSha(repoRoot, "HEAD");
  const effectiveBase = baseRef || resolveDefaultBaseRef(repoRoot);
  const mergeBase = resolveMergeBase(repoRoot, headSha, effectiveBase);
  if (headSha && !mergeBase) {
    all.push(makeNoMergeBaseDiagnostic(CHECK_ID, effectiveBase));
  } else if (mergeBase !== headSha) {
    const pushInput = `refs/heads/HEAD ${headSha} refs/remotes/origin/HEAD ${mergeBase}\n`;
    const pushRun = runGuardrailScript({
      scriptPath: PRE_PUSH_SCRIPT,
      args: [],
      repoRoot,
      env,
      stdinText: pushInput,
    });
    all.push(...pushRun.diagnostics);
  }

  const deduped = dedupeDiagnostics(all);
  if (!Array.isArray(files)) {
    return deduped;
  }
  const allowed = new Set(files);
  return deduped.filter((item) => !item.file || allowed.has(item.file));
}
