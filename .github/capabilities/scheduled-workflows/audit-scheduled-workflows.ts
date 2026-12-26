import { spawnSync } from "node:child_process";
import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parse as parseYaml } from "yaml";

interface ScheduleEntry {
  cron: string;
  timezone?: string;
}

interface ScheduledRun {
  id?: number;
  created_at: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}

interface RunJobStep {
  name: string;
  conclusion: string | null;
}

interface RunJob {
  conclusion: string | null;
  steps?: RunJobStep[];
}

type Verdict = "succeeding" | "failing" | "skipped-only" | "too-new" | "no-recent-result";

export type GhApi = (args: readonly string[], body?: Record<string, unknown>) => unknown;

interface Repository {
  name: string;
  private?: boolean;
  visibility?: string;
  archived: boolean;
}

interface RegisteredWorkflow {
  id: number;
  path: string;
  state: string;
  updated_at: string;
}

interface Blob {
  text?: string | null;
  isTruncated?: boolean;
}

interface GitObject extends Blob {
  entries?: { name: string; object: Blob | null }[];
}

interface Triggers {
  schedule?: ScheduleEntry[];
  workflow_run?: { workflows: string[] };
}

interface UnattendedWorkflow {
  repository: string;
  file: string;
  event: "schedule" | "workflow_run";
  triggers: Triggers;
  registration: RegisteredWorkflow | undefined;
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

interface Tracker {
  repository: string;
  author: string;
  assignee: string;
  marker: string;
}

const OWNER = "melodic-software";
const MARKER = "<!-- melodic-software/standards maintenance-audit-scheduled-workflows -->";
const PRIVATE_MARKER =
  "<!-- melodic-software/standards maintenance-audit-scheduled-workflows private -->";
const FAILED_CONCLUSIONS: readonly (string | null)[] = ["failure", "startup_failure", "timed_out"];
const CONCLUSIVE: readonly (string | null)[] = ["success", "cancelled", ...FAILED_CONCLUSIONS];
const CANCELLED_RUNS_THAT_FAIL = 2;
const MINT_STEP = "Mint an App token that reads workflow runs";
const ISSUE_TITLE = "Fix scheduled and follow-up workflows that fail";
const MISSING_GRANT =
  "The App melodic-standards-sync has no actions: read permission for private repositories. Fix: an organization owner grants it in the App settings and accepts it on the installation; the next run then checks them. Leaving the private repositories out is not a fix.";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const LATE_START_MS = 3 * HOUR_MS;
const MIN_WINDOW_MS = 24 * HOUR_MS;
const CRON_SEARCH_MS = 3 * 366 * 24 * HOUR_MS;
const FOLLOW_UP_WINDOW_MS = 7 * 24 * HOUR_MS;
const FOLLOW_UP_FAILED_RUNS = 3;
const FOLLOW_UP_FAILED_SHARE = 0.2;
const VERDICT_GATE_STEPS: ReadonlySet<string> = new Set(["Publish PR verdict"]);
const FOLLOW_UP_RULE = `at least ${String(FOLLOW_UP_FAILED_RUNS)} failed runs and at least ${String(FOLLOW_UP_FAILED_SHARE * 100)}% of the runs that succeeded or failed, among the newest 100 finished runs of the last 7 days`;
const MAX_ATTEMPTS = 3;
const MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");
const WEEKDAYS = "SUN MON TUE WED THU FRI SAT".split(" ");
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

function parseCronField(
  field: string,
  min: number,
  max: number,
  names: readonly string[] = [],
): Set<number> {
  const toNumber = (text: string): number => {
    const index = names.indexOf(text.toUpperCase());
    return index === -1 ? Number(text) : index + min;
  };
  const values = field.split(",").flatMap((part) => {
    const [range = "", every] = part.split("/");
    const [start = min, end = every === undefined ? start : max] =
      range === "*" ? [min, max] : range.split("-").map(toNumber);
    const step = Number(every ?? 1);
    const readable = /^(?:\*|\w+(?:-\w+)?)(?:\/\d+)?$/u.test(part);
    if (!(readable && start >= min && start <= end && end <= max && step > 0)) {
      throw new Error(`unsupported cron field '${field}'`);
    }
    const count = Math.floor((end - start) / step) + 1;
    return Array.from({ length: count }, (_, index) => start + index * step);
  });
  return new Set(values);
}

function cronMatcher(cron: string): (wallClock: Date) => boolean {
  const fields = cron.trim().split(/\s+/u);
  const [minute = "", hour = "", monthDay = "", month = "", weekday = ""] = fields;
  if (fields.length !== 5) throw new Error(`unsupported cron '${cron}'`);
  const minutes = parseCronField(minute, 0, 59);
  const hours = parseCronField(hour, 0, 23);
  const monthDays = parseCronField(monthDay, 1, 31);
  const months = parseCronField(month, 1, 12, MONTHS);
  const weekdays = parseCronField(weekday, 0, 6, WEEKDAYS);
  const eitherDay = !monthDay.startsWith("*") && !weekday.startsWith("*");
  return (at) => {
    const onMonthDay = monthDays.has(at.getUTCDate());
    const onWeekday = weekdays.has(at.getUTCDay());
    return (
      minutes.has(at.getUTCMinutes()) &&
      hours.has(at.getUTCHours()) &&
      months.has(at.getUTCMonth() + 1) &&
      (eitherDay ? onMonthDay || onWeekday : onMonthDay && onWeekday)
    );
  };
}

function wallClockIn(timeZone = "UTC"): (at: number) => Date {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    dateStyle: "medium",
    timeStyle: "medium",
  });
  return (at) => new Date(`${format.format(at)} UTC`);
}

