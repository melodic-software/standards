import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

export interface RepoRecord {
  repository: string;
  private: boolean;
  sandbox: boolean;
  installed: boolean;
  defaultBranch?: string | undefined;
  headSha: string;
}

export interface AuditState {
  schemaVersion: 1;
  standardsConfigHash: string;
  passed: Record<string, string>;
}

export interface AuditBatch {
  batch_id: string;
  private: boolean;
  repositories_csv: string;
  repositories: RepoRecord[];
}

export interface RepoAuditResult {
  repository: string;
  private: boolean;
  sandbox: boolean;
  installed: boolean;
  headSha: string;
  passed: boolean;
  failedChecks: string[];
}

export interface BatchAuditReport {
  batchId: string;
  results: RepoAuditResult[];
}

export const DEPENDABOT_ANALYZER = "components/dependabot-policy/dependabot-policy.mjs";
const AUDIT_CONFIG_FILES = [
  ".github/zizmor.yaml",
  "components/zizmor/sweep.sh",
  DEPENDABOT_ANALYZER,
  "components/dependabot-policy/dependabot-policy.schema.json",
  "components/dependabot-policy/policy.json",
  "components/dependabot-policy/policy.schema.json",
  "components/runner-policy/policy-input.mjs",
] as const;
const DEFAULT_CI_WORKFLOWS_DIR = ".work/ci-workflows";
const MERGE_CONFIG_SCRIPT = ".github/actions/resolve-zizmor-config/merge-config.mjs";

export const ZIZMOR_CHECK = "Audit with zizmor";
export const PINS_CHECK = "Check action pins";
export const DEPENDABOT_CHECK = "Check Dependabot policy";
const ISSUE_CHECKS: readonly string[] = [ZIZMOR_CHECK, PINS_CHECK, DEPENDABOT_CHECK];
const MAX_BATCHES_PER_VISIBILITY = 2;
const TARGET_REPOS_PER_BATCH = 5;

export function resolveCiWorkflowsCheckout(repoRoot: string): string {
  return path.resolve(repoRoot, process.env.CI_WORKFLOWS_DIR || DEFAULT_CI_WORKFLOWS_DIR);
}

export function resolveMergeConfigScript(repoRoot: string): string {
  const checkout = resolveCiWorkflowsCheckout(repoRoot);
  const script = path.join(checkout, MERGE_CONFIG_SCRIPT);
  if (!fs.existsSync(script)) {
    throw new Error(
      `${script}: the zizmor config merge script is missing. Fix: set CI_WORKFLOWS_DIR to a melodic-software/ci-workflows checkout at main, outside this repository. If ${checkout} is already at main, the script has moved: update MERGE_CONFIG_SCRIPT in audit-fleet.ts and each sparse-checkout path that names its folder in .github/workflows. Copying the script into this repository or skipping the merge is not a fix.`,
    );
  }
  return fs.realpathSync(script);
}

