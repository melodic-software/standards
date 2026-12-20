import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export interface RepoRecord {
  repository: string;
  private: boolean;
  sandbox: boolean;
  installed: boolean;
  defaultBranch?: string;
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
  reviewRulesFailed: boolean;
}

export interface BatchAuditReport {
  batchId: string;
  results: RepoAuditResult[];
}

const AUDIT_CONFIG_FILES = [
  ".github/zizmor.yaml",
  "components/zizmor/sweep.sh",
  "components/zizmor/merge-config.mjs",
  "components/code-review-rules/code-review-rules.sh",
] as const;

const ZIZMOR_OVERLAY_CANDIDATES = [
  path.join(".github", "zizmor.yaml"),
  path.join(".github", "zizmor.yml"),
  "zizmor.yaml",
  "zizmor.yml",
] as const;

const BASE_RULE_PATTERN = /^ {2}(?:unpinned-uses|dependabot-cooldown):/mu;
const MAX_BATCHES_PER_VISIBILITY = 2;
const TARGET_REPOS_PER_BATCH = 5;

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

export function computeStandardsAuditHash(repoRoot: string): string {
  const hash = crypto.createHash("sha256");
  for (const rel of AUDIT_CONFIG_FILES) {
    const full = path.join(repoRoot, rel);
    hash.update(rel);
    hash.update("\0");
    if (fs.existsSync(full)) {
      hash.update(fs.readFileSync(full));
    }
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
      const issueChecks = result.failedChecks.filter(
        (name) => name === "Audit with zizmor" || name === "Check action pins",
      );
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

function readOptionalState(filePath: string): AuditState | null {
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
      '.repositories[] | select(.archived | not) | {name, private, defaultBranch: .default_branch, sandbox: (any(.topics[]?; . == "sandbox"))}',
    ],
    { encoding: "utf8", env: { ...process.env, GH_TOKEN: appToken } },
  );
  const parseLines = <T>(raw: string): T[] =>
    raw
      .split(/\r?\n/u)
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as T);
  const pub = parseLines<{ name: string; defaultBranch?: string; sandbox: boolean }>(pubRaw);
  const inst = parseLines<{
    name: string;
    private: boolean;
    defaultBranch?: string;
    sandbox: boolean;
  }>(instRaw);
  const installedNames = new Set(inst.map((repo) => repo.name));
  const privateList = inst.filter((repo) => repo.private);

  const publicShas = fetchHeadShas(pub, publicToken);
  const privateShas = fetchHeadShas(privateList, appToken);

  const repos: RepoRecord[] = [
    ...pub.map((repo) => ({
      repository: repo.name,
      private: false,
      sandbox: repo.sandbox,
      installed: installedNames.has(repo.name),
      defaultBranch: repo.defaultBranch,
      headSha: publicShas.get(repo.name) ?? "",
    })),
    ...privateList.map((repo) => ({
      repository: repo.name,
      private: true,
      sandbox: repo.sandbox,
      installed: true,
      defaultBranch: repo.defaultBranch,
      headSha: privateShas.get(repo.name) ?? "",
    })),
  ];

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

  const pubCount = repos.filter((repo) => !repo.private).length;
  const privCount = repos.filter((repo) => repo.private).length;
  const skippedCount = repos.length - selected.length;
  process.stdout.write(
    `Public repositories: ${String(pubCount)}; private installation repositories: ${String(privCount)}; ` +
      `full-sweep=${String(fullSweep)}; auditing ${String(selected.length)} in ${String(batches.length)} batch(es) ` +
      `(skipped ${String(skippedCount)} unchanged)\n`,
  );
  writeOutput("repositories", JSON.stringify(repos));
  writeOutput("batches", JSON.stringify(batches));
  writeOutput("batch-count", String(batches.length));
  writeOutput("standards-config-sha", standardsConfigHash);
  writeOutput("full-sweep", String(fullSweep));
}

function hasZizmorInputs(dir: string): boolean {
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || !fs.existsSync(current)) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (
        /^(?:action|dependabot)\.ya?ml$/u.test(entry.name) ||
        (full.includes(`${path.sep}workflows${path.sep}`) && /\.ya?ml$/u.test(entry.name))
      ) {
        return true;
      }
    }
  }
  return false;
}

function cloneRepository(repo: string, token: string): { dir: string; paths: string[] } {
  const dest = path.join(process.env.RUNNER_TEMP || "/tmp", "repos", repo);
  fs.rmSync(dest, { recursive: true, force: true });
  execFileSync(
    "gh",
    [
      "repo",
      "clone",
      `melodic-software/${repo}`,
      dest,
      "--",
      "--depth",
      "1",
      "--sparse",
      "--quiet",
    ],
    { stdio: "inherit", env: { ...process.env, GH_TOKEN: token } },
  );
  const hasHead =
    spawnSync("git", ["-C", dest, "rev-parse", "-q", "--verify", "HEAD"], {
      stdio: "ignore",
    }).status === 0;
  if (hasHead) {
    execFileSync("git", ["-C", dest, "sparse-checkout", "add", ".github"], {
      stdio: "inherit",
    });
  }
  const paths: string[] = [];
  for (const candidate of [path.join(dest, "action.yml"), path.join(dest, "action.yaml")]) {
    if (fs.existsSync(candidate)) paths.push(candidate);
  }
  if (hasZizmorInputs(path.join(dest, ".github"))) {
    paths.push(path.join(dest, ".github"));
  }
  return { dir: dest, paths };
}