export function twoCyclesAgo(schedule: readonly ScheduleEntry[], now: Date): Date {
  const latest = Math.floor((now.getTime() - LATE_START_MS) / MINUTE_MS) * MINUTE_MS;
  const entries = schedule.map(({ cron, timezone }) => ({
    matches: cronMatcher(cron),
    wallClock: wallClockIn(timezone),
  }));
  let dueTimes = 0;
  for (let at = latest; at > latest - CRON_SEARCH_MS; at -= MINUTE_MS) {
    if (!entries.some(({ matches, wallClock }) => matches(wallClock(at)))) continue;
    dueTimes += 1;
    if (dueTimes === 2) return new Date(Math.min(at, now.getTime() - MIN_WINDOW_MS));
  }
  throw new Error("the schedule is not due twice in three years");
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

export function code(text: string): string {
  return `\`${text.replaceAll(/[^\w ./*,:@-]/gu, "?")}\``;
}

function readPublicRepositories(gh: GhApi): Repository[] {
  const pages = gh([
    "--paginate",
    "--slurp",
    `orgs/${OWNER}/repos?type=public&per_page=100`,
  ]) as Repository[][];
  return pages
    .flat()
    .filter(
      (repo) => typeof repo.private === "boolean" && !repo.private && repo.visibility === "public",
    );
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

function listUnattendedWorkflows(gh: GhApi, repository: string): UnattendedWorkflow[] {
  const directory = readGitObject(gh, repository, "HEAD:.github/workflows");
  const pages = gh([
    "--paginate",
    "--slurp",
    `repos/${OWNER}/${repository}/actions/workflows?per_page=100`,
  ]) as { workflows: RegisteredWorkflow[] }[];
  const registered = new Map(
    pages.flatMap((page) => page.workflows).map((workflow) => [workflow.path, workflow]),
  );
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

function day(value: string): string {
  return new Date(value).toISOString().slice(0, 10);
}

function describeRun(run: ScheduledRun): string {
  return `[${code(run.conclusion ?? run.status)}](${run.html_url}) ${day(run.created_at)}`;
}

function describeStart({ event, triggers }: UnattendedWorkflow): string {
  return event === "schedule"
    ? (triggers.schedule ?? [])
        .map(({ cron, timezone }) => code([cron, timezone].join(" ").trim()))
        .join("<br>")
    : `after ${(triggers.workflow_run?.workflows ?? []).map(code).join(", ")}`;
}

function describeFailure(
  workflow: UnattendedWorkflow,
  newestRun: string,
  lastSuccess: ScheduledRun | undefined,
): string {
  const { repository, file, event } = workflow;
  const pageUrl = `https://github.com/${OWNER}/${repository}/actions/workflows/${encodeURIComponent(file)}?query=event%3A${event}`;
  const cells = [
    code(repository),
    `[${code(file)}](<${pageUrl}>)`,
    describeStart(workflow),
    lastSuccess ? day(lastSuccess.created_at) : "never",
    newestRun,
  ];
  return `| ${cells.join(" | ")} |`;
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

function renderTable(rows: readonly string[]): string {
  return [
    "| Repository | Workflow | Starts (UTC unless named) | Last success | Newest run |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

function renderIssueBody(rows: readonly string[], runUrl: string): string {
  return `${MARKER}

## Steps to reproduce

1. Open the newest run of each workflow listed under Actual behavior.
2. If a workflow did not start, open its page and check its schedule.

## Expected behavior

Every scheduled workflow in a public ${OWNER} repository succeeds at least once in two cycles. A follow-up workflow, which starts after another workflow (\`workflow_run\`), stays below this limit: ${FOLLOW_UP_RULE}.

## Actual behavior

[This check](${runUrl}) found scheduled workflows with no successful scheduled run in two cycles, and in at least 24 hours, or follow-up workflows at or above their limit:

${renderTable(rows)}

The daily check rewrites this list, and closes this issue once every workflow has recovered. A scheduled run that passes when it is re-run counts. A manual run does not. A workflow that is disabled on GitHub is left out.

## Severity

medium

## Severity justification

A scheduled or follow-up job runs with nobody watching, so its work stays undone until someone acts on this list.
`;
}

function renderPrivateIssueBody(rows: readonly string[], runUrl: string): string {
  return `${PRIVATE_MARKER}

## Steps to reproduce

Open the newest run of each workflow listed under Actual behavior.

## Expected behavior

The newest scheduled run of every workflow in this repository succeeds. A follow-up workflow, which starts after another workflow (\`workflow_run\`), stays below this limit: ${FOLLOW_UP_RULE}.

## Actual behavior

[This check](${runUrl}) found scheduled workflows whose newest scheduled run failed, or whose newest ${String(CANCELLED_RUNS_THAT_FAIL)} scheduled runs were cancelled. GitHub usually reports a job that ran out of time as cancelled. It also lists follow-up workflows at or above their limit:

${renderTable(rows)}

Fix: correct what made the run fail or run out of time, then re-run it or wait for the next scheduled run. Disabling the workflow, removing its schedule, ignoring the failed step or only raising \`timeout-minutes\` is not a fix.

The daily check rewrites this list, and closes this issue once every workflow has recovered. A scheduled run that passes when it is re-run counts. A manual or skipped run does not.

## Severity

medium

## Severity justification

A scheduled or follow-up job runs with nobody watching, so its work stays undone until someone acts on this list.
`;
}

function requireAssignee(issue: unknown, assignee: string): void {
  const { assignees = [] } = issue as { assignees?: { login: string }[] };
  if (assignees.some(({ login }) => login.toLowerCase() === assignee.toLowerCase())) return;
  throw new Error(
    "the issue was written, but GitHub dropped its assignee. Fix: assign the open issue by hand, and set ISSUE_ASSIGNEE in the workflow to a login that can be assigned there",
  );
}

function syncIssue(
  gh: GhApi,
  { repository, author, assignee, marker }: Tracker,
  body: string | undefined,
  runUrl: string,
) {
  const issues = `repos/${repository}/issues`;
  const pages = gh([
    "--paginate",
    "--slurp",
    `${issues}?state=all&creator=${encodeURIComponent(author)}&per_page=100`,
  ]) as { number: number; state: string; body: string | null; pull_request?: unknown }[][];
  const tracked = pages
    .flat()
    .filter((issue) => !issue.pull_request && issue.body?.startsWith(marker));
  const issue = tracked.find(({ state }) => state === "open") ?? tracked[0];
  if (body === undefined) {
    if (issue?.state !== "open") return;
    const target = `${issues}/${String(issue.number)}`;
    gh(["--method", "POST", `${target}/comments`], {
      body: `Every listed workflow has recovered: ${runUrl}`,
    });
    gh(["--method", "PATCH", target], { state: "closed", state_reason: "completed" });
    return;
  }
  if (issue) {
    const isClosed = issue.state === "closed";
    const written = gh(["--method", "PATCH", `${issues}/${String(issue.number)}`], {
      title: ISSUE_TITLE,
      state: "open",
      body,
      ...(isClosed ? { assignees: [assignee] } : {}),
    });
    if (isClosed) requireAssignee(written, assignee);
  } else {
    const written = gh(["--method", "POST", issues], {
      title: ISSUE_TITLE,
      type: "Bug",
      labels: ["recurring"],
      assignees: [assignee],
      body,
    });
    requireAssignee(written, assignee);
  }
}

export function auditScheduledWorkflows(gh: GhApi, options: AuditOptions): string {
  const workflows = listPublicRepositories(gh).flatMap((name) => listUnattendedWorkflows(gh, name));
  const isOwnSchedule = ({ repository, event }: UnattendedWorkflow) =>
    event === "schedule" && `${OWNER}/${repository}` === options.repository;
  if (!workflows.some(isOwnSchedule)) {
    throw new Error(`no scheduled workflow found in ${options.repository}, so the read is broken`);
  }
  const rows: string[] = [];
  const outcomes = new Map<string, string[]>();
  for (const workflow of workflows) {
    const name = `${workflow.repository}/${workflow.file}`;
    const judge = workflow.event === "schedule" ? judgeScheduled : judgeFollowUp;
    const state = workflow.registration?.state ?? "active";
    const { outcome, row } =
      state === "active"
        ? withContext(name, () => judge(gh, workflow, options.now))
        : { outcome: state };
    if (row) rows.push(row);
    outcomes.set(outcome, [...(outcomes.get(outcome) ?? []), name]);
  }
  syncIssue(
    gh,
    {
      repository: options.repository,
      author: "github-actions[bot]",
      assignee: options.issueAssignee,
      marker: MARKER,
    },
    rows.length > 0 ? renderIssueBody(rows, options.runUrl) : undefined,
    options.runUrl,
  );
  const counts = [...outcomes].map(([outcome, names]) =>
    outcome === "succeeding"
      ? `- ${outcome}: ${String(names.length)}`
      : `- ${outcome}: ${String(names.length)} (${names.map(code).join(", ")})`,
  );
  return `## Scheduled and follow-up workflows in public repositories\n\n${counts.join("\n")}\n${rows.length > 0 ? `\n${renderTable(rows)}\n` : ""}`;
}

export function listPrivateRepositories(gh: GhApi, syncTargets: readonly string[]): string[] {
  const publicNames = new Set(readPublicRepositories(gh).map((repo) => `${OWNER}/${repo.name}`));
  const names = syncTargets
    .filter((target) => !publicNames.has(target))
    .map((target) => target.slice(OWNER.length + 1));
  if (names.length === 0) {
    throw new Error(
      "no private repository found among the standards sync targets, so the read is broken",
    );
  }
  return names;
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
  const active = listUnattendedWorkflows(gh, repository).filter(
    ({ registration }) => registration?.state === "active",
  );
  const rows = active.flatMap((workflow) => {
    if (workflow.event === "workflow_run") return judgeFollowUp(gh, workflow, now).row ?? [];
    const failingRun = findFailingRun(listRuns(gh, workflow, "status=completed&per_page=100"));
    if (!failingRun) return [];
    const [lastSuccess] = listRuns(gh, workflow, "status=success&per_page=1");
    return [describeFailure(workflow, describeRun(failingRun), lastSuccess)];
  });
  return { checked: active.length, rows };
}

function describeStatuses(errors: readonly unknown[]): string {
  const statuses = errors.map(
    (error) => /\bHTTP \d{3}\b/u.exec(String(error))?.[0] ?? "no HTTP status",
  );
  return [...new Set(statuses)].join(", ");
}

export function auditPrivateRepositories(
  gh: GhApi,
  { repositories, issueAuthor, issueAssignee, runUrl, now }: PrivateAuditOptions,
): { summary: string; problems: string[]; errors: unknown[] } {
  const readErrors: unknown[] = [];
  const issueErrors: unknown[] = [];
  let checked = 0;
  let failing = 0;
  for (const name of repositories) {
    let result: ReturnType<typeof listFailingRows>;
    try {
      result = listFailingRows(gh, name, now);
    } catch (error) {
      readErrors.push(error);
      continue;
    }
    checked += result.checked;
    failing += result.rows.length;
    const { rows } = result;
    try {
      syncIssue(
        gh,
        {
          repository: `${OWNER}/${name}`,
          author: issueAuthor,
          assignee: issueAssignee,
          marker: PRIVATE_MARKER,
        },
        rows.length > 0 ? renderPrivateIssueBody(rows, runUrl) : undefined,
        runUrl,
      );
    } catch (error) {
      issueErrors.push(error);
    }
  }
  const audited = repositories.length - readErrors.length;
  const problems = [
    ...(readErrors.length > 0
      ? [
          `not audited: ${String(readErrors.length)} (${describeStatuses(readErrors)}). Fix: re-run this job. If it repeats, run \`node .github/capabilities/scheduled-workflows/audit-scheduled-workflows.ts preview-private\` in a clone of standards; it writes nothing and prints each error in full. Leaving the repository out is not a fix.`,
        ]
      : []),
    ...(issueErrors.length > 0
      ? [
          `issue not updated: ${String(issueErrors.length)} (${describeStatuses(issueErrors)}). Fix: re-run this job. If it repeats, check that every private sync target in distribution/dest-paths.json has issues enabled, is not archived and lets ISSUE_ASSIGNEE be assigned. Leaving the repository out is not a fix.`,
        ]
      : []),
  ];
  const lines = [
    "## Scheduled and follow-up workflows in private repositories",
    "",
    `- repositories audited: ${String(audited)} of ${String(repositories.length)}`,
    `- triggers checked: ${String(checked)}`,
    `- failing: ${String(failing)}`,
    ...problems.map((problem) => `- ${problem}`),
  ];
  return {
    summary: `${lines.join("\n")}\n`,
    problems,
    errors: [...readErrors, ...issueErrors],
  };
}

export function listAssigned(body: Record<string, unknown>): { login: string }[] {
  return ((body.assignees ?? []) as string[]).map((login) => ({ login }));
}

function callGhApi(args: readonly string[], body?: Record<string, unknown>): unknown {
  for (let attempt = 1; ; attempt += 1) {
    const result = spawnSync("gh", ["api", ...args, ...(body ? ["--input", "-"] : [])], {
      encoding: "utf8",
      input: body ? JSON.stringify(body) : "",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status === 0) return JSON.parse(result.stdout);
    if (body || attempt === MAX_ATTEMPTS) {
      throw new Error(
        `gh api ${args.at(-1) ?? ""} failed: ${result.stderr || String(result.error)}`,
      );
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 1000);
  }
}

function report(summary: string): void {
  process.stdout.write(summary);
  const { GITHUB_STEP_SUMMARY } = process.env;
  if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, summary, "utf8");
}

function failRun(message: string): void {
  process.stdout.write(`::error::${message}\n`);
  process.exitCode = 1;
}

function readSyncTargets(): string[] {
  const index = JSON.parse(fs.readFileSync("distribution/dest-paths.json", "utf8")) as {
    targets: Record<string, unknown>;
  };
  return Object.keys(index.targets);
}

function selectPrivateRepositories(): void {
  const names = listPrivateRepositories(callGhApi, readSyncTargets());
  process.stdout.write(names.map((name) => `::add-mask::${name}\n`).join(""));
  fs.appendFileSync(process.env.GITHUB_OUTPUT ?? "", `repositories=${names.join(",")}\n`, "utf8");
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

function readIssueAssignee(): string {
  const { ISSUE_ASSIGNEE } = process.env;
  if (!ISSUE_ASSIGNEE) {
    throw new Error(
      "ISSUE_ASSIGNEE is empty, so nobody would hear of a new issue. Fix: set it in maintenance-audit-scheduled-workflows.yml to the login of the person who acts on the issue.",
    );
  }
  return ISSUE_ASSIGNEE;
}

function runPublicAudit(runUrl: string): void {
  const { GITHUB_REPOSITORY: repository = "" } = process.env;
  const issueAssignee = readIssueAssignee();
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
    issueAssignee: readIssueAssignee(),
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
  else if (command === "select-private") selectPrivateRepositories();
  else if (command === "private") runPrivateAudit(runUrl);
  else if (command === "preview-private") previewPrivateRepositories();
  else throw new Error(`unknown command '${command}'`);
}
