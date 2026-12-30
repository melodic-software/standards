import process from "node:process";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parse as parseYaml } from "yaml";

import { callGhApi, failRun, type GhApi, OWNER, report } from "../shared/github.ts";
import {
  listPrivateRepositories,
  readPublicRepositories,
  readSyncTargets,
  trackPrivateRepositories,
} from "../shared/private-repositories.ts";
import { listAssigned, readIssueAssignee, syncIssue } from "../shared/tracking-issue.ts";
import { HOUR_MS, MIN_WINDOW_MS, twoCyclesAgo } from "./cron-schedule.ts";
import { listFailingUpdateJobs } from "./dependabot-jobs.ts";
import {
  CANCELLED_RUNS_THAT_FAIL,
  code,
  day,
  describeFailure,
  describeRun,
  FOLLOW_UP_FAILED_RUNS,
  FOLLOW_UP_FAILED_SHARE,
  MARKER,
  PRIVATE_MARKER,
  type RegisteredWorkflow,
  renderIssueBody,
  renderPrivateIssueBody,
  renderTable,
  type ScheduledRun,
  type Triggers,
  type UnattendedWorkflow,
} from "./report-format.ts";

export { code, twoCyclesAgo };

interface RunJobStep {
  name: string;
  conclusion: string | null;
}

interface RunJob {
  conclusion: string | null;
  steps?: RunJobStep[];
}

type Verdict = "succeeding" | "failing" | "skipped-only" | "too-new" | "no-recent-result";

interface Blob {
  text?: string | null;
  isTruncated?: boolean;
}

interface GitObject extends Blob {
  entries?: { name: string; object: Blob | null }[];
}

interface AuditOptions {
  repository: string;
  issueAssignee: string;
  runUrl: string;
  now: Date;
}

interface PrivateAuditOptions {
  repositories: readonly string[];
  issueAuthor: string;
  issueAssignee: string;
  runUrl: string;
  now: Date;
}

const FAILED_CONCLUSIONS: readonly (string | null)[] = ["failure", "startup_failure", "timed_out"];
const CONCLUSIVE: readonly (string | null)[] = ["success", "cancelled", ...FAILED_CONCLUSIONS];
const MINT_STEP = "Mint an App token that reads workflow runs";
const ISSUE_TITLE = "Fix scheduled and follow-up workflows that fail";
const RECOVERED = "Every listed workflow has recovered";
const WORKFLOW_FILE = "maintenance-audit-scheduled-workflows.yml";
const MISSING_GRANT =
  "The App melodic-standards-sync has no actions: read permission for private repositories. Fix: an organization owner grants it in the App settings and accepts it on the installation; the next run then checks them. Leaving the private repositories out is not a fix.";
const FOLLOW_UP_WINDOW_MS = 7 * 24 * HOUR_MS;
const VERDICT_GATE_STEPS: ReadonlySet<string> = new Set(["Publish PR verdict"]);
const GIT_OBJECT_QUERY = `query($owner: String!, $name: String!, $expression: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: $expression) {
      ... on Tree { entries { name object { ... on Blob { text isTruncated } } } }
      ... on Blob { text isTruncated }
    }
  }
}`;

function withContext<T>(context: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new Error(`${context}: ${String(error)}`, { cause: error });
  }
}

function judgeRuns(
  runs: readonly ScheduledRun[],
  now: Date,
  wasScheduledForTwoCycles: () => boolean,
): Verdict {
  if (runs.some((run) => run.conclusion === "success")) return "succeeding";
  const attempted = runs.filter((run) => run.conclusion !== "skipped");
  if (runs.length > 0 && attempted.length === 0) return "skipped-only";
  const unsuccessful = attempted.filter((run) => run.conclusion !== null);
  const failedForADay = unsuccessful.some(
    (run) => new Date(run.created_at).getTime() <= now.getTime() - MIN_WINDOW_MS,
  );
  return (unsuccessful.length >= 2 && failedForADay) || wasScheduledForTwoCycles()
    ? "failing"
    : "too-new";
}

