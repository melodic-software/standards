import fs from "node:fs";
import path from "node:path";
import process from "node:process";

export interface RepoRecord {
  repository: string;
  sandbox: boolean;
  installed: boolean;
}

export interface AuditBatch {
  batch_id: string;
  repositories: RepoRecord[];
}

export interface RepoAuditResult {
  repository: string;
  sandbox: boolean;
  installed: boolean;
  passed: boolean;
  failedChecks: string[];
}

export interface BatchAuditReport {
  batchId: string;
  results: RepoAuditResult[];
}

export const DEPENDABOT_ANALYZER = "components/dependabot-policy/dependabot-policy.mjs";
const DEFAULT_CI_WORKFLOWS_DIR = ".work/ci-workflows";
const MERGE_CONFIG_SCRIPT = ".github/actions/resolve-zizmor-config/merge-config.mjs";

export const ZIZMOR_CHECK = "Audit with zizmor";
export const PINS_CHECK = "Check action pins";
export const NESTED_CHECK = "Check nested actions";
export const DEPENDABOT_CHECK = "Check Dependabot policy";
const ISSUE_CHECKS: readonly string[] = [ZIZMOR_CHECK, PINS_CHECK, NESTED_CHECK, DEPENDABOT_CHECK];
const MAX_BATCHES = 2;
const TARGET_REPOS_PER_BATCH = 5;

export function resolveCiWorkflowsCheckout(repoRoot: string): string {
  return path.resolve(repoRoot, process.env.CI_WORKFLOWS_DIR || DEFAULT_CI_WORKFLOWS_DIR);
}

export function resolveMergeConfigScript(repoRoot: string): string {
  const checkout = resolveCiWorkflowsCheckout(repoRoot);
  const script = path.join(checkout, MERGE_CONFIG_SCRIPT);
  if (!fs.existsSync(script)) {
    throw new Error(
      `${script}: the zizmor config merge script is missing. Fix: set CI_WORKFLOWS_DIR to a melodic-software/ci-workflows checkout at main, outside this repository. If ${checkout} is already at main, the script has moved: update MERGE_CONFIG_SCRIPT in fleet-plan.ts and each sparse-checkout path that names its folder in .github/workflows. Copying the script into this repository or skipping the merge is not a fix.`,
    );
  }
  return fs.realpathSync(script);
}

export function partitionBatches(repos: readonly RepoRecord[]): AuditBatch[] {
  const sorted = [...repos].sort((left, right) => left.repository.localeCompare(right.repository));
  const count = Math.min(MAX_BATCHES, Math.ceil(sorted.length / TARGET_REPOS_PER_BATCH));
  return Array.from({ length: count }, (_, batch) => ({
    batch_id: String(batch + 1),
    repositories: sorted.filter((_repo, index) => index % count === batch),
  }));
}

type FlaggedEntry = {
  repository: string;
  installed: boolean;
  sandbox: boolean;
  url: string;
  failed: string[];
};

type UninstalledEntry = { repository: string; url: string };

export function buildFlaggedEntries(
  batchReports: readonly BatchAuditReport[],
  jobUrlByBatchId: ReadonlyMap<string, string>,
  fallbackRunUrl: string,
): { flagged: FlaggedEntry[]; uninstalled: UninstalledEntry[] } {
  const flagged: FlaggedEntry[] = [];
  const uninstalled: UninstalledEntry[] = [];
  for (const batch of batchReports) {
    const url = jobUrlByBatchId.get(batch.batchId) || fallbackRunUrl;
    for (const result of batch.results) {
      const issueChecks = result.failedChecks.filter((name) => ISSUE_CHECKS.includes(name));
      if (issueChecks.length === 0) continue;
      if (!result.installed) {
        uninstalled.push({ repository: result.repository, url });
        continue;
      }
      flagged.push({
        repository: result.repository,
        installed: result.installed,
        sandbox: result.sandbox,
        url,
        failed: issueChecks,
      });
    }
  }
  flagged.sort((left, right) => left.repository.localeCompare(right.repository));
  return { flagged, uninstalled };
}
