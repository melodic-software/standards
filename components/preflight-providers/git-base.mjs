import { spawnSync } from "node:child_process";
import process from "node:process";

import { makeNotCheckedDiagnostic } from "./diagnostic.mjs";

const DEFAULT_BASE_CANDIDATES = ["origin/main", "origin/master", "main", "master"];
const CALLER_BASE_KEY = "GH_PREFLIGHT_BASE_REF";
const REMOTE_TIMEOUT_MS = 5000;

function gitCommitExists(repoRoot, ref) {
  const result = spawnSync(
    "git",
    ["-C", repoRoot, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
    { encoding: "utf8" },
  );
  return result.status === 0;
}

function resolveDefaultBranch(repoRoot) {
  const symbolic = spawnSync(
    "git",
    ["-C", repoRoot, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    { encoding: "utf8" },
  );
  if (symbolic.status === 0) {
    const trimmed = symbolic.stdout.trim();
    if (trimmed.length > 0 && gitCommitExists(repoRoot, trimmed)) {
      return trimmed;
    }
  }
  for (const candidate of DEFAULT_BASE_CANDIDATES) {
    if (gitCommitExists(repoRoot, candidate)) {
      return candidate;
    }
  }
  return "";
}

function resolveGitSha(repoRoot, ref) {
  const res = spawnSync("git", ["-C", repoRoot, "rev-parse", "--verify", "--quiet", ref], {
    encoding: "utf8",
  });
  return res.status === 0 ? res.stdout.trim() : "";
}

export function resolveMergeBase(repoRoot, headSha, baseRef, onSpawnError) {
  if (!headSha || !baseRef) {
    return "";
  }
  const res = spawnSync("git", ["-C", repoRoot, "merge-base", "--", headSha, baseRef], {
    encoding: "utf8",
  });
  if (res.error) onSpawnError?.(res.error);
  return res.status === 0 ? res.stdout.trim() : "";
}

function gitPrints(repoRoot, args, expected) {
  const { stdout } = spawnSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
  return expected.test(stdout ?? "");
}

const shellWord = (text) =>
  /^[\w./:+@-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;

function remoteHasBranch(repoRoot, branch) {
  const args = ["-C", repoRoot, "ls-remote", "--exit-code", "origin", `refs/heads/${branch}`];
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  return spawnSync("git", args, { env, timeout: REMOTE_TIMEOUT_MS }).status === 0;
}

function adviseOnMissingBase(repoRoot, baseRef) {
  const isShallow = gitPrints(repoRoot, ["rev-parse", "--is-shallow-repository"], /^true/u);
  const hasBase = Boolean(baseRef) && gitCommitExists(repoRoot, baseRef);
  if (hasBase && !isShallow) {
    return `To put this branch on '${baseRef}', run: git rebase --root --onto ${shellWord(baseRef)}. `;
  }
  const branch = (baseRef || "main").replace(/^origin\//u, "");
  if (!remoteHasBranch(repoRoot, branch)) {
    return "";
  }
  const target = branch === baseRef ? `refs/heads/${branch}` : `refs/remotes/origin/${branch}`;
  const refspec = hasBase ? "" : ` ${shellWord(`refs/heads/${branch}:${target}`)}`;
  return `To get the base, run: git fetch${isShallow ? " --unshallow" : ""} origin${refspec}. `;
}

const makeNoMergeBaseDiagnostic = (checkId, repoRoot, baseRef) =>
  makeNotCheckedDiagnostic({
    checkId,
    rule: "no-merge-base",
    message: `${baseRef ? `HEAD and '${baseRef}' have no merge base in this clone` : `This clone has no default branch (${DEFAULT_BASE_CANDIDATES.join(", ")}) to compare HEAD with`}, so the committed changes were not checked.`,
    remediation: `${adviseOnMissingBase(repoRoot, baseRef)}Without a base to compare with, leave this check out: gh preflight check --skip ${checkId}`,
  });

export function resolveBase({ repoRoot, baseRef, env = {} }) {
  const base = String(baseRef ?? "").trim() || resolveDefaultBranch(repoRoot);
  const callerBase = String(env[CALLER_BASE_KEY] ?? "").trim();
  return base || (callerBase === "HEAD" ? "" : callerBase);
}

export function findBase({ checkId, repoRoot, baseRef, env }) {
  const base = resolveBase({ repoRoot, baseRef, env });
  const isMissing = !base && gitCommitExists(repoRoot, "HEAD");
  return { base, problems: isMissing ? [makeNoMergeBaseDiagnostic(checkId, repoRoot, base)] : [] };
}

export function findMergeBase({ checkId, repoRoot, baseRef, env }) {
  const base = resolveBase({ repoRoot, baseRef, env });
  const headSha = resolveGitSha(repoRoot, "HEAD");
  const mergeBase = resolveMergeBase(repoRoot, headSha, base);
  const isMissing = headSha && !mergeBase;
  return {
    base,
    headSha,
    mergeBase,
    problems: isMissing ? [makeNoMergeBaseDiagnostic(checkId, repoRoot, base)] : [],
  };
}
