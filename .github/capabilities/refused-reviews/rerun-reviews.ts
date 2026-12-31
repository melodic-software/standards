import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { callGhApi, failRun, type GhApi, OWNER, report } from "../shared/github.ts";
import { type Alarm, decideStarts, type NextAlarm, type RefusedReview } from "./decide-starts.ts";
import { type Settings, settings } from "./settings.ts";

interface PullRequest {
  number: number;
  headRefOid: string;
  isDraft: boolean;
  labels: { nodes: { name: string }[] };
  repository: { name: string };
  comments: {
    nodes: {
      author: { __typename: string; login: string } | null;
      body: string;
      updatedAt: string;
    }[];
  };
}

interface SearchPage {
  data: {
    search: {
      issueCount: number;
      nodes: PullRequest[];
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
    };
  };
}

interface Verdict {
  outcome: string;
  resetsAt: number | undefined;
  writtenAt: number;
}

interface FoundReview extends RefusedReview {
  target: string;
}

interface Run {
  id: number;
  status: string;
  conclusion: string | null;
  display_title: string;
  created_at: string;
  updated_at: string;
  run_started_at: string;
  run_attempt: number;
}

interface Options {
  repository: string;
  runId: number;
  ignoreBefore: number | undefined;
  tried: ReadonlySet<string>;
  now: number;
}

const REVIEWER = "melodic-automation-lanes";
const OWN_WORKFLOW = "pr-review-rerun-refused.yml";
const VERDICT = /<!-- automation-review-pull-request:v1 sha=(\S+) outcome=(\S+)([^>]*)-->/u;
const RESET = / resets_at=(\S+)/u;
const ALARM = /^Rerun reviews at (\S+?)(?:, ignore refusals before (\S+))?$/u;
const PUBLIC_PULL_REQUESTS = `org:${OWNER} is:pr is:public`;
const HOLD_LABELS = new Set(["do-not-merge", "needs-human"]);
const SEARCH = `query($search: String!, $cursor: String) {
  search(type: ISSUE, query: $search, first: 100, after: $cursor) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number
        headRefOid
        isDraft
        labels(first: 100) { nodes { name } }
        repository { name }
        comments(last: 100) { nodes { author { __typename login } body updatedAt } }
      }
    }
  }
}`;

class CannotStart extends Error {}

const formatTime = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

function parseTime(text: string | undefined): number | undefined {
  const ms = Date.parse(text ?? "");
  return Number.isNaN(ms) ? undefined : ms;
}

function searchPullRequests(gh: GhApi, query: string, maxPages: number): PullRequest[] {
  const found: PullRequest[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const { search }: SearchPage["data"] = (
      gh([
        "graphql",
        ...["-f", `query=${SEARCH}`],
        ...["-f", `search=${query}`],
        ...(cursor === null ? [] : ["-f", `cursor=${cursor}`]),
      ]) as SearchPage
    ).data;
    found.push(...search.nodes);
    cursor = search.pageInfo.endCursor;
    if (search.pageInfo.hasNextPage) continue;
    if (found.length < search.issueCount) {
      throw new Error(
        `The search counts ${String(search.issueCount)} pull requests, but returned only ${String(found.length)}.`,
      );
    }
    break;
  }
  return found;
}

function readVerdict({ headRefOid, comments }: PullRequest): Verdict | undefined {
  return comments.nodes
    .filter(({ author }) => author?.__typename === "Bot" && author.login === REVIEWER)
    .flatMap(({ body, updatedAt }) => {
      const [, sha, outcome = "", rest = ""] = VERDICT.exec(body) ?? [];
      return sha === headRefOid
        ? [
            {
              outcome,
              resetsAt: parseTime(RESET.exec(rest)?.[1]),
              writtenAt: Date.parse(updatedAt),
            },
          ]
        : [];
    })
    .at(-1);
}

function listRuns(gh: GhApi, repository: string, workflow: string, filter: string): Run[] {
  const { workflow_runs: runs } = gh([
    `repos/${OWNER}/${repository}/actions/workflows/${workflow}/runs?${filter}&per_page=100`,
  ]) as { workflow_runs: Run[] };
  return runs;
}

