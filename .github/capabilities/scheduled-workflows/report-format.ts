import { OWNER } from "../shared/github.ts";
import { heading, renderBugBody } from "../shared/issue-body.ts";
import type { ScheduleEntry } from "./cron-schedule.ts";

export interface ScheduledRun {
  id?: number;
  created_at: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}

export interface RegisteredWorkflow {
  id: number;
  path: string;
  state: string;
  updated_at: string;
}

export interface Triggers {
  schedule?: ScheduleEntry[];
  workflow_run?: { workflows: string[] };
}

export interface UnattendedWorkflow {
  repository: string;
  file: string;
  event: "schedule" | "workflow_run";
  triggers: Triggers;
  registration: RegisteredWorkflow | undefined;
}

export const MARKER = "<!-- melodic-software/standards maintenance-audit-scheduled-workflows -->";
export const PRIVATE_MARKER =
  "<!-- melodic-software/standards maintenance-audit-scheduled-workflows private -->";
export const CANCELLED_RUNS_THAT_FAIL = 2;
export const UPDATE_RUNS_THAT_FAIL = 2;
export const FOLLOW_UP_FAILED_RUNS = 3;
export const FOLLOW_UP_FAILED_SHARE = 0.2;

const FOLLOW_UP_RULE = `at least ${String(FOLLOW_UP_FAILED_RUNS)} failed runs and at least ${String(FOLLOW_UP_FAILED_SHARE * 100)}% of the runs that succeeded or failed, among the newest 100 finished runs of the last 7 days`;

const UPDATE_RULE = `The newest ${String(UPDATE_RUNS_THAT_FAIL)} runs of a Dependabot update job do not all fail.`;

const GOAL =
  "Every scheduled and follow-up job succeeds again. Such a job runs with nobody watching, so its work stays undone until someone acts on this issue.";

const LIMITS_SOURCE = `[the audit that sets these limits](https://github.com/${OWNER}/standards/blob/main/.github/capabilities/scheduled-workflows/report-format.ts)`;

export function code(text: string): string {
  return `\`${text.replaceAll(/[^\w ./*,:@-]/gu, "?")}\``;
}

export function day(value: string): string {
  return new Date(value).toISOString().slice(0, 10);
}

export function describeRun(run: ScheduledRun): string {
  return `[${code(run.conclusion ?? run.status)}](${run.html_url}) ${day(run.created_at)}`;
}

function describeStart({ event, triggers }: UnattendedWorkflow): string {
  return event === "schedule"
    ? (triggers.schedule ?? [])
        .map(({ cron, timezone }) => code([cron, timezone].join(" ").trim()))
        .join("<br>")
    : `after ${(triggers.workflow_run?.workflows ?? []).map(code).join(", ")}`;
}

export function describeFailure(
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

export function describeUpdateJob(
  repository: string,
  job: string,
  newestRun: ScheduledRun,
  lastSuccess: ScheduledRun | undefined,
): string {
  const cells = [
    code(repository),
    `[${code(job)}](<https://github.com/${OWNER}/${repository}/network/updates>)`,
    "by Dependabot",
    lastSuccess ? day(lastSuccess.created_at) : "not in 15 days",
    describeRun(newestRun),
  ];
  return `| ${cells.join(" | ")} |`;
}

export function renderTable(rows: readonly string[]): string {
  return [
    "| Repository | Workflow | Starts (UTC unless named) | Last success | Newest run |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

export function renderIssueBody(rows: readonly string[], runUrl: string): string {
  return renderBugBody(MARKER, {
    goal: GOAL,
    "acceptance-criteria": `- Every workflow and update job listed under ${heading("actual-behavior")} has recovered. Proof: the daily check no longer lists any, and closes this issue.`,
    "expected-behavior": `Every scheduled workflow in a public ${OWNER} repository succeeds at least once in two cycles. A follow-up workflow, which starts after another workflow (\`workflow_run\`), stays below this limit: ${FOLLOW_UP_RULE}. ${UPDATE_RULE} Source: ${LIMITS_SOURCE}.`,
    "actual-behavior": `[This check](${runUrl}) found scheduled workflows with no successful scheduled run in two cycles, and in at least 24 hours, follow-up workflows at or above their limit, or Dependabot update jobs that keep failing:

${renderTable(rows)}`,
    "steps-to-reproduce": `1. Open the newest run of each workflow listed under ${heading("actual-behavior")}.
2. If a workflow did not start, open its page and check its schedule.`,
    context: `The daily check rewrites the list, and closes this issue once every workflow has recovered. A scheduled run that passes when it is re-run counts. A manual run does not. A workflow that is disabled on GitHub is left out.`,
  });
}

export function renderPrivateIssueBody(rows: readonly string[], runUrl: string): string {
  return renderBugBody(PRIVATE_MARKER, {
    goal: GOAL,
    "acceptance-criteria": `- Every workflow and update job listed under ${heading("actual-behavior")} has recovered. Proof: the daily check no longer lists any, and closes this issue.`,
    constraints: `Fix: correct what made the run fail or run out of time, then re-run it or wait for the next scheduled run. Disabling the workflow, removing its schedule, ignoring the failed step or only raising \`timeout-minutes\` is not a fix.`,
    "expected-behavior": `The newest scheduled run of every workflow in this repository succeeds. A follow-up workflow, which starts after another workflow (\`workflow_run\`), stays below this limit: ${FOLLOW_UP_RULE}. ${UPDATE_RULE} Source: ${LIMITS_SOURCE}.`,
    "actual-behavior": `[This check](${runUrl}) found scheduled workflows whose newest scheduled run failed, or whose newest ${String(CANCELLED_RUNS_THAT_FAIL)} scheduled runs were cancelled. GitHub usually reports a job that ran out of time as cancelled. It also lists follow-up workflows at or above their limit, and Dependabot update jobs that keep failing:

${renderTable(rows)}`,
    "steps-to-reproduce": `Open the newest run of each workflow listed under ${heading("actual-behavior")}.`,
    context: `The daily check rewrites the list, and closes this issue once every workflow has recovered. A scheduled run that passes when it is re-run counts. A manual or skipped run does not.`,
  });
}
