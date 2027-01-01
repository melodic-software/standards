import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { callGhApi, failRun, type GhApi, OWNER, report } from "../shared/github.ts";
import {
  type Alarm,
  decideStarts,
  type NextAlarm,
  type RefusedReview,
  type Review,
} from "./decide-starts.ts";
import { type Settings, settings } from "./settings.ts";

interface Author {
  __typename: string;
  login: string;
}

interface PullRequest {
  number: number;
  headRefOid: string;
  isDraft: boolean;
  commits: { nodes: { commit: { status: { context: { state: string } | null } | null } }[] };
  labels: { nodes: { name: string }[] };
  repository: { name: string };
  comments: { nodes: { author: Author | null; body: string; updatedAt: string }[] };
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

type Kind = "refused" | "lost";

interface FoundReview extends Review {
  kind: Kind;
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
const REVIEW_STATUS = "Pull Request Review";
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
        commits(last: 1) { nodes { commit { status { context(name: "${REVIEW_STATUS}") { state } } } } }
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

function readNewestCheckRun(gh: GhApi, repository: string, headSha: string): Run | undefined {
  const { workflow_runs: runs } = gh([
    `repos/${OWNER}/${repository}/actions/workflows/pr-require-checks.yml/runs?event=pull_request&head_sha=${headSha}&per_page=100`,
  ]) as { workflow_runs: Run[] };
  return runs[0];
}

const hasFailed = ({ status, conclusion }: Run) =>
  status === "completed" && conclusion !== "success";

function hasLostReview(
  gh: GhApi,
  { repository, headRefOid }: PullRequest,
  checksStartedAt: string,
  lastStartAt: number,
): boolean {
  const created = `${checksStartedAt}..${new Date(lastStartAt).toISOString()}`;
  const { workflow_runs: runs } = gh([
    `repos/${OWNER}/${repository.name}/actions/workflows/on-pull-request-review.yml/runs?event=workflow_run&created=${created}&per_page=100`,
  ]) as { workflow_runs: Run[] };
  const newest = runs.find(
    (run) => run.display_title.includes(headRefOid) && run.conclusion !== "skipped",
  );
  return newest !== undefined && hasFailed(newest);
}

function readTarget(gh: GhApi, repository: string, runId: number): string {
  const { jobs } = gh([
    `repos/${OWNER}/${repository}/actions/runs/${String(runId)}/jobs?per_page=100`,
  ]) as { jobs: { id: number; name: string }[] };
  const job = jobs.find(({ name }) => name === "CI Status");
  if (job === undefined) throw new CannotStart("the run has no job CI Status");
  return `jobs/${String(job.id)}`;
}

function toReview(
  gh: GhApi,
  { repository: { name: repository }, number }: PullRequest,
  run: Run,
  now: number,
  settings: Settings,
): Omit<FoundReview, "kind"> {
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
    startedAt,
    runId: run.id,
    attempts: run.run_attempt,
    target: readTarget(gh, repository, run.id),
  };
}

function readRefusedReview(
  gh: GhApi,
  pullRequest: PullRequest,
  { writtenAt: refusedAt, resetsAt }: Verdict,
  now: number,
  settings: Settings,
): FoundReview & RefusedReview {
  const run = readNewestCheckRun(gh, pullRequest.repository.name, pullRequest.headRefOid);
  if (run === undefined || hasFailed(run)) {
    throw new CannotStart("the newest run of PR Require Checks has not passed");
  }
  return { ...toReview(gh, pullRequest, run, now, settings), kind: "refused", refusedAt, resetsAt };
}

function readLostReview(
  gh: GhApi,
  pullRequest: PullRequest,
  now: number,
  settings: Settings,
): FoundReview | undefined {
  const run = readNewestCheckRun(gh, pullRequest.repository.name, pullRequest.headRefOid);
  if (run === undefined || hasFailed(run)) return undefined;
  const checksEndedAt = run.status === "completed" ? Date.parse(run.updated_at) : now;
  const lastReviewStartAt = checksEndedAt + settings.reviewMaxMs;
  const isLost =
    now <= lastReviewStartAt
      ? run.run_attempt > 1
      : hasLostReview(gh, pullRequest, run.run_started_at, lastReviewStartAt);
  if (!isLost) return undefined;
  return {
    ...toReview(gh, pullRequest, run, now, settings),
    kind: "lost",
    startedAt: checksEndedAt,
  };
}

const mayBeReviewed = ({ isDraft, labels }: PullRequest) =>
  !isDraft && !labels.nodes.some(({ name }) => HOLD_LABELS.has(name));

const isWithoutStatus = ({ commits }: PullRequest) =>
  commits.nodes.some(({ commit }) => !commit.status?.context);

const describe = (kind: Kind, repository: string, number: number, problem: string) =>
  `The ${kind} review of ${repository}#${String(number)} was not started again: ${problem.replaceAll(/\s+/gu, " ")}`;

function readReview(
  gh: GhApi,
  pullRequest: PullRequest,
  verdict: Verdict | undefined,
  now: number,
  settings: Settings,
): FoundReview | (FoundReview & RefusedReview) | undefined {
  if (verdict?.outcome === "waiting") {
    return readRefusedReview(gh, pullRequest, verdict, now, settings);
  }
  if (verdict === undefined && isWithoutStatus(pullRequest)) {
    return readLostReview(gh, pullRequest, now, settings);
  }
  return undefined;
}

const isRefused = (review: FoundReview): review is FoundReview & RefusedReview =>
  review.kind === "refused";

function findReviews(gh: GhApi, now: number, settings: Settings) {
  const found: FoundReview[] = [];
  const unstartable: Record<Kind, number> = { refused: 0, lost: 0 };
  const problems: string[] = [];
  const failures: string[] = [];
  const query = `${PUBLIC_PULL_REQUESTS} is:open sort:created-asc`;
  const open = searchPullRequests(gh, query, Number.POSITIVE_INFINITY);
  if (open.length === 0) throw new Error("The search found no open pull request at all.");
  for (const pullRequest of open.filter(mayBeReviewed)) {
    const verdict = readVerdict(pullRequest);
    try {
      const review = readReview(gh, pullRequest, verdict, now, settings);
      if (review) found.push(review);
    } catch (error) {
      const kind = verdict === undefined ? "lost" : "refused";
      unstartable[kind] += 1;
      const problem = error instanceof Error ? error.message : String(error);
      const list = error instanceof CannotStart ? problems : failures;
      list.push(describe(kind, pullRequest.repository.name, pullRequest.number, problem));
    }
  }
  const repositories = new Set(open.map(({ repository }) => repository.name));
  const read = `Read ${String(open.length)} open pull requests in ${String(repositories.size)} repositories.`;
  const refused = found.filter(isRefused);
  const lost = found.filter((review) => !isRefused(review));
  return { refused, lost, unstartable, problems, failures, read };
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
  const { refused, lost, unstartable, problems, failures, read } = findReviews(gh, now, settings);
  const plan = decideStarts<FoundReview>(
    {
      refused,
      lost,
      resultTimes: refused.length === 0 ? [] : findResultTimes(gh),
      alarm: refused.length + lost.length === 0 ? undefined : readAlarm(gh, options),
      ignoreBefore,
      tried,
      now,
    },
    settings,
  );
  if (plan.alarm) setAlarm(gh, options.repository, plan.alarm);
  const count = (kind: Kind, found: readonly FoundReview[]) => {
    const countIn = (reviews: readonly FoundReview[]) =>
      String(reviews.filter((review) => review.kind === kind).length);
    return `${String(found.length + unstartable[kind])}, of them ${countIn(plan.running)} running and ${countIn(plan.start)} to start.`;
  };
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
      ...plan.notStarted.map(({ kind, repository, number }) =>
        describe(
          kind,
          repository,
          number,
          "the last start had no effect. The next hourly run tries it again.",
        ),
      ),
    ],
    failures,
    summary: `${read} Refused reviews: ${count("refused", refused)} Lost reviews: ${count("lost", lost)}${nextCheck}\n`,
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