function readCheckRun(gh: GhApi, repository: string, headSha: string): Run {
  const [newest] = listRuns(
    gh,
    repository,
    "pr-require-checks.yml",
    `event=pull_request&head_sha=${headSha}`,
  );
  if (newest === undefined || (newest.status === "completed" && newest.conclusion !== "success")) {
    throw new CannotStart("the newest run of PR Require Checks has not passed");
  }
  return newest;
}

function readReviewRun(gh: GhApi, repository: string, headSha: string, refusedAt: number): Run {
  const listRefused = (filter: string) =>
    listRuns(gh, repository, "on-pull-request-review.yml", filter).filter(
      (run) =>
        run.conclusion !== "skipped" &&
        Date.parse(run.created_at) <= refusedAt &&
        Date.parse(run.updated_at) >= refusedAt,
    );
  const [pushed] = listRefused(`event=pull_request&head_sha=${headSha}`);
  if (pushed) return pushed;
  const followed = listRefused("event=workflow_run").find((run) =>
    run.display_title.includes(headSha),
  );
  if (followed) return followed;
  const [byHand, ...others] = listRefused("event=workflow_dispatch");
  if (byHand === undefined) throw new CannotStart("the run that was refused was not found");
  if (others.length > 0)
    throw new CannotStart("several runs by hand could be the one that was refused");
  return byHand;
}

function readTarget(gh: GhApi, repository: string, runId: number): string {
  const { jobs } = gh([
    `repos/${OWNER}/${repository}/actions/runs/${String(runId)}/jobs?per_page=100`,
  ]) as { jobs: { id: number; name: string }[] };
  const job = jobs.find(({ name }) => name === "CI Status");
  if (job === undefined) throw new CannotStart("the run has no job CI Status");
  return `jobs/${String(job.id)}`;
}

function readRefusedReview(
  gh: GhApi,
  { repository: { name: repository }, number, headRefOid }: PullRequest,
  { writtenAt: refusedAt, resetsAt }: Verdict,
  now: number,
  settings: Settings,
): FoundReview {
  const isReviewedOnPush = settings.reviewOnPushRepositories.includes(repository);
  const run = isReviewedOnPush
    ? readReviewRun(gh, repository, headRefOid, refusedAt)
    : readCheckRun(gh, repository, headRefOid);
  const startedAt = Date.parse(run.run_started_at);
  if (run.status !== "completed" && now - startedAt >= settings.reviewMaxMs) {
    throw new CannotStart("its run does not end");
  }
  if (run.run_attempt >= settings.maxAttempts) {
    throw new CannotStart(`it had ${String(run.run_attempt)} attempts`);
  }
  if (now - Date.parse(run.created_at) >= settings.maxRunAgeMs) {
    throw new CannotStart("its run is too old to run again");
  }
  return {
    repository,
    number,
    refusedAt,
    resetsAt,
    startedAt,
    runId: run.id,
    attempts: run.run_attempt,
    target: isReviewedOnPush ? `runs/${String(run.id)}` : readTarget(gh, repository, run.id),
  };
}

const mayBeReviewed = ({ isDraft, labels }: PullRequest) =>
  !isDraft && !labels.nodes.some(({ name }) => HOLD_LABELS.has(name));

const describe = (repository: string, number: number, problem: string) =>
  `The refused review of ${repository}#${String(number)} was not started again: ${problem.replaceAll(/\s+/gu, " ")}`;

function findRefusedReviews(gh: GhApi, now: number, settings: Settings) {
  const refused: FoundReview[] = [];
  const problems: string[] = [];
  const failures: string[] = [];
  const query = `${PUBLIC_PULL_REQUESTS} is:open sort:created-asc`;
  const open = searchPullRequests(gh, query, Number.POSITIVE_INFINITY);
  if (open.length === 0) throw new Error("The search found no open pull request at all.");
  for (const pullRequest of open.filter(mayBeReviewed)) {
    const verdict = readVerdict(pullRequest);
    if (verdict?.outcome !== "waiting") continue;
    try {
      refused.push(readRefusedReview(gh, pullRequest, verdict, now, settings));
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      const list = error instanceof CannotStart ? problems : failures;
      list.push(describe(pullRequest.repository.name, pullRequest.number, problem));
    }
  }
  const repositories = new Set(open.map(({ repository }) => repository.name));
  const read = `Read ${String(open.length)} open pull requests in ${String(repositories.size)} repositories.`;
  return { refused, problems, failures, read };
}

