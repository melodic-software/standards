import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import type { listExternalUses } from "#components/workflow-contracts/external-uses.mts";

import { OWNER } from "../shared/github.ts";
import { readSyncTargets } from "../shared/private-repositories.ts";
import {
  type AuditBatch,
  type AuditState,
  type BatchAuditReport,
  buildFlaggedEntries,
  computeStandardsAuditHash,
  DEPENDABOT_CHECK,
  mergeAuditState,
  NESTED_CHECK,
  PINS_CHECK,
  partitionBatches,
  type RepoAuditResult,
  type RepoRecord,
  readOptionalState,
  resolveCiWorkflowsCheckout,
  selectDeltaRepositories,
  shouldRunFullSweep,
  ZIZMOR_CHECK,
} from "./fleet-plan.ts";
import { runPrivateAudit } from "./private-audit.ts";
import {
  type CheckOutcome,
  cloneRepository,
  resolveZizmorConfigPath,
  runDependabotPolicy,
  runNestedActionCheck,
  runPinSweepForDir,
  runZizmorOnTarget,
} from "./repo-checks.ts";

export {
  type AuditBatch,
  type AuditState,
  type BatchAuditReport,
  buildFlaggedEntries,
  computeStandardsAuditHash,
  mergeAuditState,
  partitionBatches,
  type RepoAuditResult,
  type RepoRecord,
  resolveCiWorkflowsCheckout,
  selectDeltaRepositories,
  shouldRunFullSweep,
};

function writeOutput(key: string, value: string): void {
  const out = process.env.GITHUB_OUTPUT;
  const line = `${key}=${value}\n`;
  if (out) fs.appendFileSync(out, line, "utf8");
  else process.stdout.write(line);
}

function appendSummary(markdown: string): void {
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, "utf8");
  }
}

function fetchHeadShas(repos: readonly { name: string }[], token: string): Map<string, string> {
  const shas = new Map<string, string>();
  if (repos.length === 0 || !token) return shas;
  const aliases = repos.map((repo, index) => {
    const alias = `r${String(index)}`;
    const escaped = repo.name.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
    return `${alias}: repository(owner: "melodic-software", name: "${escaped}") { defaultBranchRef { target { oid } } }`;
  });
  const query = `query { ${aliases.join(" ")} }`;
  const res = spawnSync("gh", ["api", "graphql", "-f", `query=${query}`], {
    encoding: "utf8",
    env: { ...process.env, GH_TOKEN: token },
  });
  if (res.status !== 0 || !res.stdout) return shas;
  try {
    const payload = JSON.parse(res.stdout) as {
      data?: Record<string, { defaultBranchRef?: { target?: { oid?: string } } | null } | null>;
    };
    for (const [index, repo] of repos.entries()) {
      const oid = payload.data?.[`r${String(index)}`]?.defaultBranchRef?.target?.oid;
      if (typeof oid === "string" && oid.length > 0) {
        shas.set(repo.name, oid);
      }
    }
  } catch {
    return shas;
  }
  return shas;
}

function parseJsonLines<T>(raw: string): T[] {
  return raw
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);
}

function collectRepositories(): void {
  const publicToken = process.env.PUBLIC_TOKEN || "";
  const appToken = process.env.APP_TOKEN || "";
  const pubRaw = execFileSync(
    "gh",
    [
      "api",
      "--paginate",
      "orgs/melodic-software/repos?type=public&per_page=100",
      "--jq",
      '.[] | select(.archived | not) | {name, defaultBranch: .default_branch, sandbox: (any(.topics[]?; . == "sandbox"))}',
    ],
    { encoding: "utf8", env: { ...process.env, GH_TOKEN: publicToken } },
  );
  const instRaw = execFileSync(
    "gh",
    [
      "api",
      "--paginate",
      "installation/repositories?per_page=100",
      "--jq",
      ".repositories[] | select(.archived | not) | {name, private}",
    ],
    { encoding: "utf8", env: { ...process.env, GH_TOKEN: appToken } },
  );
  const pub = parseJsonLines<{ name: string; defaultBranch?: string; sandbox: boolean }>(pubRaw);
  const inst = parseJsonLines<{ name: string; private: boolean }>(instRaw);
  const installedNames = new Set(inst.map((repo) => repo.name));
  const syncTargets = readSyncTargets();
  const unlistedPrivate = inst.filter(
    (repo) => repo.private && !syncTargets.includes(`${OWNER}/${repo.name}`),
  ).length;

  const publicShas = fetchHeadShas(pub, publicToken);

  const repos: RepoRecord[] = pub.map((repo) => ({
    repository: repo.name,
    sandbox: repo.sandbox,
    installed: installedNames.has(repo.name),
    defaultBranch: repo.defaultBranch,
    headSha: publicShas.get(repo.name) ?? "",
  }));

  const standardsConfigHash = computeStandardsAuditHash(process.cwd());
  const priorState = readOptionalState(process.env.STATE_FILE || "");
  const fullSweep = shouldRunFullSweep({
    eventName: process.env.EVENT_NAME || "",
    now: process.env.NOW_ISO ? new Date(process.env.NOW_ISO) : new Date(),
    forceFullSweep: process.env.FORCE_FULL_SWEEP === "true",
    priorState,
    standardsConfigHash,
  });
  const selected = selectDeltaRepositories(repos, priorState, fullSweep);
  const batches = partitionBatches(selected);

  const skippedCount = repos.length - selected.length;
  process.stdout.write(
    `Public repositories: ${String(repos.length)}; ` +
      `full-sweep=${String(fullSweep)}; auditing ${String(selected.length)} in ${String(batches.length)} batch(es) ` +
      `(skipped ${String(skippedCount)} unchanged)\n`,
  );
  writeOutput("repositories", JSON.stringify(repos));
  writeOutput("batches", JSON.stringify(batches));
  writeOutput("batch-count", String(batches.length));
  writeOutput("standards-config-sha", standardsConfigHash);
  writeOutput("full-sweep", String(fullSweep));
  writeOutput("unlisted-private", String(unlistedPrivate));
}

