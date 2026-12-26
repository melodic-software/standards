import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { getStandardsRoot, isRunCheckEnabled, loadRepoAutomation } from "./automation-config.mjs";
import { dedupeDiagnostics, makeDiagnostic } from "./diagnostic.mjs";
import { resolveDefaultBaseRef, resolveGitSha, resolveMergeBase } from "./git-base.mjs";

const CHECK_ID = "comment-lint";
const STANDARDS_ROOT = getStandardsRoot();
const COMMENT_LINT_DIR = path.join(STANDARDS_ROOT, "components/lefthook/comment-lint");
const SETTINGS_SCRIPT = path.join(COMMENT_LINT_DIR, "comment-settings.sh");
const WORKTREE_SCRIPT = path.join(COMMENT_LINT_DIR, "comment-lint.sh");
const CI_SCRIPT = path.join(COMMENT_LINT_DIR, "comment-lint-ci.sh");

const FINDING_LINE_RE = /^([^:\s][^:]*?):(\d+):\s*(.+)$/u;
const REMEDIATION =
  "Delete unnecessary or restating comments, or reshape the code so it needs no comment.";

function buildScriptEnv(env) {
  return {
    ...process.env,
    ...env,
    STANDARDS_DIR: STANDARDS_ROOT,
  };
}

function resolveCommentLintLevel(repoRoot, env) {
  const res = spawnSync("bash", [SETTINGS_SCRIPT], {
    cwd: repoRoot,
    encoding: "utf8",
    env: buildScriptEnv(env),
  });
  if (res.error?.code === "ENOENT") {
    return { level: "unavailable", tool: "bash" };
  }
  if (res.status !== 0) {
    return {
      level: "error",
      errorMessage: (res.stderr || res.stdout || "").trim() || `exit ${res.status}`,
    };
  }
  for (const line of res.stdout.split(/\r?\n/u)) {
    const [key, value] = line.split("\t");
    if (key === "comment_lint") {
      return { level: (value || "off").trim() };
    }
  }
  return { level: "off" };
}

function checkPythonPygments(env) {
  const res = spawnSync("python3", ["-c", "import pygments"], {
    encoding: "utf8",
    env: buildScriptEnv(env),
  });
  if (res.error?.code === "ENOENT") {
    return { available: false, reason: "python3 is not available on PATH." };
  }
  if (res.status !== 0) {
    return { available: false, reason: "python3 cannot import pygments." };
  }
  return { available: true };
}

export function parseCommentLintStderr(stderrText, severity) {
  const diagnostics = [];
  for (const rawLine of stderrText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    const match = FINDING_LINE_RE.exec(line);
    if (!match) {
      continue;
    }
    const [, file, lineNum, message] = match;
    if (file === "code-tidying" || file === "comment-lint" || file === "comment-lint-ci") {
      continue;
    }
    diagnostics.push(
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: "comment-policy",
        severity,
        file,
        line: Number.parseInt(lineNum, 10),
        message,
        remediation: REMEDIATION,
      }),
    );
  }
  return diagnostics;
}

function executeCommentLintScript({ scriptPath, args, repoRoot, env, severity }) {
  const res = spawnSync("bash", [scriptPath, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env: buildScriptEnv(env),
  });
  const parsed = parseCommentLintStderr(res.stderr || "", severity);
  if (res.status === 2 && parsed.length === 0) {
    const detail = (res.stderr || res.stdout || "").trim() || "comment-lint exited 2";
    return [
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: "comment-lint-error",
        severity: "error",
        message: detail,
        remediation: "Fix the comment-lint configuration or tool error above.",
      }),
    ];
  }
  return parsed;
}

export async function runCommentLint({ repoRoot, files, baseRef, env }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  if (!existsSync(path.join(repoRoot, ".git"))) {
    return [];
  }

  const automation = loadRepoAutomation(repoRoot);
  if (!isRunCheckEnabled(automation, "commentLint")) {
    return [];
  }

  const settings = resolveCommentLintLevel(repoRoot, env);
  if (settings.level === "off") {
    return [];
  }
  if (settings.level === "unavailable") {
    return [
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: "tool-unavailable",
        severity: "warning",
        message: `${settings.tool} is not available on PATH; skipped comment-lint.`,
        remediation: `Install ${settings.tool} on PATH to enable comment-lint.`,
      }),
    ];
  }
  if (settings.level === "error") {
    return [
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: "comment-settings-error",
        severity: "error",
        message: settings.errorMessage,
        remediation: "Fix the comment-policy configuration error above.",
      }),
    ];
  }

  const pyCheck = checkPythonPygments(env);
  if (!pyCheck.available) {
    return [
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: "tool-unavailable",
        severity: "warning",
        message: `${pyCheck.reason} Skipped comment-lint.`,
        remediation: "Install Python 3 with pygments to enable local comment-lint parity.",
      }),
    ];
  }

  const severity = settings.level === "block" ? "error" : "warning";
  const all = executeCommentLintScript({
    scriptPath: WORKTREE_SCRIPT,
    args: ["--worktree"],
    repoRoot,
    env,
    severity,
  });

  const headSha = resolveGitSha(repoRoot, "HEAD");
  const effectiveBase = baseRef || resolveDefaultBaseRef(repoRoot);
  const mergeBase = resolveMergeBase(repoRoot, headSha, effectiveBase);
  if (headSha && mergeBase && mergeBase !== headSha) {
    all.push(
      ...executeCommentLintScript({
        scriptPath: CI_SCRIPT,
        args: ["HEAD", effectiveBase],
        repoRoot,
        env,
        severity,
      }),
    );
  }

  const deduped = dedupeDiagnostics(all);
  if (!Array.isArray(files)) {
    return deduped;
  }
  const allowed = new Set(files);
  return deduped.filter((item) => !item.file || allowed.has(item.file));
}
