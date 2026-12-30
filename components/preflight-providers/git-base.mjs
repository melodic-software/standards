import { spawnSync } from "node:child_process";

import { makeNotCheckedDiagnostic } from "./diagnostic.mjs";

const DEFAULT_BASE_CANDIDATES = ["origin/main", "origin/master", "main", "master", "HEAD"];

function gitCommitExists(repoRoot, ref) {
  const result = spawnSync(
    "git",
    ["-C", repoRoot, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
    { encoding: "utf8" },
  );
  return result.status === 0;
}

export function resolveDefaultBaseRef(repoRoot) {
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

export function resolveGitSha(repoRoot, ref) {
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

export const makeNoMergeBaseDiagnostic = (checkId, baseRef) =>
  makeNotCheckedDiagnostic({
    checkId,
    rule: "no-merge-base",
    message: `HEAD and '${baseRef}' have no merge base in this clone, so the committed changes were not checked.`,
    remediation:
      "In a shallow clone, run: git fetch --unshallow origin. Otherwise run this check through components/preflight-providers/provider.mjs with --base and a branch or commit that this branch started from.",
  });