function listPublicRepositories(gh: GhApi): string[] {
  return readPublicRepositories(gh)
    .filter((repo) => !repo.archived)
    .map((repo) => repo.name)
    .sort((left, right) => left.localeCompare(right));
}

function readGitObject(gh: GhApi, repository: string, expression: string): GitObject | null {
  const response = gh([
    "graphql",
    ...["-f", `query=${GIT_OBJECT_QUERY}`],
    ...["-f", `owner=${OWNER}`],
    ...["-f", `name=${repository}`],
    ...["-f", `expression=${expression}`],
  ]) as { data: { repository: { object: GitObject | null } } };
  return response.data.repository.object;
}

function parseTriggers(blob: Blob | null): Triggers {
  const isWhole = typeof blob?.isTruncated === "boolean" && !blob.isTruncated;
  if (typeof blob?.text !== "string" || !isWhole) {
    throw new Error("GitHub did not return the whole file");
  }
  const workflow = parseYaml(blob.text) as { on?: Triggers } | null;
  return workflow?.on ?? {};
}

function listRegisteredWorkflows(gh: GhApi, repository: string): Map<string, RegisteredWorkflow> {
  const pages = gh([
    "--paginate",
    "--slurp",
    `repos/${OWNER}/${repository}/actions/workflows?per_page=100`,
  ]) as { workflows: RegisteredWorkflow[] }[];
  return new Map(
    pages.flatMap((page) => page.workflows).map((workflow) => [workflow.path, workflow]),
  );
}

function listUnattendedWorkflows(
  gh: GhApi,
  repository: string,
  registered: ReadonlyMap<string, RegisteredWorkflow>,
): UnattendedWorkflow[] {
  const directory = readGitObject(gh, repository, "HEAD:.github/workflows");
  return (directory?.entries ?? [])
    .filter(({ name }) => /\.ya?ml$/u.test(name))
    .flatMap(({ name, object }) => {
      const triggers = withContext(`${repository}/${name}`, () => parseTriggers(object));
      const registration = registered.get(`.github/workflows/${name}`);
      return (["schedule", "workflow_run"] as const)
        .filter((event) => triggers[event])
        .map((event) => ({ repository, file: name, event, triggers, registration }));
    });
}

function listRuns(gh: GhApi, workflow: UnattendedWorkflow, query: string): ScheduledRun[] {
  if (!workflow.registration) return [];
  const id = String(workflow.registration.id);
  const response = gh([
    `repos/${OWNER}/${workflow.repository}/actions/workflows/${id}/runs?event=${workflow.event}&${query}`,
  ]) as { workflow_runs: ScheduledRun[] };
  return response.workflow_runs;
}

function wasScheduledAt(gh: GhApi, workflow: UnattendedWorkflow, at: Date): boolean {
  const { repository, file, triggers, registration } = workflow;
  if (registration && new Date(registration.updated_at) > at) return false;
  const workflowPath = `.github/workflows/${file}`;
  const [commit] = gh([
    `repos/${OWNER}/${repository}/commits?path=${encodeURIComponent(workflowPath)}&until=${at.toISOString()}&per_page=1`,
  ]) as { sha: string }[];
  const blob = commit && readGitObject(gh, repository, `${commit.sha}:${workflowPath}`);
  return blob ? isDeepStrictEqual(parseTriggers(blob).schedule, triggers.schedule) : false;
}

function isVerdictOnlyFailure(gh: GhApi, repository: string, run: ScheduledRun): boolean {
  if (run.conclusion !== "failure" || run.id === undefined) return false;
  const pages = gh([
    "--paginate",
    "--slurp",
    `repos/${OWNER}/${repository}/actions/runs/${String(run.id)}/jobs?per_page=100`,
  ]) as { jobs: RunJob[] }[];
  const jobs = pages.flatMap((page) => page.jobs);
  if (jobs.some(({ conclusion }) => conclusion === "timed_out" || conclusion === "startup_failure"))
    return false;
  const failedJobs = jobs.filter(({ conclusion }) => conclusion === "failure");
  if (failedJobs.length === 0) return false;
  return failedJobs.every((job) => {
    const failedSteps = (job.steps ?? []).filter(({ conclusion }) => conclusion === "failure");
    return failedSteps.length > 0 && failedSteps.every(({ name }) => VERDICT_GATE_STEPS.has(name));
  });
}

