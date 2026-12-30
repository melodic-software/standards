import { spawnSync } from "node:child_process";

import { makeNotCheckedDiagnostic } from "./diagnostic.mjs";

const DEFAULT_BASE_CANDIDATES = ["origin/main", "origin/master", "main", "master"];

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

function adviseOnMissingBase(repoRoot, baseRef, checkId) {
  const isShallow = gitPrints(repoRoot, ["rev-parse", "--is-shallow-repository"], /^true/u);
  const fetch = isShallow ? "git fetch --unshallow origin" : "git fetch origin";
  const branch = baseRef.replace(/^origin\//u, "");
  const fetchBranch = (name) =>
    `${fetch} ${shellWord(`+refs/heads/${name}:refs/remotes/origin/${name}`)}`;

  if (!baseRef) {
    return gitPrints(repoRoot, ["remote"], /^origin$/mu)
      ? `Run: ${fetchBranch("main")}. If the default branch has another name, put it in place of main, then run git remote set-head origin --auto.`
      : "Name the commit that this branch started from: git branch main <commit>.";
  }
  if (!gitCommitExists(repoRoot, baseRef)) {
    return `Run: ${fetchBranch(branch)}. Then use the base origin/${branch}. If origin has no such branch, use a base that this clone has.`;
  }
  if (isShallow) {
    return `Run: ${branch === baseRef ? fetch : fetchBranch(branch)}.`;
  }
  return `To propose this branch for '${baseRef}', put its commits on top of it. Run: git rebase --root --onto ${shellWord(baseRef)}. A branch that stays separate has no base to compare with, so leave this check out: gh preflight check --skip ${checkId}.`;
}

const makeNoMergeBaseDiagnostic = (checkId, repoRoot, baseRef) =>
  makeNotCheckedDiagnostic({
    checkId,
    rule: "no-merge-base",
    message: `${baseRef ? `HEAD and '${baseRef}' have no merge base in this clone` : "This clone has no default branch to compare HEAD with"}, so the committed changes were not checked.`,
    remediation: adviseOnMissingBase(repoRoot, baseRef, checkId),
  });

export function findBase({ checkId, repoRoot, baseRef }) {
  const base = String(baseRef ?? "").trim() || resolveDefaultBranch(repoRoot);
  const isMissing = !base && gitCommitExists(repoRoot, "HEAD");
  return { base, problems: isMissing ? [makeNoMergeBaseDiagnostic(checkId, repoRoot, base)] : [] };
}

export function findMergeBase({ checkId, repoRoot, baseRef }) {
  const { base } = findBase({ checkId, repoRoot, baseRef });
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