function resolveZizmorConfig(): void {
  const targetDir = process.env.TARGET_DIR || "";
  writeOutput("config", resolveZizmorConfigPath(targetDir));
}

interface AuditTools {
  readonly zizmorBin: string;
  readonly cloneToken: string;
  readonly zizmorToken: string;
  readonly listUses: typeof listExternalUses;
}

function auditClone(
  repo: RepoRecord,
  { dir, paths }: ReturnType<typeof cloneRepository>,
  { zizmorBin, cloneToken, zizmorToken, listUses }: AuditTools,
  record: (check: string, outcome: CheckOutcome) => void,
): void {
  if (paths.length > 0) {
    const configPath = resolveZizmorConfigPath(dir, `zizmor-${repo.repository}`);
    record(ZIZMOR_CHECK, runZizmorOnTarget(zizmorBin, configPath, paths, zizmorToken));
  }
  record(PINS_CHECK, runPinSweepForDir(dir, zizmorBin).outcome);
  record(
    NESTED_CHECK,
    runNestedActionCheck(() => listUses(dir), repo.repository, zizmorBin, {
      publicToken: zizmorToken,
      ownToken: cloneToken,
    }),
  );
  record(DEPENDABOT_CHECK, runDependabotPolicy(dir, repo));
}

function auditRepository(repo: RepoRecord, tools: AuditTools): RepoAuditResult {
  process.stdout.write(`::group::Audit ${repo.repository}\n`);
  const failedChecks: string[] = [];
  let executionFailed = false;
  let clonedDir = "";
  try {
    const clone = cloneRepository(repo.repository, tools.cloneToken);
    clonedDir = clone.dir;
    auditClone(repo, clone, tools, (check, outcome) => {
      if (outcome === "findings") failedChecks.push(check);
      if (outcome === "error") executionFailed = true;
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stdout.write(`::error::${repo.repository}: audit execution failed: ${message}\n`);
    executionFailed = true;
  } finally {
    if (clonedDir) {
      fs.rmSync(clonedDir, { recursive: true, force: true });
    }
    process.stdout.write("::endgroup::\n");
  }

  return {
    repository: repo.repository,
    sandbox: repo.sandbox,
    installed: repo.installed,
    headSha: repo.headSha,
    passed: failedChecks.length === 0 && !executionFailed,
    failedChecks,
  };
}

function writeBatchSummary(batchId: string, results: readonly RepoAuditResult[]): void {
  const summaryRows = results
    .map(
      (item) =>
        `| ${item.repository} | ${item.passed ? "pass" : "fail"} | ${item.failedChecks.join(", ") || (item.passed ? "none" : "audit-error")} |`,
    )
    .join("\n");
  appendSummary(
    `## Fleet audit batch \`${batchId}\`\n\n| Repository | Result | Failed checks |\n| --- | --- | --- |\n${summaryRows}\n`,
  );
}

async function runBatch(): Promise<number> {
  const { listExternalUses: listUses } = await import(
    "#components/workflow-contracts/external-uses.mts"
  );
  const batchId = process.env.BATCH_ID || "batch";
  const repos = JSON.parse(process.env.BATCH_REPOSITORIES || "[]") as RepoRecord[];
  const cloneToken = process.env.CLONE_TOKEN || process.env.PUBLIC_TOKEN || "";
  const tools: AuditTools = {
    zizmorBin: process.env.ZIZMOR || "",
    cloneToken,
    zizmorToken: process.env.PUBLIC_TOKEN || cloneToken,
    listUses,
  };
  const reportDir = path.join(process.env.RUNNER_TEMP || "/tmp", "fleet-audit-reports");
  fs.mkdirSync(reportDir, { recursive: true });

  const results = repos.map((repo) => auditRepository(repo, tools));

  const report: BatchAuditReport = { batchId, results };
  const reportPath = path.join(reportDir, `batch-${batchId}.json`);
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeOutput("report-path", reportPath);
  writeBatchSummary(batchId, results);

  return results.some((item) => !item.passed) ? 1 : 0;
}

function collectBatchReports(dir: string): BatchAuditReport[] {
  if (!dir || !fs.existsSync(dir)) return [];
  const reports: BatchAuditReport[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.endsWith(".json")) {
        reports.push(JSON.parse(fs.readFileSync(full, "utf8")) as BatchAuditReport);
      }
    }
  }
  return reports;
}

