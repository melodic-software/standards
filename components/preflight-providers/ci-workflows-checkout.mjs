import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { getStandardsRoot } from "./automation-config.mjs";
import { configuredStandardsRoot } from "./configured-checkout.mjs";

const CI_WORKFLOWS_ENV_KEYS = Object.freeze(["PREFLIGHT_CI_WORKFLOWS_DIR", "CI_WORKFLOWS_DIR"]);
export const CI_WORKFLOWS_REMEDIATION =
  "Run: lefthook install. It fetches ci-workflows, which lefthook.yml lists under remotes. Or set PREFLIGHT_CI_WORKFLOWS_DIR to a checkout.";
const CI_WORKFLOWS_DIR_NAME = "ci-workflows";
const CI_WORKFLOWS_HOOK_CHECKOUT_NAME = `${CI_WORKFLOWS_DIR_NAME}-main`;
const GITDIR_PREFIX = "gitdir:";
const WORKTREE_GITDIR_RE = /^(.*)\/\.git\/worktrees\/[^/]+$/u;

export function isRegularFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveWorktreeMainCheckout(dir) {
  const gitFile = path.join(dir, ".git");
  if (!isRegularFile(gitFile)) {
    return null;
  }
  try {
    const firstLine = readFileSync(gitFile, "utf8").split(/\r?\n/u, 1)[0]?.trim() ?? "";
    if (!firstLine.toLowerCase().startsWith(GITDIR_PREFIX)) {
      return null;
    }
    const rawGitDir = firstLine.slice(GITDIR_PREFIX.length).trim();
    if (rawGitDir.length === 0) {
      return null;
    }
    const absGitDir = path.resolve(dir, rawGitDir).replaceAll("\\", "/");
    const match = WORKTREE_GITDIR_RE.exec(absGitDir);
    return match?.[1] ? path.resolve(match[1]) : null;
  } catch {
    return null;
  }
}

function siblingCiWorkflowsDirs(env) {
  return [getStandardsRoot(), configuredStandardsRoot(env)]
    .filter(Boolean)
    .flatMap((root) => [root, resolveWorktreeMainCheckout(root)])
    .filter(Boolean)
    .map((root) => path.resolve(root, "..", CI_WORKFLOWS_DIR_NAME));
}

const besideThisCheckout = (name) => path.resolve(getStandardsRoot(), "..", name);

export function findInCiWorkflows(relPath, env = process.env) {
  const configured = CI_WORKFLOWS_ENV_KEYS.map((key) => String(env?.[key] ?? "").trim())
    .filter(Boolean)
    .map((dir) => path.resolve(dir));
  return (
    [
      ...configured,
      besideThisCheckout(CI_WORKFLOWS_HOOK_CHECKOUT_NAME),
      ...siblingCiWorkflowsDirs(env),
    ]
      .map((dir) => path.join(dir, relPath))
      .find(isRegularFile) ?? ""
  );
}