function judgeFollowUp(
  gh: GhApi,
  workflow: UnattendedWorkflow,
  now: Date,
): { outcome: Verdict; row?: string } {
  const since = new Date(now.getTime() - FOLLOW_UP_WINDOW_MS).toISOString();
  const created = encodeURIComponent(`>=${since}`);
  const runs = listRuns(gh, workflow, `status=completed&created=${created}&per_page=100`);
  const failed = runs.filter(({ conclusion }) => FAILED_CONCLUSIONS.includes(conclusion));
  const succeeded = runs.filter(({ conclusion }) => conclusion === "success");
  const decided = failed.length + succeeded.length;
  if (decided === 0) return { outcome: "no-recent-result" };
  const rawOverLimit =
    failed.length >= FOLLOW_UP_FAILED_RUNS && failed.length >= decided * FOLLOW_UP_FAILED_SHARE;
  if (!rawOverLimit) return { outcome: "succeeding" };
  const realFailed = failed.filter((run) => !isVerdictOnlyFailure(gh, workflow.repository, run));
  const [newest] = realFailed;
  const isFailing =
    realFailed.length >= FOLLOW_UP_FAILED_RUNS &&
    realFailed.length >= decided * FOLLOW_UP_FAILED_SHARE;
  if (!(newest && isFailing)) return { outcome: "succeeding" };
  const [lastSuccess] = listRuns(gh, workflow, "status=success&per_page=1");
  const share = `${String(realFailed.length)} of ${String(decided)} failed, newest ${describeRun(newest)}`;
  return { outcome: "failing", row: describeFailure(workflow, share, lastSuccess) };
}

function judgeScheduled(
  gh: GhApi,
  workflow: UnattendedWorkflow,
  now: Date,
): { outcome: Verdict; row?: string } {
  const since = twoCyclesAgo(workflow.triggers.schedule ?? [], now);
  const created = encodeURIComponent(`>=${since.toISOString()}`);
  const runs = listRuns(gh, workflow, `created=${created}&per_page=100`);
  const outcome = judgeRuns(runs, now, () => wasScheduledAt(gh, workflow, since));
  if (outcome !== "failing") return { outcome };
  const [lastSuccess] = listRuns(gh, workflow, "status=success&per_page=1");
  if (lastSuccess && new Date(lastSuccess.created_at) >= since) return { outcome: "succeeding" };
  const newest = runs.find((run) => run.conclusion !== "skipped");
  const newestRun = newest
    ? describeRun(newest)
    : `did not start since ${day(since.toISOString())}`;
  return { outcome, row: describeFailure(workflow, newestRun, lastSuccess) };
}

interface Judgment {
  name: string;
  outcome: string;
  row?: string;
}

function judgeWorkflow(gh: GhApi, workflow: UnattendedWorkflow, now: Date): Judgment {
  const name = `${workflow.repository}/${workflow.file}`;
  const judge = workflow.event === "schedule" ? judgeScheduled : judgeFollowUp;
  const state = workflow.registration?.state ?? "active";
  if (state !== "active") return { name, outcome: state };
  return { name, ...withContext(name, () => judge(gh, workflow, now)) };
}

function judgeUpdateJobs(
  gh: GhApi,
  repository: string,
  registered: ReadonlyMap<string, RegisteredWorkflow>,
  now: Date,
): Judgment[] {
  const name = `${repository}/Dependabot`;
  const failing = withContext(name, () => listFailingUpdateJobs(gh, repository, registered, now));
  if (failing?.length === 0) return [{ name, outcome: "succeeding" }];
  return (failing ?? []).map(({ job, row }) => ({
    name: `${repository}/${job}`,
    outcome: "failing",
    row,
  }));
}