function fetchBatchJobUrls(token: string): Map<string, string> {
  const urls = new Map<string, string>();
  const repo = process.env.GITHUB_REPOSITORY || "";
  const runId = process.env.GITHUB_RUN_ID || "";
  const attempt = process.env.GITHUB_RUN_ATTEMPT || "1";
  if (!token || !repo || !runId) return urls;
  const endpoint = `repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`;
  const res = spawnSync("gh", ["api", "--paginate", endpoint, "--jq", ".jobs[]"], {
    encoding: "utf8",
    env: { ...process.env, GH_TOKEN: token },
  });
  if (res.status !== 0 || !res.stdout) return urls;
  for (const job of parseJsonLines<{ name: string; html_url: string }>(res.stdout)) {
    const match = /^Audit \(([^)]+)\)$/u.exec(job.name);
    if (match?.[1]) {
      urls.set(match[1], job.html_url);
    }
  }
  return urls;
}

function downloadBatchResults(token: string): string {
  const resultsDir = path.join(process.env.RUNNER_TEMP || "/tmp", "fleet-audit-downloaded");
  fs.mkdirSync(resultsDir, { recursive: true });
  execFileSync(
    "gh",
    [
      "run",
      "download",
      process.env.GITHUB_RUN_ID || "",
      "--pattern",
      "fleet-audit-batch-*",
      "--dir",
      resultsDir,
    ],
    { stdio: "inherit", env: { ...process.env, GH_TOKEN: token } },
  );
  return resultsDir;
}

function resolveResultsDir(token: string): string {
  const resultsDir = process.env.BATCH_RESULTS_DIR || "";
  const batchCount = Number(process.env.BATCH_COUNT || "0");
  return !resultsDir && batchCount > 0 ? downloadBatchResults(token) : resultsDir;
}

function finalizeAudit(): void {
  const token = process.env.GH_TOKEN || "";
  const allRepos = JSON.parse(process.env.REPOSITORIES || "[]") as RepoRecord[];
  const standardsConfigHash = process.env.STANDARDS_CONFIG_SHA || "";
  const priorState = readOptionalState(process.env.STATE_FILE || "");
  const stateOutputFile = process.env.STATE_OUTPUT_FILE || "";
  const resultsDir = resolveResultsDir(token);

  const batchReports = collectBatchReports(resultsDir);
  const nextState = mergeAuditState({ allRepos, priorState, batchReports, standardsConfigHash });
  if (stateOutputFile) {
    fs.mkdirSync(path.dirname(stateOutputFile), { recursive: true });
    fs.writeFileSync(stateOutputFile, `${JSON.stringify(nextState, null, 2)}\n`, "utf8");
  }

  const hasIssueFailures = batchReports.some((batch) =>
    batch.results.some((item) => item.failedChecks.length > 0),
  );
  const jobUrls = hasIssueFailures ? fetchBatchJobUrls(token) : new Map<string, string>();
  const fallbackRunUrl = `https://github.com/${process.env.GITHUB_REPOSITORY || "melodic-software/standards"}/actions/runs/${process.env.GITHUB_RUN_ID || ""}`;
  const { flagged, uninstalled } = buildFlaggedEntries(batchReports, jobUrls, fallbackRunUrl);

  for (const item of uninstalled) {
    process.stdout.write(
      `::error::${item.repository} failed the audit but is outside the standards-sync App installation, so no issue is filed: ${item.url}\n`,
    );
  }

  writeOutput("flagged", JSON.stringify(flagged));
  writeOutput("repositories", flagged.map((item) => item.repository).join(","));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const cmd = process.argv[2] ?? "";
  if (cmd === "collect") collectRepositories();
  else if (cmd === "resolve-zizmor-config") resolveZizmorConfig();
  else if (cmd === "run-batch") process.exitCode = await runBatch();
  else if (cmd === "finalize") finalizeAudit();
  else if (cmd === "private") runPrivateAudit(import.meta.filename);
  else throw new Error(`Unknown audit-fleet subcommand '${cmd}'`);
}
