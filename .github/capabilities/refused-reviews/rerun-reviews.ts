import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { callGhApi, failRun, type GhApi, OWNER, report } from "../shared/github.ts";
import { type Alarm, decideStarts, type RefusedReview } from "./decide-starts.ts";
import { type Settings, settings, type Timer } from "./settings.ts";

interface PullRequest {
  number: number;
  headRefOid: string;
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
    search: { nodes: PullRequest[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
  };
}

interface Verdict {
  outcome: string;
  resetsAt: number | undefined;
  writtenAt: number;
}

interface FoundReview extends RefusedReview {
  runId: number;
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
  now: number;
}

const REVIEWER = "melodic-automation-lanes";
const OWN_WORKFLOW = "pr-review-rerun-refused.yml";
const VERDICT = /<!-- automation-review-pull-request:v1 sha=(\S+) outcome=(\S+)([^>]*)-->/u;
const RESET = / resets_at=(\S+)/u;
const ALARM = /^Rerun reviews at (\S+?)(?:, ignore refusals before (\S+))?$/u;
const PUBLIC_PULL_REQUESTS = `org:${OWNER} is:pr is:public`;
const MAY_BE_REVIEWED = "is:open draft:false -label:do-not-merge -label:needs-human";
const SEARCH = `query($search: String!, $cursor: String) {
  search(type: ISSUE, query: $search, first: 100, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number
        headRefOid
        repository { name }
        comments(last: 100) { nodes { author { __typename login } body updatedAt } }
      }
    }
  }
}`;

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
    if (!search.pageInfo.hasNextPage) break;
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

function readRun(
  gh: GhApi,
  {
    repository,
    headRefOid,
    refusedAt,
  }: { repository: string; headRefOid: string; refusedAt: number },
  { reviewOnPushRepositories }: Settings,
): Run | undefined {
  const isReviewedOnPush = reviewOnPushRepositories.includes(repository);
  const workflow = isReviewedOnPush ? "on-pull-request-review.yml" : "pr-require-checks.yml";
  const { workflow_runs: runs } = gh([
    `repos/${OWNER}/${repository}/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${headRefOid}&per_page=100`,
  ]) as { workflow_runs: Run[] };
  if (isReviewedOnPush) {
    return runs.find(
      (run) =>
        run.conclusion !== "skipped" &&
        Date.parse(run.created_at) <= refusedAt &&
        Date.parse(run.updated_at) >= refusedAt,
    );
  }
  const newest = runs[0];
  return newest?.status === "completed" && newest.conclusion !== "success" ? undefined : newest;
}

function findRefusedReviews(gh: GhApi, now: number, settings: Settings): FoundReview[] {
  const query = `${PUBLIC_PULL_REQUESTS} ${MAY_BE_REVIEWED} sort:created-asc`;
  return searchPullRequests(gh, query, Number.POSITIVE_INFINITY).flatMap((pullRequest) => {
    const verdict = readVerdict(pullRequest);
    if (verdict?.outcome !== "waiting") return [];
    const repository = pullRequest.repository.name;
    const { writtenAt: refusedAt, resetsAt } = verdict;
    const run = readRun(
      gh,
      { repository, headRefOid: pullRequest.headRefOid, refusedAt },
      settings,
    );
    if (run === undefined) return [];
    const startedAt = Date.parse(run.run_started_at);
    if (run.status !== "completed" && now - startedAt >= settings.reviewMaxMs) return [];
    return [
      {
        repository,
        number: pullRequest.number,
        refusedAt,
        resetsAt,
        startedAt,
        attempts: run.run_attempt,
        runId: run.id,
      },
    ];
  });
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
  { until, ignoreBefore, timer }: Alarm & { timer: Timer },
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
    },
  });
}

function findTarget(gh: GhApi, { repository, runId }: FoundReview, settings: Settings): string {
  if (settings.reviewOnPushRepositories.includes(repository)) return `runs/${String(runId)}`;
  const { jobs } = gh([
    `repos/${OWNER}/${repository}/actions/runs/${String(runId)}/jobs?per_page=100`,
  ]) as { jobs: { id: number; name: string }[] };
  const job = jobs.find(({ name }) => name === "CI Status");
  if (job === undefined) throw new Error(`Run ${String(runId)} has no job CI Status.`);
  return `jobs/${String(job.id)}`;
}

export function rerunReviews(gh: GhApi, options: Options, settings: Settings) {
  const { now, ignoreBefore } = options;
  const refused = findRefusedReviews(gh, now, settings);
  const plan = decideStarts(
    {
      refused,
      resultTimes: refused.length === 0 ? [] : findResultTimes(gh),
      alarm: refused.length === 0 ? undefined : readAlarm(gh, options),
      ignoreBefore,
      now,
    },
    settings,
  );
  const starts = plan.start.map((review) => ({
    repository: review.repository,
    number: review.number,
    target: findTarget(gh, review, settings),
  }));
  if (plan.alarm) setAlarm(gh, options.repository, plan.alarm);
  const nextCheck = plan.alarm ? ` Next check: ${formatTime(plan.alarm.until)}.` : "";
  return {
    starts,
    summary: `Refused reviews: ${String(refused.length)}, of them ${String(plan.running.length)} running and ${String(starts.length)} to start.${nextCheck}\n`,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { GITHUB_OUTPUT, GITHUB_REPOSITORY, GITHUB_RUN_ID, IGNORE_BEFORE, START_NOW } = process.env;
  const now = Date.now();
  try {
    const { starts, summary } = rerunReviews(
      callGhApi,
      {
        repository: GITHUB_REPOSITORY ?? "",
        runId: Number(GITHUB_RUN_ID),
        ignoreBefore: START_NOW === "true" ? now : parseTime(IGNORE_BEFORE),
        now,
      },
      settings,
    );
    report(summary);
    fs.appendFileSync(GITHUB_OUTPUT ?? "", `starts=${JSON.stringify(starts)}\n`, "utf8");
  } catch (error) {
    failRun(String(error));
  }
}