function cloneTarget(): void {
  const repo = process.env.REPOSITORY || "";
  const token = process.env.GH_TOKEN || "";
  const { dir, paths } = cloneRepository(repo, token);
  writeOutput("dir", dir);
  writeOutput("paths", paths.join(" "));
}

function findZizmorOverlay(targetDir: string): string | null {
  for (const rel of ZIZMOR_OVERLAY_CANDIDATES) {
    const candidate = path.join(targetDir, rel);
    if (!fs.existsSync(candidate)) continue;
    const text = fs.readFileSync(candidate, "utf8");
    if (BASE_RULE_PATTERN.test(text)) {
      const localOverlay = path.join(targetDir, ".github", "zizmor-local.yaml");
      return fs.existsSync(localOverlay) ? localOverlay : candidate;
    }
    return candidate;
  }
  return null;
}

function resolveZizmorConfigPath(targetDir: string, stem = "zizmor-merged"): string {
  const overlay = findZizmorOverlay(targetDir);
  if (overlay === null) {
    return ".github/zizmor.yaml";
  }
  const merged = path.join(process.env.RUNNER_TEMP || "/tmp", `${stem}.yaml`);
  execFileSync(
    "node",
    [
      "components/zizmor/merge-config.mjs",
      "--base",
      ".github/zizmor.yaml",
      "--overlay",
      overlay,
      "--allow-full-config",
      "--output",
      merged,
    ],
    { stdio: "inherit" },
  );
  return merged;
}

function resolveZizmorConfig(): void {
  const targetDir = process.env.TARGET_DIR || "";
  writeOutput("config", resolveZizmorConfigPath(targetDir));
}

function runZizmorOnTarget(
  zizmorBin: string,
  configPath: string,
  paths: string[],
  token: string,
): boolean {
  if (paths.length === 0) return true;
  const res = spawnSync(
    zizmorBin,
    ["--config", configPath, "--format", "json-v1", "--persona", "regular", ...paths],
    {
      encoding: "utf8",
      env: { ...process.env, GH_TOKEN: token },
    },
  );
  if (res.stderr) process.stderr.write(res.stderr);
  const raw = (res.stdout ?? "").trim();
  let findingsCount = 0;
  if (raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw) as { ident?: string; desc?: string; locations?: unknown[] }[];
      findingsCount = parsed.length;
      for (const item of parsed) {
        process.stdout.write(`::error::zizmor: ${item.ident ?? "finding"}: ${item.desc ?? ""}\n`);
      }
    } catch {
      process.stdout.write(
        `::error::zizmor emitted unparsable output (exit ${String(res.status)})\n`,
      );
      return false;
    }
  }
  if (res.status !== 0 || findingsCount > 0) {
    process.stdout.write(
      `::error::zizmor reported ${String(findingsCount)} finding(s) or exited ${String(res.status)}\n`,
    );
    return false;
  }
  return true;
}

function runPinSweepForDir(dir: string, zizmorBin: string): number {
  const res = spawnSync(
    "bash",
    ["components/zizmor/sweep.sh", "--config", ".github/zizmor.yaml", dir],
    {
      encoding: "utf8",
      env: { ...process.env, ZIZMOR: zizmorBin },
    },
  );
  const output = res.stdout ?? "";
  process.stdout.write(output);
  const rc = res.status ?? 2;
  for (const line of output.split(/\r?\n/u).filter((l) => l.startsWith("UNPINNED: "))) {
    process.stdout.write(`::error::${line} (see components/zizmor/README.md)\n`);
  }
  return rc;
}

function runPinSweep(): number {
  const dir = process.env.DIR || "";
  const rc = runPinSweepForDir(dir, process.env.ZIZMOR || "");
  writeOutput("status", String(rc));
  return rc;
}

function checkReviewRulesForDir(dir: string, repo: string): number {
  const res = spawnSync(
    "bash",
    ["components/code-review-rules/code-review-rules.sh", "file", "--root", dir],
    { encoding: "utf8" },
  );
  const output = res.stdout ?? "";
  process.stdout.write(output);
  const rc = res.status ?? 2;
  if (rc === 1) {
    for (const line of output.split(/\r?\n/u).filter((l) => l.startsWith("MISSING: "))) {
      process.stdout.write(
        `::error::${line.replaceAll(dir, repo)} (see components/code-review-rules/README.md)\n`,
      );
    }
  }
  return rc;
}

