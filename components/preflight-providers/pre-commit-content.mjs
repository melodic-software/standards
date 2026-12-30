import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { getStandardsRoot } from "./automation-config.mjs";
import {
  dedupeDiagnostics,
  keepListedFiles,
  makeDiagnostic,
  makeNotCheckedDiagnostic,
  makeUnfinishedDiagnostic,
  namesToolFailure,
  splitFinding,
} from "./diagnostic.mjs";
import {
  makeNoMergeBaseDiagnostic,
  resolveDefaultBranch,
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
const FINDING_SEPARATOR_RE =
  /:(\d+): (?=secret or credential pattern: |machine-specific path \()|: (?=secret or credential pattern in the path: )/gu;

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
  for (const line of stderrText.split(/\r?\n/u)) {
    const isFinding = line.search(FINDING_SEPARATOR_RE) >= 0;
    if (!isFinding && (!line.trim() || SUMMARY_PREFIX_RE.test(line) || namesToolFailure(line))) {
      continue;
    }
    const finding = WITHHELD_NAME_RE.test(line)
      ? { message: line }
      : splitFinding(line, FINDING_SEPARATOR_RE);
    diagnostics.push(
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: classifyRule(finding.message),
        severity: "error",
        ...finding,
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
  if (finished && diagnostics.length > 0) {
    return { status: result.status, diagnostics };
  }
  const script = path.basename(scriptPath);
  const placed = diagnostics.filter((item) => item.file);
  return {
    status: result.status,
    diagnostics: [
      ...placed,
      makeUnfinishedDiagnostic({ checkId: CHECK_ID, rule: "content-scan-error", script, result }),
    ],
  };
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
  const effectiveBase = baseRef || resolveDefaultBranch(repoRoot);
  const mergeBase = resolveMergeBase(repoRoot, headSha, effectiveBase);
  if (headSha && !mergeBase) {
    all.push(makeNoMergeBaseDiagnostic(CHECK_ID, repoRoot, effectiveBase));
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
  return keepListedFiles(deduped, files);
}