function findResultTimes(gh: GhApi): number[] {
  return searchPullRequests(gh, `${PUBLIC_PULL_REQUESTS} sort:updated-desc`, 1)
    .map(readVerdict)
    .flatMap((verdict) => (verdict && verdict.outcome !== "waiting" ? [verdict.writtenAt] : []));
}

function readAlarm(gh: GhApi, { repository, runId }: Options): Alarm | undefined {
  const { workflow_runs: runs } = gh([
    `repos/${repository}/actions/workflows/${OWN_WORKFLOW}/runs?event=workflow_dispatch&per_page=100`,
  ]) as { workflow_runs: Run[] };
  for (const run of runs) {
    const [, until, ignoreBefore] = ALARM.exec(run.display_title) ?? [];
    if (run.status !== "completed" && run.id !== runId && until !== undefined) {
      return { until: Date.parse(until), ignoreBefore: parseTime(ignoreBefore) };
    }
  }
  return undefined;
}

function setAlarm(
  gh: GhApi,
  repository: string,
  { until, ignoreBefore, timer, tried }: NextAlarm,
): void {
  const { protection_rules: rules } = gh([
    `repos/${repository}/environments/${timer.environment}`,
  ]) as { protection_rules: { type: string; wait_timer?: number }[] };
  const minutes = rules.find(({ type }) => type === "wait_timer")?.wait_timer ?? 0;
  if (minutes !== timer.minutes) {
    throw new Error(
      `The environment ${timer.environment} waits ${String(minutes)} minutes, but settings.json says ${String(timer.minutes)}. Fix: correct its wait timer.`,
    );
  }
  gh(["--method", "POST", `repos/${repository}/actions/workflows/${OWN_WORKFLOW}/dispatches`], {
    ref: "main",
    return_run_details: true,
    inputs: {
      timer: timer.environment,
      until: formatTime(until),
      "ignore-before": ignoreBefore === undefined ? "" : formatTime(ignoreBefore),
      tried: tried.join(","),
    },
  });
}

export function rerunReviews(gh: GhApi, options: Options, settings: Settings) {
  const { now, ignoreBefore, tried } = options;
  const { refused, problems, failures, read } = findRefusedReviews(gh, now, settings);
  const plan = decideStarts(
    {
      refused,
      resultTimes: refused.length === 0 ? [] : findResultTimes(gh),
      alarm: refused.length === 0 ? undefined : readAlarm(gh, options),
      ignoreBefore,
      tried,
      now,
    },
    settings,
  );
  if (plan.alarm) setAlarm(gh, options.repository, plan.alarm);
  const nextCheck = plan.alarm ? ` Next check: ${formatTime(plan.alarm.until)}.` : "";
  return {
    starts: plan.start.map(({ repository, number, runId, attempts, target }) => ({
      repository,
      number,
      run: runId,
      attempt: attempts,
      target,
    })),
    problems: [
      ...problems,
      ...plan.notStarted.map(({ repository, number }) =>
        describe(
          repository,
          number,
          "the last start had no effect. The next hourly run tries it again.",
        ),
      ),
    ],
    failures,
    summary: `${read} Refused reviews: ${String(refused.length + problems.length + failures.length)}, of them ${String(plan.running.length)} running and ${String(plan.start.length)} to start.${nextCheck}\n`,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { GITHUB_OUTPUT, GITHUB_REPOSITORY, GITHUB_RUN_ID, IGNORE_BEFORE, START_NOW, TRIED } =
    process.env;
  const now = Date.now();
  try {
    const { starts, problems, failures, summary } = rerunReviews(
      callGhApi,
      {
        repository: GITHUB_REPOSITORY ?? "",
        runId: Number(GITHUB_RUN_ID),
        ignoreBefore: START_NOW === "true" ? now : parseTime(IGNORE_BEFORE),
        tried: new Set(TRIED?.split(",")),
        now,
      },
      settings,
    );
    for (const problem of problems) process.stdout.write(`::warning::${problem}\n`);
    report(summary);
    fs.appendFileSync(GITHUB_OUTPUT ?? "", `starts=${JSON.stringify(starts)}\n`, "utf8");
    for (const failure of failures) failRun(failure);
  } catch (error) {
    failRun(String(error));
  }
}