export function computeStandardsAuditHash(repoRoot: string): string {
  const inputs = [
    ...AUDIT_CONFIG_FILES.map((rel) => ({ name: rel, file: path.join(repoRoot, rel) })),
    { name: MERGE_CONFIG_SCRIPT, file: resolveMergeConfigScript(repoRoot) },
  ];
  const hash = crypto.createHash("sha256");
  for (const { name, file } of inputs) {
    hash.update(name);
    hash.update("\0");
    hash.update(fs.readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function shouldRunFullSweep(options: {
  eventName: string;
  now?: Date;
  forceFullSweep?: boolean;
  priorState: AuditState | null;
  standardsConfigHash: string;
}): boolean {
  const {
    eventName,
    now = new Date(),
    forceFullSweep = false,
    priorState,
    standardsConfigHash,
  } = options;
  if (eventName === "workflow_dispatch" || forceFullSweep) return true;
  if (now.getUTCDay() === 0) return true;
  if (priorState?.schemaVersion !== 1) return true;
  if (priorState.standardsConfigHash !== standardsConfigHash) return true;
  return false;
}

export function selectDeltaRepositories(
  repos: readonly RepoRecord[],
  priorState: AuditState | null,
  fullSweep: boolean,
): RepoRecord[] {
  if (fullSweep || !priorState) return [...repos];
  return repos.filter(
    (repo) => !repo.headSha || priorState.passed[repo.repository] !== repo.headSha,
  );
}

export function partitionBatches(
  repos: readonly RepoRecord[],
  maxBatchesPerVisibility = MAX_BATCHES_PER_VISIBILITY,
): AuditBatch[] {
  const batches: AuditBatch[] = [];
  for (const isPrivate of [false, true]) {
    const group = repos
      .filter((repo) => repo.private === isPrivate)
      .sort((left, right) => left.repository.localeCompare(right.repository));
    if (group.length === 0) continue;
    const desired = Math.max(
      1,
      Math.min(maxBatchesPerVisibility, Math.ceil(group.length / TARGET_REPOS_PER_BATCH)),
    );
    const prefix = isPrivate ? "private" : "public";
    const chunks: RepoRecord[][] = Array.from({ length: desired }, () => []);
    for (const [index, repo] of group.entries()) {
      chunks[index % desired]?.push(repo);
    }
    for (const [index, chunk] of chunks.entries()) {
      if (chunk.length === 0) continue;
      batches.push({
        batch_id: `${prefix}-${String(index + 1)}`,
        private: isPrivate,
        repositories_csv: chunk.map((item) => item.repository).join(","),
        repositories: chunk,
      });
    }
  }
  return batches;
}

export function mergeAuditState(options: {
  allRepos: readonly RepoRecord[];
  priorState: AuditState | null;
  batchReports: readonly BatchAuditReport[];
  standardsConfigHash: string;
}): AuditState {
  const { allRepos, priorState, batchReports, standardsConfigHash } = options;
  const audited = new Map<string, RepoAuditResult>();
  for (const batch of batchReports) {
    for (const result of batch.results) {
      audited.set(result.repository, result);
    }
  }
  const canCarryForward =
    priorState !== null &&
    priorState.schemaVersion === 1 &&
    priorState.standardsConfigHash === standardsConfigHash;
  const passed: Record<string, string> = {};
  for (const repo of allRepos) {
    const fresh = audited.get(repo.repository);
    if (fresh) {
      if (fresh.passed && fresh.headSha) {
        passed[repo.repository] = fresh.headSha;
      }
    } else if (
      canCarryForward &&
      repo.headSha &&
      priorState.passed[repo.repository] === repo.headSha
    ) {
      passed[repo.repository] = repo.headSha;
    }
  }
  return {
    schemaVersion: 1,
    standardsConfigHash,
    passed,
  };
}

export function buildFlaggedEntries(
  batchReports: readonly BatchAuditReport[],
  jobUrlByBatchId: ReadonlyMap<string, string>,
  fallbackRunUrl: string,
): {
  flagged: {
    repository: string;
    installed: boolean;
    private: boolean;
    sandbox: boolean;
    url: string;
    failed: string[];
  }[];
  uninstalled: { repository: string; url: string }[];
} {
  const flagged = [];
  const uninstalled = [];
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
        private: result.private,
        sandbox: result.sandbox,
        url,
        failed: issueChecks,
      });
    }
  }
  flagged.sort((left, right) => left.repository.localeCompare(right.repository));
  return { flagged, uninstalled };
}

export function readOptionalState(filePath: string): AuditState | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<AuditState>;
    if (
      parsed.schemaVersion === 1 &&
      typeof parsed.standardsConfigHash === "string" &&
      parsed.passed !== null &&
      typeof parsed.passed === "object"
    ) {
      return parsed as AuditState;
    }
  } catch {
    return null;
  }
  return null;
}
