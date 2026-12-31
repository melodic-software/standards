import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { getStandardsRoot, isRunCheckEnabled, loadRepoAutomation } from "./automation-config.mjs";
import { runCommentHygiene } from "./comment-hygiene.mjs";
import {
  dedupeDiagnostics,
  keepListedFiles,
  makeDiagnostic,
  makeNotCheckedDiagnostic,
  makeUnfinishedDiagnostic,
  namesToolFailure,
  splitFinding,
} from "./diagnostic.mjs";
import { findMergeBase } from "./git-base.mjs";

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

const WHOLE_REPOSITORY_NOTICE = "comment-lint-ci: comment_lint_scope is repo,";

const FINDING_SEPARATOR_RE = /:(\d+): /gu;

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
  for (const line of stderrText.split(/\r?\n/u)) {
    if (line.search(FINDING_SEPARATOR_RE) < 0) {
      continue;
    }
    diagnostics.push(
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: "comment-policy",
        severity,
        ...splitFinding(line, FINDING_SEPARATOR_RE),
      }),
    );
  }
  return diagnostics;
}

function keepJudgedFiles(diagnostics, files, stderrText) {
  const judgesEveryFile = !Array.isArray(files) || stderrText.includes(WHOLE_REPOSITORY_NOTICE);
  return judgesEveryFile ? diagnostics : keepListedFiles(diagnostics, files);
}

function executeCommentLintScript({ scriptPath, args, repoRoot, files, env, severity }) {
  const res = spawnSync("bash", [scriptPath, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env: buildScriptEnv(env),
  });
  const found = parseCommentLintStderr(res.stderr || "", severity);
  const parsed = keepJudgedFiles(found, files, res.stderr || "");
  const stoppedAtFindings = res.status === 1 && found.length > 0 && !namesToolFailure(res.stderr);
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

function runIfActive({ settings, scriptPath, args, repoRoot, files, env }) {
  const errDiag = toLevelDiagnostic(settings);
  if (errDiag !== null) {
    return [errDiag];
  }
  if (settings.level === LEVEL_OFF) {
    return [];
  }
  const severity = settings.level === LEVEL_BLOCK ? "error" : "warning";
  return executeCommentLintScript({ scriptPath, args, repoRoot, files, env, severity });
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
  const found = findMergeBase({ checkId: CHECK_ID, repoRoot, baseRef, env });
  const { base: effectiveBase, headSha, mergeBase } = found;
  hygieneDiagnostics.push(...found.problems);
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
    ...keepJudgedFiles(hygieneDiagnostics, files, ""),
    ...runIfActive({
      settings: worktreeSettings,
      scriptPath: WORKTREE_SCRIPT,
      args: ["--worktree"],
      repoRoot,
      files,
      env,
    }),
    ...runIfActive({
      settings: committedSettings,
      scriptPath: CI_SCRIPT,
      args: ["HEAD", effectiveBase],
      repoRoot,
      files,
      env,
    }),
  ];

  return dedupeDiagnostics(all);
}