function checkReviewRules(): number {
  return checkReviewRulesForDir(process.env.DIR || "", process.env.REPOSITORY || "");
}

function runBatch(): number {
  const batchId = process.env.BATCH_ID || "batch";
  const repos = JSON.parse(process.env.BATCH_REPOSITORIES || "[]") as RepoRecord[];
  const zizmorBin = process.env.ZIZMOR || "";
  const cloneToken = process.env.CLONE_TOKEN || process.env.PUBLIC_TOKEN || "";
  const zizmorToken = process.env.PUBLIC_TOKEN || cloneToken;
  const reportDir = path.join(process.env.RUNNER_TEMP || "/tmp", "fleet-audit-reports");
  fs.mkdirSync(reportDir, { recursive: true });

  const results: RepoAuditResult[] = [];
  let batchFailed = false;

  for (const repo of repos) {
    process.stdout.write(`::group::Audit ${repo.repository}\n`);
    const failedChecks: string[] = [];
    let reviewRulesFailed = false;
    let clonedDir = "";
    try {
      const { dir, paths } = cloneRepository(repo.repository, cloneToken);
      clonedDir = dir;
      if (paths.length > 0) {
        const configPath = resolveZizmorConfigPath(dir, `zizmor-${repo.repository}`);
        const zizmorOk = runZizmorOnTarget(zizmorBin, configPath, paths, zizmorToken);
        if (!zizmorOk) {
          failedChecks.push("Audit with zizmor");
        }
      }
      const pinRc = runPinSweepForDir(dir, zizmorBin);
      if (pinRc !== 0) {
        failedChecks.push("Check action pins");
      }
      if (!repo.sandbox) {
        const rulesRc = checkReviewRulesForDir(dir, repo.repository);
        if (rulesRc !== 0) {
          reviewRulesFailed = true;
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stdout.write(`::error::${repo.repository}: audit execution failed: ${message}\n`);
      reviewRulesFailed = true;
    } finally {
      if (clonedDir) {
        fs.rmSync(clonedDir, { recursive: true, force: true });
      }
      process.stdout.write("::endgroup::\n");
    }

    const passed = failedChecks.length === 0 && !reviewRulesFailed;
    if (!passed) batchFailed = true;
    results.push({
      repository: repo.repository,
      private: repo.private,
      sandbox: repo.sandbox,
      installed: repo.installed,
      headSha: repo.headSha,
      passed,
      failedChecks,
      reviewRulesFailed,
    });
  }

  const report: BatchAuditReport = { batchId, results };
  const reportPath = path.join(reportDir, `batch-${batchId}.json`);
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeOutput("report-path", reportPath);

  const summaryRows = results
    .map(
      (item) =>
        `| ${item.repository} | ${item.passed ? "pass" : "fail"} | ${item.failedChecks.join(", ") || (item.reviewRulesFailed ? "review-rules" : "none")} |`,
    )
    .join("\n");
  appendSummary(
    `## Fleet audit batch \`${batchId}\`\n\n| Repository | Result | Failed checks |\n| --- | --- | --- |\n${summaryRows}\n`,
  );

  return batchFailed ? 1 : 0;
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
  for (const line of res.stdout.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const job = JSON.parse(line) as { name: string; html_url: string };
    const match = /^Audit \(([^)]+)\)$/u.exec(job.name);
    if (match?.[1]) {
      urls.set(match[1], job.html_url);
    }
  }
  return urls;
}

function finalizeAudit(): void {
  const token = process.env.GH_TOKEN || "";
  const allRepos = JSON.parse(process.env.REPOSITORIES || "[]") as RepoRecord[];
  const standardsConfigHash = process.env.STANDARDS_CONFIG_SHA || "";
  const batchCount = Number(process.env.BATCH_COUNT || "0");
  const priorState = readOptionalState(process.env.STATE_FILE || "");
  const stateOutputFile = process.env.STATE_OUTPUT_FILE || "";
  let resultsDir = process.env.BATCH_RESULTS_DIR || "";

  if (!resultsDir && batchCount > 0) {
    resultsDir = path.join(process.env.RUNNER_TEMP || "/tmp", "fleet-audit-downloaded");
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
  }

  const batchReports = collectBatchReports(resultsDir);
  const nextState = mergeAuditState({
    allRepos,
    priorState,
    batchReports,
    standardsConfigHash,
  });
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
  else if (cmd === "clone-target") cloneTarget();
  else if (cmd === "resolve-zizmor-config") resolveZizmorConfig();
  else if (cmd === "pin-sweep") process.exitCode = runPinSweep();
  else if (cmd === "review-rules") process.exitCode = checkReviewRules();
  else if (cmd === "run-batch") process.exitCode = runBatch();
  else if (cmd === "finalize") finalizeAudit();
  else throw new Error(`Unknown audit-fleet subcommand '${cmd}'`);
}
