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
  isCrossRepository: boolean;
  mergeable: string;
  commits: {
    nodes: {
      commit: { committedDate: string; status: { context: { state: string } | null } | null };
    }[];
  };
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

type Kind = "refused" | "lost" | "unchecked";

interface FoundReview extends Review {
  kind: Kind;
  target: string;
  reason: string;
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

interface Job {
  id: number;
  name: string;
  conclusion: string | null;
}

interface MergeState {
  mergeable: boolean | null;
  mergeable_state: string;
  user: { login: string };
}

interface Context {
  gh: GhApi;
  now: number;
  settings: Settings;
}

interface Candidate {
  pullRequest: PullRequest;
  runs: readonly Run[];
  verdict: Verdict | undefined;
}

interface Options {
  repository: string;
  runId: number;
  ignoreBefore: number | undefined;
  tried: ReadonlySet<string>;
  now: number;
}

const REVIEWER = "melodic-automation-lanes";
const DEPENDABOT = "dependabot[bot]";
const STATUS_JOB = "CI Status";
const REVIEW_STATUS = "Pull Request Review";
const OWN_WORKFLOW = "pr-review-rerun-refused.yml";
const VERDICT = /<!-- automation-review-pull-request:v1 sha=(\S+) outcome=(\S+)([^>]*)-->/u;
const RESET = / resets_at=(\S+)/u;
const ALARM = /^Rerun reviews at (\S+?)(?:, ignore refusals before (\S+))?$/u;
const PUBLIC_PULL_REQUESTS = `org:${OWNER} is:pr is:public`;
const SUBJECTS: Record<Kind, string> = {
  refused: "refused review",
  lost: "lost review",
  unchecked: "missing check run",
};
const WITHOUT_FAILURE: ReadonlySet<string | null> = new Set(["success", "skipped", "cancelled"]);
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
        isCrossRepository
        mergeable
        commits(last: 1) { nodes { commit { committedDate status { context(name: "${REVIEW_STATUS}") { state } } } } }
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

function readCheckRuns(gh: GhApi, { repository, headRefOid }: PullRequest): Run[] {
  const { workflow_runs: runs } = gh([
    `repos/${OWNER}/${repository.name}/actions/workflows/pr-require-checks.yml/runs?event=pull_request&head_sha=${headRefOid}&per_page=100`,
  ]) as { workflow_runs: Run[] };
  return runs.toSorted((left, right) => right.id - left.id);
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

const toWholeRun = ({ id }: Run) => `runs/${String(id)}`;

function readJobs(gh: GhApi, { repository }: PullRequest, run: Run): Job[] {
  const { jobs } = gh([
    `repos/${OWNER}/${repository.name}/actions/${toWholeRun(run)}/jobs?per_page=100`,
  ]) as { jobs: Job[] };
  return jobs;
}

function readTarget(gh: GhApi, pullRequest: PullRequest, run: Run): string {
  if (run.status !== "completed") return toWholeRun(run);
  const job = readJobs(gh, pullRequest, run).find(({ name }) => name === STATUS_JOB);
  if (job === undefined) throw new CannotStart(`the run has no job ${STATUS_JOB}`);
  return `jobs/${String(job.id)}`;
}

function toReview(
  { now, settings }: Context,
  { repository: { name: repository }, number }: PullRequest,
  run: Run,
): Review {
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
  return { repository, number, startedAt, runId: run.id, attempts: run.run_attempt };
}

function readRefusedReview(
  context: Context,
  { pullRequest, runs: [run], verdict }: Candidate,
): (FoundReview & RefusedReview) | undefined {
  if (verdict === undefined) return undefined;
  const { writtenAt: refusedAt, resetsAt } = verdict;
  if (run === undefined || hasFailed(run)) {
    throw new CannotStart("the newest run of PR Require Checks has not passed");
  }
  return {
    ...toReview(context, pullRequest, run),
    kind: "refused",
    target: readTarget(context.gh, pullRequest, run),
    reason: "the AI review was down",
    refusedAt,
    resetsAt,
  };
}

function readLostReview(
  context: Context,
  { pullRequest, runs: [run] }: Candidate,
): FoundReview | undefined {
  const { gh, now, settings } = context;
  if (run === undefined || hasFailed(run)) return undefined;
  const checksEndedAt = run.status === "completed" ? Date.parse(run.updated_at) : now;
  const lastReviewStartAt = checksEndedAt + settings.reviewMaxMs;
  const isLost =
    now <= lastReviewStartAt
      ? run.run_attempt > 1
      : hasLostReview(gh, pullRequest, run.run_started_at, lastReviewStartAt);
  if (!isLost) return undefined;
  return {
    ...toReview(context, pullRequest, run),
    kind: "lost",
    target: readTarget(gh, pullRequest, run),
    reason: "its review ended without a result",
    startedAt: checksEndedAt,
  };
}

const isSkipped = ({ conclusion }: Run) => conclusion === "skipped";

function wasCancelledBySkippedRun(
  gh: GhApi,
  pullRequest: PullRequest,
  runs: readonly Run[],
): boolean {
  const index = runs.findIndex((run) => !isSkipped(run));
  const run = runs[index];
  const next = runs[index - 1];
  if (run === undefined || next === undefined || !hasFailed(run)) return false;
  if (Date.parse(next.created_at) > Date.parse(run.updated_at)) return false;
  const jobs = readJobs(gh, pullRequest, run).filter(({ name }) => name !== STATUS_JOB);
  return (
    jobs.every(({ conclusion }) => WITHOUT_FAILURE.has(conclusion)) &&
    [run, ...jobs].some(({ conclusion }) => conclusion === "cancelled")
  );
}

const mayLackChecks = (
  { now, settings }: Context,
  { isCrossRepository, mergeable, commits }: PullRequest,
) =>
  !isCrossRepository &&
  mergeable !== "CONFLICTING" &&
  commits.nodes.every(
    ({ commit }) => now - Date.parse(commit.committedDate) >= settings.checksMissingAfterMs,
  );

function readUncheckedReview(
  context: Context,
  { pullRequest, runs }: Candidate,
): FoundReview | undefined {
  const { mergeable, mergeable_state, user } = context.gh([
    `repos/${OWNER}/${pullRequest.repository.name}/pulls/${String(pullRequest.number)}`,
  ]) as MergeState;
  if (mergeable === null) {
    throw new CannotStart(
      "GitHub does not know yet if it has a merge conflict. The next hourly run reads it again.",
    );
  }
  const waitsForRebase = user.login === DEPENDABOT && mergeable_state === "behind";
  if (!mergeable || waitsForRebase) return undefined;
  const [newest] = runs;
  if (newest === undefined) {
    throw new CannotStart(
      "GitHub created no run of PR Require Checks for its newest commit. Fix: push a commit, or close and reopen the pull request.",
    );
  }
  const cancelled = runs.find((run) => !isSkipped(run));
  if (runs.some(({ run_attempt }) => run_attempt > 1)) {
    throw new CannotStart(
      `PR Require Checks was started again once and ${cancelled ? "was cancelled" : "skipped every job"} again. Fix: push a commit, or convert the pull request to a draft and back.`,
    );
  }
  const run = cancelled ?? newest;
  return {
    ...toReview(context, pullRequest, run),
    kind: "unchecked",
    target: toWholeRun(run),
    reason: cancelled
      ? "a skipped run cancelled the PR Require Checks run of its newest commit"
      : "PR Require Checks skipped every job for its newest commit",
  };
}

const mayBeReviewed = ({ isDraft, labels }: PullRequest) =>
  !isDraft && !labels.nodes.some(({ name }) => HOLD_LABELS.has(name));

const isWithoutStatus = ({ commits }: PullRequest) =>
  commits.nodes.some(({ commit }) => !commit.status?.context);

const describe = (kind: Kind, repository: string, number: number, problem: string) =>
  `The ${SUBJECTS[kind]} of ${repository}#${String(number)} was not started again: ${problem.replaceAll(/\s+/gu, " ")}`;

const isRefused = (review: FoundReview): review is FoundReview & RefusedReview =>
  review.kind === "refused";

const readers: Record<Kind, (context: Context, candidate: Candidate) => FoundReview | undefined> = {
  refused: readRefusedReview,
  lost: readLostReview,
  unchecked: readUncheckedReview,
};

function readReviewKind(
  pullRequest: PullRequest,
  verdict: Verdict | undefined,
): Exclude<Kind, "unchecked"> | undefined {
  if (verdict?.outcome === "waiting") return "refused";
  return verdict === undefined && isWithoutStatus(pullRequest) ? "lost" : undefined;
}

function examine(
  context: Context,
  pullRequest: PullRequest,
): { kind: Kind; review?: FoundReview | undefined; error?: unknown } | undefined {
  const verdict = readVerdict(pullRequest);
  const reviewKind = readReviewKind(pullRequest, verdict);
  const mayBeUnchecked = mayLackChecks(context, pullRequest);
  if (reviewKind === undefined && !mayBeUnchecked) return undefined;
  let kind: Kind = reviewKind ?? "unchecked";
  try {
    const allRuns = readCheckRuns(context.gh, pullRequest);
    const isUnchecked =
      mayBeUnchecked &&
      (allRuns.every(isSkipped) || wasCancelledBySkippedRun(context.gh, pullRequest, allRuns));
    if (isUnchecked) kind = "unchecked";
    else if (reviewKind === undefined) return undefined;
    const runs = isUnchecked ? allRuns : allRuns.filter((run) => !isSkipped(run));
    return { kind, review: readers[kind](context, { pullRequest, runs, verdict }) };
  } catch (error) {
    return { kind, error };
  }
}

function findReviews(context: Context) {
  const found: FoundReview[] = [];
  const unstartable: Record<Kind, number> = { refused: 0, lost: 0, unchecked: 0 };
  const problems: string[] = [];
  const failures: string[] = [];
  const query = `${PUBLIC_PULL_REQUESTS} is:open sort:created-asc`;
  const open = searchPullRequests(context.gh, query, Number.POSITIVE_INFINITY);
  if (open.length === 0) throw new Error("The search found no open pull request at all.");
  for (const pullRequest of open.filter(mayBeReviewed)) {
    const result = examine(context, pullRequest);
    if (result?.review) found.push(result.review);
    if (result?.error === undefined) continue;
    const { kind, error } = result;
    unstartable[kind] += 1;
    const problem = error instanceof Error ? error.message : String(error);
    const list = error instanceof CannotStart ? problems : failures;
    list.push(describe(kind, pullRequest.repository.name, pullRequest.number, problem));
  }
  const repositories = new Set(open.map(({ repository }) => repository.name));
  const read = `Read ${String(open.length)} open pull requests in ${String(repositories.size)} repositories.`;
  const refused = found.filter(isRefused);
  const lost = found.filter(({ kind }) => kind === "lost");
  const unchecked = found.filter(({ kind }) => kind === "unchecked");
  return { refused, lost, unchecked, unstartable, problems, failures, read };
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
  const { refused, lost, unchecked, unstartable, problems, failures, read } = findReviews({
    gh,
    now,
    settings,
  });
  const plan = decideStarts<FoundReview>(
    {
      refused,
      lost,
      unchecked,
      resultTimes: refused.length === 0 ? [] : findResultTimes(gh),
      alarm:
        refused.length + lost.length + unchecked.length === 0 ? undefined : readAlarm(gh, options),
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
  const starts = plan.start.map(
    ({ repository, number, reason }) => `- ${repository}#${String(number)}: ${reason}.\n`,
  );
  const startList = starts.length === 0 ? "" : `\nStarts:\n\n${starts.join("")}`;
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
    summary: `${read} Refused reviews: ${count("refused", refused)} Lost reviews: ${count("lost", lost)} Missing check runs: ${count("unchecked", unchecked)}${nextCheck}\n${startList}`,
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
