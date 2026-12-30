import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { getStandardsRoot, isRunCheckEnabled, loadRepoAutomation } from "./automation-config.mjs";
import { runCommentHygiene } from "./comment-hygiene.mjs";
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

const CHECK_ID = "comment-lint";
const STANDARDS_ROOT = getStandardsRoot();
const COMMENT_LINT_DIR = path.join(STANDARDS_ROOT, "components/lefthook/comment-lint");
const SETTINGS_SCRIPT = path.join(COMMENT_LINT_DIR, "comment-settings.sh");
const WORKTREE_SCRIPT = path.join(COMMENT_LINT_DIR, "comment-lint.sh");
const CI_SCRIPT = path.join(COMMENT_LINT_DIR, "comment-lint-ci.sh");
const LEVEL_OFF = "off";
const LEVEL_BLOCK = "block";
const LEVEL_UNAVAILABLE = "unavailable";
const LEVEL_ERROR = "error";

const FINDING_LINE_RE = /^([^:\s][^:]*?):(\d+):\s*(.+)$/u;
const REMEDIATION =
  "Delete unnecessary or restating comments, or reshape the code so it needs no comment.";

function buildScriptEnv(env) {
  return { ...process.env, ...env, STANDARDS_DIR: STANDARDS_ROOT };
}

function resolveWorktreeCommentLintLevel(repoRoot, env) {
  const res = spawnSync("bash", [SETTINGS_SCRIPT], {
    cwd: repoRoot,
    encoding: "utf8",
    env: buildScriptEnv(env),
  });
  if (res.error?.code === "ENOENT") {
    return { level: LEVEL_UNAVAILABLE, tool: "bash" };
  }
  if (res.status !== 0) {
    return {
      level: LEVEL_ERROR,
      errorMessage: (res.stderr || res.stdout || "").trim() || `exit ${res.status}`,
    };
  }
  for (const line of res.stdout.split(/\r?\n/u)) {
    const [key, value] = line.split("\t");
    if (key === "comment_lint") {
      return { level: (value || LEVEL_OFF).trim() };
    }
  }
  return { level: LEVEL_OFF };
}

function resolveCommittedCommentLintLevel(repoRoot, effectiveBase, env) {
  const res = spawnSync("bash", [CI_SCRIPT, "--level", "HEAD", effectiveBase], {
    cwd: repoRoot,
    encoding: "utf8",
    env: buildScriptEnv(env),
  });
  if (res.error?.code === "ENOENT") {
    return { level: LEVEL_UNAVAILABLE, tool: "bash" };
  }
  if (res.status !== 0) {
    return {
      level: LEVEL_ERROR,
      errorMessage: (res.stderr || res.stdout || "").trim() || `exit ${res.status}`,
    };
  }
  const level = (res.stdout || "").trim().split(/\r?\n/u).pop()?.trim() || LEVEL_OFF;
  return { level };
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
  const stoppedAtFindings = res.status === 1 && parsed.length > 0 && !namesToolFailure(res.stderr);
  if (res.status === 0 || stoppedAtFindings) {
    return parsed;
  }
  const script = path.basename(scriptPath);
  return [
    ...parsed,
    makeUnfinishedDiagnostic({
      checkId: CHECK_ID,
      rule: "comment-lint-error",
      script,
      result: res,
    }),
  ];
}

function toLevelDiagnostic(settings) {
  if (settings.level === LEVEL_UNAVAILABLE) {
    return makeNotCheckedDiagnostic({
      checkId: CHECK_ID,
      message: `${settings.tool} is not available on PATH; skipped comment-lint.`,
      remediation: `Install ${settings.tool} on PATH to enable comment-lint.`,
    });
  }
  if (settings.level === LEVEL_ERROR) {
    return makeDiagnostic({
      checkId: CHECK_ID,
      rule: "comment-settings-error",
      severity: "error",
      message: settings.errorMessage,
      remediation: "Fix the comment-policy configuration error above.",
    });
  }
  return null;
}

function runIfActive({ settings, scriptPath, args, repoRoot, env }) {
  const errDiag = toLevelDiagnostic(settings);
  if (errDiag !== null) {
    return [errDiag];
  }
  if (settings.level === LEVEL_OFF) {
    return [];
  }
  const severity = settings.level === LEVEL_BLOCK ? "error" : "warning";
  return executeCommentLintScript({ scriptPath, args, repoRoot, env, severity });
}

export async function runCommentLint({ repoRoot, files, baseRef, env }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }

  const hygieneDiagnostics = (await runCommentHygiene({ repoRoot, files, env })).map((item) => ({
    ...item,
    checkId: CHECK_ID,
  }));

  if (!existsSync(path.join(repoRoot, ".git"))) {
    return dedupeDiagnostics(hygieneDiagnostics);
  }

  const automation = loadRepoAutomation(repoRoot);
  if (!isRunCheckEnabled(automation, "commentLint")) {
    return dedupeDiagnostics(hygieneDiagnostics);
  }

  const worktreeSettings = resolveWorktreeCommentLintLevel(repoRoot, env);
  const headSha = resolveGitSha(repoRoot, "HEAD");
  const effectiveBase = baseRef || resolveDefaultBaseRef(repoRoot);
  const mergeBase = resolveMergeBase(repoRoot, headSha, effectiveBase);
  if (headSha && !mergeBase) {
    hygieneDiagnostics.push(makeNoMergeBaseDiagnostic(CHECK_ID, effectiveBase));
  }
  const hasCommittedDiff = Boolean(mergeBase && mergeBase !== headSha);
  const committedSettings = hasCommittedDiff
    ? resolveCommittedCommentLintLevel(repoRoot, effectiveBase, env)
    : { level: LEVEL_OFF };

  if (worktreeSettings.level === LEVEL_OFF && committedSettings.level === LEVEL_OFF) {
    return dedupeDiagnostics(hygieneDiagnostics);
  }

  const pyCheck = checkPythonPygments(env);
  if (!pyCheck.available) {
    return dedupeDiagnostics([
      ...hygieneDiagnostics,
      makeNotCheckedDiagnostic({
        checkId: CHECK_ID,
        message: `${pyCheck.reason} Skipped comment-lint.`,
        remediation: "Install Python 3, then: python3 -m pip install pygments",
      }),
    ]);
  }

  const all = [
    ...hygieneDiagnostics,
    ...runIfActive({
      settings: worktreeSettings,
      scriptPath: WORKTREE_SCRIPT,
      args: ["--worktree"],
      repoRoot,
      env,
    }),
    ...runIfActive({
      settings: committedSettings,
      scriptPath: CI_SCRIPT,
      args: ["HEAD", effectiveBase],
      repoRoot,
      env,
    }),
  ];

  const deduped = dedupeDiagnostics(all);
  if (!Array.isArray(files)) {
    return deduped;
  }
  const allowed = new Set(files);
  return deduped.filter((item) => !item.file || allowed.has(item.file));
}
