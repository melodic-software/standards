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
  created_at: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}

type Verdict = "succeeding" | "failing" | "skipped-only" | "too-new";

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

interface ScheduledWorkflow {
  repository: string;
  file: string;
  schedule: ScheduleEntry[];
  registration: RegisteredWorkflow | undefined;
}

interface AuditOptions {
  repository: string;
  runUrl: string;
  now: Date;
}

const OWNER = "melodic-software";
const MARKER = "<!-- melodic-software/standards maintenance-audit-scheduled-workflows -->";
const ISSUE_TITLE = "Fix scheduled workflows that stopped succeeding";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const LATE_START_MS = 3 * HOUR_MS;
const MIN_WINDOW_MS = 24 * HOUR_MS;
const CRON_SEARCH_MS = 3 * 366 * 24 * HOUR_MS;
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

function listPublicRepositories(gh: GhApi): string[] {
  const pages = gh([
    "--paginate",
    "--slurp",
    `orgs/${OWNER}/repos?type=public&per_page=100`,
  ]) as Repository[][];
  return pages
    .flat()
    .filter(
      (repo) =>
        typeof repo.private === "boolean" &&
        !repo.private &&
        repo.visibility === "public" &&
        !repo.archived,
    )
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

function parseSchedule(blob: Blob | null): ScheduleEntry[] {
  const isWhole = typeof blob?.isTruncated === "boolean" && !blob.isTruncated;
  if (typeof blob?.text !== "string" || !isWhole) {
    throw new Error("GitHub did not return the whole file");
  }
  const workflow = parseYaml(blob.text) as { on?: { schedule?: ScheduleEntry[] } } | null;
  return workflow?.on?.schedule ?? [];
}

function listScheduledWorkflows(gh: GhApi, repository: string): ScheduledWorkflow[] {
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
    .map(({ name, object }) => ({
      repository,
      file: name,
      schedule: withContext(`${repository}/${name}`, () => parseSchedule(object)),
      registration: registered.get(`.github/workflows/${name}`),
    }))
    .filter(({ schedule }) => schedule.length > 0);
}

function listRuns(gh: GhApi, workflow: ScheduledWorkflow, query: string): ScheduledRun[] {
  if (!workflow.registration) return [];
  const id = String(workflow.registration.id);
  const response = gh([
    `repos/${OWNER}/${workflow.repository}/actions/workflows/${id}/runs?event=schedule&${query}`,
  ]) as { workflow_runs: ScheduledRun[] };
  return response.workflow_runs;
}

function wasScheduledAt(gh: GhApi, workflow: ScheduledWorkflow, at: Date): boolean {
  const { repository, file, schedule, registration } = workflow;
  if (registration && new Date(registration.updated_at) > at) return false;
  const workflowPath = `.github/workflows/${file}`;
  const [commit] = gh([
    `repos/${OWNER}/${repository}/commits?path=${encodeURIComponent(workflowPath)}&until=${at.toISOString()}&per_page=1`,
  ]) as { sha: string }[];
  const blob = commit && readGitObject(gh, repository, `${commit.sha}:${workflowPath}`);
  return blob ? isDeepStrictEqual(parseSchedule(blob), schedule) : false;
}

function describeFailure(
  workflow: ScheduledWorkflow,
  runs: readonly ScheduledRun[],
  since: Date,
  lastSuccess: ScheduledRun | undefined,
): string {
  const { repository, file, schedule } = workflow;
  const day = (value: string): string => new Date(value).toISOString().slice(0, 10);
  const newest = runs.find((run) => run.conclusion !== "skipped");
  const pageUrl = `https://github.com/${OWNER}/${repository}/actions/workflows/${encodeURIComponent(file)}?query=event%3Aschedule`;
  const cells = [
    code(repository),
    `[${code(file)}](<${pageUrl}>)`,
    schedule.map(({ cron, timezone }) => code([cron, timezone].join(" ").trim())).join("<br>"),
    lastSuccess ? day(lastSuccess.created_at) : "never",
    newest
      ? `[${code(newest.conclusion ?? newest.status)}](${newest.html_url}) ${day(newest.created_at)}`
      : `did not start since ${day(since.toISOString())}`,
  ];
  return `| ${cells.join(" | ")} |`;
}

function judgeWorkflow(
  gh: GhApi,
  workflow: ScheduledWorkflow,
  now: Date,
): { outcome: Verdict; row?: string } {
  const since = twoCyclesAgo(workflow.schedule, now);
  const created = encodeURIComponent(`>=${since.toISOString()}`);
  const runs = listRuns(gh, workflow, `created=${created}&per_page=100`);
  const outcome = judgeRuns(runs, now, () => wasScheduledAt(gh, workflow, since));
  if (outcome !== "failing") return { outcome };
  const [lastSuccess] = listRuns(gh, workflow, "status=success&per_page=1");
  if (lastSuccess && new Date(lastSuccess.created_at) >= since) return { outcome: "succeeding" };
  return { outcome, row: describeFailure(workflow, runs, since, lastSuccess) };
}

function renderTable(rows: readonly string[]): string {
  return [
    "| Repository | Workflow | Schedule (UTC unless named) | Last success | Newest run |",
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

Every scheduled workflow in a public ${OWNER} repository succeeds at least once in two cycles.

## Actual behavior

[This check](${runUrl}) found scheduled workflows with no successful scheduled run in two cycles, and in at least 24 hours:

${renderTable(rows)}

The daily check rewrites this list, and closes this issue once every workflow has recovered. A scheduled run that passes when it is re-run counts. A manual run does not. A workflow that is disabled on GitHub is left out.

## Severity

medium

## Severity justification

A scheduled job runs with nobody watching, so its work stays undone until someone acts on this list.
`;
}

function syncIssue(gh: GhApi, rows: readonly string[], { repository, runUrl }: AuditOptions) {
  const issues = `repos/${repository}/issues`;
  const pages = gh([
    "--paginate",
    "--slurp",
    `${issues}?state=all&creator=github-actions%5Bbot%5D&per_page=100`,
  ]) as { number: number; state: string; body: string | null; pull_request?: unknown }[][];
  const tracked = pages
    .flat()
    .filter((issue) => !issue.pull_request && issue.body?.startsWith(MARKER));
  const issue = tracked.find(({ state }) => state === "open") ?? tracked[0];
  if (rows.length === 0) {
    if (issue?.state !== "open") return;
    const target = `${issues}/${String(issue.number)}`;
    gh(["--method", "POST", `${target}/comments`], {
      body: `Every scheduled workflow has recovered: ${runUrl}`,
    });
    gh(["--method", "PATCH", target], { state: "closed", state_reason: "completed" });
    return;
  }
  const body = renderIssueBody(rows, runUrl);
  if (issue) {
    gh(["--method", "PATCH", `${issues}/${String(issue.number)}`], { state: "open", body });
  } else {
    gh(["--method", "POST", issues], {
      title: ISSUE_TITLE,
      type: "Bug",
      labels: ["recurring"],
      body,
    });
  }
}

export function auditScheduledWorkflows(gh: GhApi, options: AuditOptions): string {
  const scheduled = listPublicRepositories(gh).flatMap((name) => listScheduledWorkflows(gh, name));
  if (!scheduled.some(({ repository }) => `${OWNER}/${repository}` === options.repository)) {
    throw new Error(`no scheduled workflow found in ${options.repository}, so the read is broken`);
  }
  const rows: string[] = [];
  const outcomes = new Map<string, string[]>();
  for (const workflow of scheduled) {
    const name = `${workflow.repository}/${workflow.file}`;
    const state = workflow.registration?.state ?? "active";
    const { outcome, row } =
      state === "active"
        ? withContext(name, () => judgeWorkflow(gh, workflow, options.now))
        : { outcome: state };
    if (row) rows.push(row);
    outcomes.set(outcome, [...(outcomes.get(outcome) ?? []), name]);
  }
  syncIssue(gh, rows, options);
  const counts = [...outcomes].map(([outcome, names]) =>
    outcome === "succeeding"
      ? `- ${outcome}: ${String(names.length)}`
      : `- ${outcome}: ${String(names.length)} (${names.map(code).join(", ")})`,
  );
  return `## Scheduled workflows in public repositories\n\n${counts.join("\n")}\n${rows.length > 0 ? `\n${renderTable(rows)}\n` : ""}`;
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { GITHUB_REPOSITORY = "", GITHUB_RUN_ID = "", GITHUB_STEP_SUMMARY } = process.env;
  const summary = auditScheduledWorkflows(callGhApi, {
    repository: GITHUB_REPOSITORY,
    runUrl: `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
    now: new Date(),
  });
  process.stdout.write(summary);
  if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, summary, "utf8");
}