export function auditScheduledWorkflows(gh: GhApi, options: AuditOptions): string {
  const repositories = listPublicRepositories(gh).map((name) => ({
    name,
    registered: listRegisteredWorkflows(gh, name),
  }));
  const workflows = repositories.flatMap(({ name, registered }) =>
    listUnattendedWorkflows(gh, name, registered),
  );
  const isOwnSchedule = ({ repository, event }: UnattendedWorkflow) =>
    event === "schedule" && `${OWNER}/${repository}` === options.repository;
  if (!workflows.some(isOwnSchedule)) {
    throw new Error(`no scheduled workflow found in ${options.repository}, so the read is broken`);
  }
  const judgments = [
    ...workflows.map((workflow) => judgeWorkflow(gh, workflow, options.now)),
    ...repositories.flatMap(({ name, registered }) =>
      judgeUpdateJobs(gh, name, registered, options.now),
    ),
  ];
  const rows = judgments.flatMap(({ row }) => row ?? []);
  const outcomes = Map.groupBy(judgments, ({ outcome }) => outcome);
  syncIssue(
    gh,
    {
      repository: options.repository,
      author: "github-actions[bot]",
      assignee: options.issueAssignee,
      marker: MARKER,
      title: ISSUE_TITLE,
      recovered: RECOVERED,
    },
    rows.length > 0 ? renderIssueBody(rows, options.runUrl) : undefined,
    options.runUrl,
  );
  const counts = [...outcomes].map(([outcome, judged]) =>
    outcome === "succeeding"
      ? `- ${outcome}: ${String(judged.length)}`
      : `- ${outcome}: ${String(judged.length)} (${judged.map(({ name }) => code(name)).join(", ")})`,
  );
  return `## Scheduled and follow-up workflows in public repositories\n\n${counts.join("\n")}\n${rows.length > 0 ? `\n${renderTable(rows)}\n` : ""}`;
}

function findFailingRun(runs: readonly ScheduledRun[]): ScheduledRun | undefined {
  const conclusive = runs.filter(({ conclusion }) => CONCLUSIVE.includes(conclusion));
  const decided = conclusive.findIndex(({ conclusion }) => conclusion !== "cancelled");
  const cancelledRuns = decided === -1 ? conclusive.length : decided;
  if (cancelledRuns >= CANCELLED_RUNS_THAT_FAIL) return conclusive[0];
  const newest = conclusive[cancelledRuns];
  return newest && FAILED_CONCLUSIONS.includes(newest.conclusion) ? newest : undefined;
}

function listFailingRows(
  gh: GhApi,
  repository: string,
  now: Date,
): { checked: number; rows: string[] } {
  const registered = listRegisteredWorkflows(gh, repository);
  const active = listUnattendedWorkflows(gh, repository, registered).filter(
    ({ registration }) => registration?.state === "active",
  );
  const rows = active.flatMap((workflow) => {
    if (workflow.event === "workflow_run") return judgeFollowUp(gh, workflow, now).row ?? [];
    const failingRun = findFailingRun(listRuns(gh, workflow, "status=completed&per_page=100"));
    if (!failingRun) return [];
    const [lastSuccess] = listRuns(gh, workflow, "status=success&per_page=1");
    return [describeFailure(workflow, describeRun(failingRun), lastSuccess)];
  });
  const updateJobs = listFailingUpdateJobs(gh, repository, registered, now);
  return {
    checked: active.length + (updateJobs ? 1 : 0),
    rows: [...rows, ...(updateJobs ?? []).map(({ row }) => row)],
  };
}

