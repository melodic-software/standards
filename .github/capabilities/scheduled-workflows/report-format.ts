import {
  type IssueBodyContract,
  loadIssueBodyContract,
  renderContractIssueBody,
  sectionHeading,
} from "#components/issue-body-contract/issue-body.mts";
import { type ContentState, stateText } from "#components/pr-convention-policy/states.mts";

import { OWNER } from "../shared/github.ts";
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

export type RepositoryVisibility = "public" | "private";

export interface ScheduledWorkflowIssueInput {
  readonly visibility: RepositoryVisibility;
  readonly rows: readonly string[];
  readonly runUrl: string;
  readonly contract?: IssueBodyContract;
  readonly states?: readonly ContentState[];
}

const SUMMARY =
  "The listed scheduled workflows, follow-up workflows, and Dependabot update jobs do not run cleanly. They run with nobody watching, so their work stays undone until someone acts on this list.";

const VERSION = "The default branch of each listed repository at the time of its newest run.";

const RECOVERY_CRITERION =
  "- Every listed scheduled workflow, follow-up workflow, and Dependabot update job runs cleanly again. Proof: the daily check rewrites this list and closes this issue once every listed workflow and Dependabot job has recovered.";

const FIX_CRITERION =
  "- Correct what made each listed workflow or Dependabot job fail or run out of time, then re-run it or wait for the next scheduled run.";

const COUNTING_CRITERION =
  "- A scheduled run that passes when it is re-run counts. A manual or skipped run does not.";

const NON_FIX_CRITERION =
  "- Disabling the workflow, removing its schedule, ignoring the failed step, or only raising `timeout-minutes` is not a fix.";

const LIMITS_SOURCE = `[the audit that sets these limits](https://github.com/${OWNER}/standards/blob/main/.github/capabilities/scheduled-workflows/report-format.ts)`;

const EXPECTED_BEHAVIOR_COMMON = `A follow-up workflow, which starts after another workflow (\`workflow_run\`), stays below this limit: ${FOLLOW_UP_RULE}. ${UPDATE_RULE} Source: ${LIMITS_SOURCE}.`;

interface VisibilityIssueCopy {
  readonly marker: string;
  readonly outOfScope?: string;
  readonly expectedScheduled: string;
  readonly actualSummary: string;
  readonly stepsToReproduce: (actualHeading: string) => string;
}

const VISIBILITY_COPY: Readonly<Record<RepositoryVisibility, VisibilityIssueCopy>> = {
  public: {
    marker: MARKER,
    outOfScope: "- A workflow that is disabled on GitHub.",
    expectedScheduled: `Every scheduled workflow in a public ${OWNER} repository succeeds at least once in two cycles.`,
    actualSummary:
      "scheduled workflows with no successful scheduled run in two cycles, and in at least 24 hours, follow-up workflows at or above their limit, or Dependabot update jobs that keep failing:",
    stepsToReproduce: (actualHeading) =>
      [
        `1. Open the newest run of each workflow listed under ${actualHeading}.`,
        "2. If a workflow did not start, open its page and check its schedule.",
      ].join("\n"),
  },
  private: {
    marker: PRIVATE_MARKER,
    expectedScheduled: "The newest scheduled run of every workflow in this repository succeeds.",
    actualSummary: `scheduled workflows whose newest scheduled run failed, or whose newest ${String(CANCELLED_RUNS_THAT_FAIL)} scheduled runs were cancelled. GitHub usually reports a job that ran out of time as cancelled. It also lists follow-up workflows at or above their limit, and Dependabot update jobs that keep failing:`,
    stepsToReproduce: (actualHeading) =>
      `Open the newest run of each workflow listed under ${actualHeading}.`,
  },
};

export function renderIssueBody({
  visibility,
  rows,
  runUrl,
  contract,
  states,
}: ScheduledWorkflowIssueInput): string {
  const resolvedContract = contract ?? loadIssueBodyContract();
  const actualHeading = sectionHeading("actual-behavior", resolvedContract);
  const copy = VISIBILITY_COPY[visibility];
  return renderContractIssueBody({
    type: "bug",
    marker: copy.marker,
    sections: {
      summary: SUMMARY,
      environment: { version: VERSION },
      reproduction: { steps: copy.stepsToReproduce(actualHeading) },
      "expected-behavior": `${copy.expectedScheduled} ${EXPECTED_BEHAVIOR_COMMON}`,
      "actual-behavior": `[This check](${runUrl}) found ${copy.actualSummary}\n\n${renderTable(rows)}`,
      "acceptance-criteria": [
        RECOVERY_CRITERION,
        FIX_CRITERION,
        COUNTING_CRITERION,
        NON_FIX_CRITERION,
      ].join("\n"),
      ...(copy.outOfScope === undefined ? {} : { "out-of-scope": copy.outOfScope }),
      diagnosis: { "root-cause": stateText("unknown", states) },
    },
    contract: resolvedContract,
  });
}