export function auditPrivateRepositories(
  gh: GhApi,
  { repositories, issueAuthor, issueAssignee, runUrl, now }: PrivateAuditOptions,
): { summary: string; problems: string[]; errors: unknown[] } {
  const { inspections, problems, errors } = trackPrivateRepositories(
    gh,
    {
      repositories,
      tracker: {
        author: issueAuthor,
        assignee: issueAssignee,
        marker: PRIVATE_MARKER,
        title: ISSUE_TITLE,
        recovered: RECOVERED,
      },
      runUrl,
      diagnosis:
        "run `node .github/capabilities/scheduled-workflows/audit-scheduled-workflows.ts preview-private` in a clone of standards; it writes nothing and prints each error in full.",
    },
    (name) => {
      const { checked, rows } = listFailingRows(gh, name, now);
      const issueBody = rows.length > 0 ? renderPrivateIssueBody(rows, runUrl) : undefined;
      return { checked, failing: rows.length, issueBody };
    },
  );
  const sum = (counts: readonly number[]) => String(counts.reduce((total, n) => total + n, 0));
  const lines = [
    "## Scheduled and follow-up workflows in private repositories",
    "",
    `- repositories audited: ${String(inspections.length)} of ${String(repositories.length)}`,
    `- triggers checked: ${sum(inspections.map(({ checked }) => checked))}`,
    `- failing: ${sum(inspections.map(({ failing }) => failing))}`,
    ...problems.map((problem) => `- ${problem}`),
  ];
  return { summary: `${lines.join("\n")}\n`, problems, errors };
}

function previewPrivateRepositories(): void {
  if (process.env.GITHUB_ACTIONS === "true") {
    throw new Error("preview-private prints private names, so it runs only on a local machine");
  }
  const { summary, errors } = auditPrivateRepositories(
    (args, body) => {
      if (!body) return callGhApi(args);
      process.stdout.write(`would send ${args.join(" ")}\n${JSON.stringify(body, null, 2)}\n`);
      return { assignees: listAssigned(body) };
    },
    {
      repositories: listPrivateRepositories(callGhApi, readSyncTargets()),
      issueAuthor: "melodic-standards-sync[bot]",
      issueAssignee: process.env.ISSUE_ASSIGNEE ?? "ISSUE_ASSIGNEE",
      runUrl: "https://github.com/melodic-software/standards/actions",
      now: new Date(),
    },
  );
  process.stdout.write(summary);
  for (const error of errors) process.stderr.write(`${String(error)}\n`);
}

function runPublicAudit(runUrl: string): void {
  const { GITHUB_REPOSITORY: repository = "" } = process.env;
  const issueAssignee = readIssueAssignee(WORKFLOW_FILE);
  report(
    auditScheduledWorkflows(callGhApi, { repository, issueAssignee, runUrl, now: new Date() }),
  );
}

function runPrivateAudit(runUrl: string): void {
  const { GH_TOKEN, PRIVATE_REPOSITORIES = "", ISSUE_AUTHOR: issueAuthor = "" } = process.env;
  const repositories = PRIVATE_REPOSITORIES.split(",");
  if (!GH_TOKEN) {
    failRun(
      `0 of ${String(repositories.length)} private repositories were audited, because GitHub refused the App token. The log of the step "${MINT_STEP}" shows the reason. The usual reason: ${MISSING_GRANT}`,
    );
    return;
  }
  const { summary, problems } = auditPrivateRepositories(callGhApi, {
    repositories,
    issueAuthor,
    issueAssignee: readIssueAssignee(WORKFLOW_FILE),
    runUrl,
    now: new Date(),
  });
  report(summary);
  if (problems.length > 0) {
    failRun(
      `The audit of ${String(repositories.length)} private repositories is incomplete. ${problems.join(" ")}`,
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { GITHUB_REPOSITORY = "", GITHUB_RUN_ID = "" } = process.env;
  const runUrl = `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  const command = process.argv[2] ?? "public";
  if (command === "public") runPublicAudit(runUrl);
  else if (command === "private") runPrivateAudit(runUrl);
  else if (command === "preview-private") previewPrivateRepositories();
  else throw new Error(`unknown command '${command}'`);
}
