import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import type { GhApi } from "../shared/github.ts";
import { rerunReviews } from "./rerun-reviews.ts";
import { settings } from "./settings.ts";

const HOUR = 60 * 60_000;
const NOW = Date.parse("2026-12-06T15:00:00Z");
const HEAD = "a".repeat(40);
const PAGE_SIZE = 2;

interface FakePullRequest {
  repository: string;
  number: number;
  outcome?: string;
  sha?: string;
  reset?: string;
  type?: string;
  runs?: object[];
  reviews?: object[];
  jobs?: object[];
  status?: string | null;
  isDraft?: boolean;
  label?: string;
  committedAt?: string;
  isCrossRepository?: boolean;
  mergeable?: string;
  merge?: object;
}

const run = (rest: object = {}) => ({
  id: 7,
  status: "completed",
  conclusion: "success",
  display_title: "",
  created_at: "2026-12-06T13:00:00Z",
  updated_at: "2026-12-06T14:30:00Z",
  run_started_at: "2026-12-06T13:00:00Z",
  run_attempt: 1,
  ...rest,
});

const toNode = (pullRequest: FakePullRequest) => {
  const { repository, number, type, sha, outcome, reset, isDraft = false, label } = pullRequest;
  const { status = "PENDING", committedAt = "2026-12-06T12:59:00Z" } = pullRequest;
  const { isCrossRepository = false, mergeable = "MERGEABLE" } = pullRequest;
  return {
    number,
    headRefOid: HEAD,
    isDraft,
    isCrossRepository,
    mergeable,
    commits: {
      nodes: [
        {
          commit: {
            committedDate: committedAt,
            status: status === null ? null : { context: { state: status } },
          },
        },
      ],
    },
    labels: { nodes: label === undefined ? [] : [{ name: "bug" }, { name: label }] },
    repository: { name: repository },
    comments: {
      nodes: [
        {
          author: { __typename: type ?? "Bot", login: "melodic-automation-lanes" },
          updatedAt: "2026-12-06T14:00:00Z",
          body: `<!-- automation-review-pull-request -->\n<!-- automation-review-pull-request:v1 sha=${sha ?? HEAD} outcome=${outcome ?? "waiting"} code=waiting resets_at=${reset ?? "2026-12-06T14:59:00Z"} release=none -->`,
        },
        { author: null, updatedAt: "2026-12-06T14:01:00Z", body: "" },
      ],
    },
  };
};

function searchPage(pullRequests: FakePullRequest[], args: readonly string[]) {
  const cursor = args.find((arg) => arg.startsWith("cursor="))?.slice("cursor=".length);
  const first = Number(cursor ?? 0);
  const next = first + PAGE_SIZE;
  const pageInfo = { hasNextPage: next < pullRequests.length, endCursor: String(next) };
  const nodes = pullRequests.slice(first, next).map(toNode);
  return { data: { search: { issueCount: pullRequests.length, nodes, pageInfo } } };
}

function createGitHub(pullRequests: FakePullRequest[], alarms: object[] = [], minutes?: number) {
  const calls: { path: string; body: unknown }[] = [];
  const routes: [RegExp, (path: string) => unknown][] = [
    [
      /\/environments\//u,
      (path) => ({
        protection_rules: [
          { type: "wait_timer", wait_timer: minutes ?? Number(path.split("-").at(-1)) },
        ],
      }),
    ],
    [/\/pr-review-rerun-refused\.yml\/runs\?/u, () => ({ workflow_runs: alarms })],
    [
      /\/on-pull-request-review\.yml\/runs\?/u,
      (path) => ({
        workflow_runs:
          pullRequests.find(({ repository }) => path.includes(`/${repository}/`))?.reviews ?? [],
      }),
    ],
    [
      /\/pulls\/\d+$/u,
      (path) => ({
        mergeable: true,
        mergeable_state: "blocked",
        user: { login: "someone" },
        ...pullRequests.find(({ repository }) => path.includes(`/${repository}/`))?.merge,
      }),
    ],
    [
      /\/jobs\?/u,
      (path) => ({
        jobs: pullRequests.find(({ repository }) => path.includes(`/${repository}/`))?.jobs ?? [
          { id: 1, name: "CI" },
          { id: 2, name: "CI Status" },
        ],
      }),
    ],
    [
      /\/runs\?/u,
      (path) => ({
        workflow_runs: pullRequests.find(({ repository }) => path.includes(`/${repository}/`))
          ?.runs ?? [run()],
      }),
    ],
  ];
  const gh: GhApi = (args, body) => {
    const path = args.at(-1) ?? "";
    calls.push({ path, body });
    if (args[0] === "graphql") return searchPage(pullRequests, args);
    return routes.find(([pattern]) => pattern.test(path))?.[1](path) ?? {};
  };
  return { gh, calls };
}

const rerun = (gh: GhApi, now = NOW) =>
  rerunReviews(
    gh,
    {
      repository: "melodic-software/standards",
      runId: 99,
      ignoreBefore: undefined,
      tried: new Set(),
      now,
    },
    settings,
  );

test("only a refused review of the newest commit, written by the reviewer, counts", () => {
  const { gh } = createGitHub([
    { repository: "one", number: 1 },
    { repository: "two", number: 2, sha: "b".repeat(40) },
    { repository: "three", number: 3, type: "User" },
    { repository: "four", number: 4, outcome: "pass" },
    { repository: "five", number: 5, runs: [run({ conclusion: "failure" }), run()] },
    { repository: "six", number: 6, isDraft: true },
    { repository: "seven", number: 7, label: "needs-human" },
    { repository: "eight", number: 8, label: "do-not-merge" },
  ]);
  assert.deepEqual(rerun(gh).starts, [
    { repository: "one", number: 1, run: 7, attempt: 1, target: "jobs/2" },
  ]);
});

const ENDED_LONG_AGO = run({ updated_at: "2026-12-06T13:59:59Z" });

const FAILED_REVIEW = run({ id: 8, conclusion: "failure", display_title: `PR review ${HEAD}` });

const lostReview = (repository: string, rest: Partial<FakePullRequest> = {}): FakePullRequest => ({
  repository,
  number: 1,
  sha: "b".repeat(40),
  status: null,
  runs: [ENDED_LONG_AGO],
  reviews: [FAILED_REVIEW],
  ...rest,
});

test("a lost review is started, and the search itself reads the review status", () => {
  const { gh, calls } = createGitHub([
    lostReview("lost"),
    lostReview("reviewed", { status: "SUCCESS" }),
  ]);
  const queries: string[] = [];
  const { starts, problems, failures, summary } = rerun((args, body) => {
    if (args[0] === "graphql") queries.push(args.join(" "));
    return gh(args, body);
  });
  assert.deepEqual(starts, [
    { repository: "lost", number: 1, run: 7, attempt: 1, target: "jobs/2" },
  ]);
  assert.deepEqual([problems, failures], [[], []]);
  assert.match(
    summary,
    /Refused reviews: 0, of them 0 running and 0 to start\. Lost reviews: 1, of them 0 running and 1 to start\. Missing check runs: 0, of them 0 running and 0 to start\. Next check: /u,
  );
  assert.equal(queries.length, 1);
  assert.match(queries[0] ?? "", /status \{ context\(name: "Pull Request Review"\)/u);
  const readsReviews = ({ path }: { path: string }) =>
    path.includes("/on-pull-request-review.yml/");
  assert.ok(calls.filter(readsReviews).every(({ path }) => !path.includes("/reviewed/")));
});

test("a started lost review is not started again while it may still run", () => {
  const again = (rest: object) => {
    const runs = [run({ run_attempt: 2, run_started_at: "2026-12-06T14:50:00Z", ...rest })];
    const { starts, problems, summary } = rerun(createGitHub([lostReview("lost", { runs })]).gh);
    assert.deepEqual(problems, []);
    return { starts: starts.length, isRunning: summary.includes("Lost reviews: 1, of them 1 run") };
  };
  const running = { starts: 0, isRunning: true };
  assert.deepEqual(again({ status: "in_progress", conclusion: null }), running);
  assert.deepEqual(again({ updated_at: "2026-12-06T14:51:00Z" }), running);
  assert.deepEqual(again({ updated_at: "2026-12-06T13:59:59Z" }), { starts: 1, isRunning: false });
});

test("a pull request whose review is not lost is left alone", () => {
  const inProgress = run({ status: "in_progress", conclusion: null });
  const failed = run({ conclusion: "failure", updated_at: "2026-12-06T13:10:00Z" });
  const notLost: Record<string, Partial<FakePullRequest>> = {
    "checks running": { runs: [inProgress] },
    "checks ended an hour ago": { runs: [run({ updated_at: "2026-12-06T14:00:00Z" })] },
    "checks failed": { runs: [failed, ENDED_LONG_AGO] },
    "repeated checks failed": { runs: [{ ...failed, run_attempt: 2 }] },
    draft: { isDraft: true },
    "needs-human": { label: "needs-human" },
    "do-not-merge": { label: "do-not-merge" },
    "review never ran": { reviews: [] },
    "review skipped": { reviews: [{ ...FAILED_REVIEW, conclusion: "skipped" }] },
    "review succeeded without a verdict": {
      reviews: [{ ...FAILED_REVIEW, conclusion: "success" }, FAILED_REVIEW],
    },
    "review runs again": {
      reviews: [{ ...FAILED_REVIEW, status: "in_progress", conclusion: null }, FAILED_REVIEW],
    },
    "review of another commit failed": {
      reviews: [{ ...FAILED_REVIEW, display_title: `PR review ${"b".repeat(40)}` }],
    },
    verdict: { sha: HEAD, outcome: "pass" },
    ...Object.fromEntries(
      ["EXPECTED", "ERROR", "FAILURE", "PENDING", "SUCCESS"].map((status) => [status, { status }]),
    ),
  };
  for (const [name, rest] of Object.entries(notLost)) {
    const { starts, problems, failures, summary } = rerun(
      createGitHub([lostReview("one", rest)]).gh,
    );
    assert.deepEqual([starts, problems, failures], [[], [], []], name);
    assert.match(summary, /Lost reviews: 0,/u, name);
  }
  for (const conclusion of ["failure", "cancelled", "timed_out"]) {
    const skipped = { ...FAILED_REVIEW, conclusion: "skipped" };
    const reviews = [skipped, { ...FAILED_REVIEW, conclusion }];
    assert.equal(rerun(createGitHub([lostReview("one", { reviews })]).gh).starts.length, 1);
  }
});

test("a lost review waits for an active usage limit and keeps the limits for attempts and age", () => {
  const limited = createGitHub([
    lostReview("lost"),
    { repository: "refused", number: 2, reset: "2026-12-06T20:00:00Z" },
  ]);
  const waiting = rerun(limited.gh);
  assert.deepEqual(waiting.starts, []);
  assert.match(waiting.summary, /Lost reviews: 1, of them 0 running and 0 to start\./u);
  const { gh } = createGitHub([
    lostReview("often", { runs: [{ ...ENDED_LONG_AGO, run_attempt: settings.maxAttempts }] }),
    lostReview("old", { runs: [{ ...ENDED_LONG_AGO, created_at: "2026-11-06T13:00:00Z" }] }),
  ]);
  const { starts, problems, summary } = rerun(gh);
  assert.deepEqual(starts, []);
  assert.match(problems[0] ?? "", /^The lost review of often#1 .*had 10 attempts/u);
  assert.match(problems[1] ?? "", /^The lost review of old#1 .*too old/u);
  assert.match(summary, /Lost reviews: 2,/u);
});

test("a review that cannot start again is reported and does not stop the others", () => {
  const { gh } = createGitHub([
    { repository: "hangs", number: 1, runs: [run({ status: "in_progress", conclusion: null })] },
    { repository: "often", number: 2, runs: [run({ run_attempt: settings.maxAttempts })] },
    { repository: "old", number: 3, runs: [run({ created_at: "2026-11-06T13:00:00Z" })] },
    { repository: "none", number: 4, runs: [] },
    { repository: "good", number: 5 },
    { repository: "broken", number: 6 },
  ]);
  const answer: GhApi = (args, body) => {
    if (args.at(-1)?.includes("/broken/")) throw new Error("Not Found\n(HTTP 404)\n");
    return gh(args, body);
  };
  const { starts, problems, failures, summary } = rerun(answer);
  assert.deepEqual(
    starts.map(({ repository }) => repository),
    ["good"],
  );
  assert.match(
    summary,
    /^Read 6 open pull requests in 6 repositories\. Refused reviews: 5, of them 0 running and 1 to start\./u,
  );
  const expected = [
    /hangs#1 .*does not end/u,
    /often#2 .*had 10 attempts/u,
    /old#3 .*too old/u,
    /none#4 .*created no run/u,
  ];
  assert.equal(problems.length, expected.length);
  for (const [index, pattern] of expected.entries()) assert.match(problems[index] ?? "", pattern);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? "", /broken#6 .*Not Found \(HTTP 404\)/u);
});

test("the summary counts what was read, also when nothing waits", () => {
  const { gh } = createGitHub([
    { repository: "one", number: 1, outcome: "pass" },
    { repository: "one", number: 2, isDraft: true },
    { repository: "two", number: 3, outcome: "pass" },
  ]);
  assert.match(
    rerun(gh).summary,
    /^Read 3 open pull requests in 2 repositories\. Refused reviews: 0,/u,
  );
});

test("a search that finds nothing or not everything is an error", () => {
  assert.throws(() => rerun(createGitHub([]).gh), /found no open pull request at all/u);
  const { gh } = createGitHub([{ repository: "one", number: 1 }]);
  const cut: GhApi = (args, body) => {
    const answer = gh(args, body) as { data?: { search: { issueCount: number } } };
    if (answer.data) answer.data.search.issueCount = 2;
    return answer;
  };
  assert.throws(() => rerun(cut), /counts 2 pull requests, but returned only 1/u);
});

test("the next check is set through the timer that the settings name", () => {
  const refused = { repository: "one", number: 1, reset: "2026-12-06T20:00:00Z" };
  const { gh, calls } = createGitHub([refused]);
  assert.deepEqual(rerun(gh).starts, []);
  assert.deepEqual(calls.at(-1), {
    path: "repos/melodic-software/standards/actions/workflows/pr-review-rerun-refused.yml/dispatches",
    body: {
      ref: "main",
      return_run_details: true,
      inputs: {
        timer: "quota-wait-240",
        until: "2026-12-06T20:00:00Z",
        "ignore-before": "",
        tried: "",
      },
    },
  });
  const wrong = createGitHub([refused], [], 0);
  assert.throws(() => rerun(wrong.gh), /waits 0 minutes, but settings\.json says 240/u);
});

test("a sleeping timer is read from the title of its run", () => {
  const refused = { repository: "one", number: 1, reset: "2026-12-06T20:00:00Z" };
  const alarm = (rest: object = {}) =>
    run({ status: "waiting", display_title: "Rerun reviews at 2026-12-06T20:00:00Z", ...rest });
  const isSet = (alarms: object[]) => {
    const { gh, calls } = createGitHub([refused], alarms);
    const { starts } = rerun(gh);
    return { set: calls.some(({ body }) => body !== undefined), starts: starts.length };
  };
  assert.deepEqual(isSet([alarm()]), { set: false, starts: 0 });
  assert.deepEqual(isSet([alarm({ id: 99 })]), { set: true, starts: 0 });
  assert.deepEqual(isSet([alarm({ status: "completed" })]), { set: true, starts: 0 });
  const ignoring =
    "Rerun reviews at 2026-12-06T20:00:00Z, ignore refusals before 2026-12-06T14:30:00Z";
  assert.deepEqual(isSet([alarm({ display_title: ignoring })]), { set: true, starts: 1 });
});

const SKIPPED = run({ conclusion: "skipped" });

const unchecked = (repository: string, rest: Partial<FakePullRequest> = {}): FakePullRequest =>
  lostReview(repository, { runs: [SKIPPED], reviews: [], ...rest });

test("checks that only skipped every job are started as a whole run, whatever the review says", () => {
  const reviews: Partial<FakePullRequest>[] = [
    {},
    { status: "ERROR" },
    { sha: HEAD, outcome: "pass" },
    { sha: HEAD, outcome: "waiting" },
    { runs: [SKIPPED, { ...SKIPPED, id: 6 }] },
    { committedAt: "2026-12-06T14:30:00Z" },
    { mergeable: "UNKNOWN" },
    { merge: { mergeable_state: "behind" } },
  ];
  for (const rest of reviews) {
    const { starts, problems, failures, summary } = rerun(
      createGitHub([unchecked("one", rest)]).gh,
    );
    const label = JSON.stringify(rest);
    assert.deepEqual(
      starts,
      [{ repository: "one", number: 1, run: 7, attempt: 1, target: "runs/7" }],
      label,
    );
    assert.deepEqual([problems, failures], [[], []], label);
    assert.match(summary, /Missing check runs: 1, of them 0 running and 1 to start\./u, label);
  }
});

test("a pull request that has checks, or may not get them, is left alone", () => {
  const leftAlone: Record<string, Partial<FakePullRequest>> = {
    "finished run": { runs: [SKIPPED, run()] },
    "failed run": { runs: [run({ conclusion: "failure" }), SKIPPED] },
    "running run": { runs: [run({ status: "in_progress", conclusion: null }), SKIPPED] },
    "queued run": { runs: [run({ status: "queued", conclusion: null })] },
    draft: { isDraft: true },
    "younger than 30 minutes": { committedAt: "2026-12-06T14:30:01Z" },
    fork: { isCrossRepository: true },
    "merge conflict in the search": { mergeable: "CONFLICTING" },
    "merge conflict found later": {
      mergeable: "UNKNOWN",
      merge: { mergeable: false, mergeable_state: "dirty" },
    },
    "Dependabot waits for a rebase": {
      merge: { mergeable_state: "behind", user: { login: "dependabot[bot]" } },
    },
  };
  for (const [name, rest] of Object.entries(leftAlone)) {
    const { starts, problems, failures, summary } = rerun(
      createGitHub([unchecked("one", rest)]).gh,
    );
    assert.deepEqual([starts, problems, failures], [[], [], []], name);
    assert.match(summary, /Missing check runs: 0,/u, name);
  }
});

test("checks that were already started once, or that cannot start, are reported instead", () => {
  const startedOnce = { ...SKIPPED, run_attempt: 2 };
  const notStarted: [RegExp, Partial<FakePullRequest>][] = [
    [/started again once and skipped/u, { runs: [startedOnce] }],
    [/started again once and skipped/u, { runs: [{ ...SKIPPED, id: 8 }, startedOnce] }],
    [/created no run/u, { runs: [] }],
    [/does not know yet/u, { mergeable: "UNKNOWN", merge: { mergeable: null } }],
    [/too old/u, { runs: [{ ...SKIPPED, created_at: "2026-11-06T13:00:00Z" }] }],
  ];
  for (const [pattern, rest] of notStarted) {
    const { starts, problems, summary } = rerun(createGitHub([unchecked("one", rest)]).gh);
    assert.deepEqual([starts, problems.length], [[], 1]);
    assert.match(problems[0] ?? "", /^The missing check run of one#1 was not started again: /u);
    assert.match(problems[0] ?? "", pattern);
    assert.match(summary, /Missing check runs: 1, of them 0 running and 0 to start\./u);
  }
});

test("a started check run is followed like a repeated review until its job CI Status exists", () => {
  const startedAt = "2026-12-06T14:50:00Z";
  const rest = { status: "in_progress", conclusion: null, run_attempt: 2 };
  const runs = [run({ ...rest, run_started_at: startedAt })];
  const { gh, calls } = createGitHub([unchecked("one", { runs })]);
  const { starts, problems, summary } = rerun(gh);
  assert.deepEqual([starts, problems], [[], []]);
  assert.match(summary, /Lost reviews: 1, of them 1 running/u);
  assert.ok(calls.every(({ path }) => !path.includes("/jobs?")));
});

const toJobs = (conclusions: Record<string, string>) =>
  Object.entries(conclusions).map(([name, conclusion], index) => ({
    id: index + 1,
    name,
    conclusion,
  }));

const CI_WORKFLOWS_JOBS = {
  "CI / Detect Changes": "cancelled",
  "CI Status": "failure",
  "CI / Test Contracts": "skipped",
  "CI / Check Managed Files": "cancelled",
  "CI / PR Run Checks Go": "skipped",
  "CI / PR Run Checks": "skipped",
};
const STANDARDS_JOBS = {
  "CI / Detect Changes": "cancelled",
  "CI / PR Run Checks / Core Checks": "cancelled",
  "CI / PR Run Checks / Run Checks Single": "skipped",
  "CI Status": "failure",
  "CI / Check Languages": "skipped",
  "CI / PR Run Checks / Check Late Hold": "cancelled",
};
const TOOLS_JOBS = {
  "CI / Check Architecture": "cancelled",
  "CI / Detect Changes / Detect Changes": "cancelled",
  "CI / Run Checks / Core Checks": "skipped",
  "CI Status": "failure",
  "CI / Check Servers": "cancelled",
};

const CANCELLED = run({
  conclusion: "cancelled",
  created_at: "2026-12-06T13:00:00Z",
  updated_at: "2026-12-06T13:00:18Z",
});
const CANCELLING = { ...SKIPPED, id: 8, created_at: "2026-12-06T13:00:01Z" };

const cancelled = (rest: Partial<FakePullRequest> = {}): FakePullRequest =>
  unchecked("one", { runs: [CANCELLING, CANCELLED], jobs: toJobs(CI_WORKFLOWS_JOBS), ...rest });

const readsJobs = ({ path }: { path: string }) => path.includes("/jobs?");

test("a run that a later skipped run of the same commit cancelled is started as a whole", () => {
  const inTheSameSecond = { ...CANCELLING, created_at: CANCELLED.created_at };
  const cases: Record<string, Partial<FakePullRequest>> = {
    "ci-workflows 53310424822": {},
    "standards 52998360079": { jobs: toJobs(STANDARDS_JOBS) },
    "tools 53103831058, listed before the skipped run": {
      runs: [CANCELLED, inTheSameSecond],
      jobs: toJobs(TOOLS_JOBS),
    },
    "conclusion failure": { runs: [CANCELLING, { ...CANCELLED, conclusion: "failure" }] },
    "cancelled before its first job": { jobs: [] },
    "two skipped runs": { runs: [{ ...CANCELLING, id: 9 }, CANCELLING, CANCELLED] },
    "an earlier run passed": { runs: [CANCELLING, CANCELLED, run({ id: 6 })] },
    "the review was refused": { sha: HEAD, outcome: "waiting" },
  };
  for (const [name, rest] of Object.entries(cases)) {
    const { gh, calls } = createGitHub([cancelled(rest)]);
    const { starts, problems, failures, summary } = rerun(gh);
    assert.deepEqual(
      starts,
      [{ repository: "one", number: 1, run: 7, attempt: 1, target: "runs/7" }],
      name,
    );
    assert.deepEqual([problems, failures], [[], []], name);
    assert.match(summary, /Missing check runs: 1, of them 0 running and 1 to start\./u, name);
    assert.match(
      summary,
      /- one#1: a skipped run cancelled the PR Require Checks run of its newest commit\./u,
      name,
    );
    assert.equal(calls.filter(readsJobs).length, 1, name);
    assert.ok(
      calls.some(({ path }) => path.includes("/pr-require-checks.yml/") && path.includes(HEAD)),
      name,
    );
  }
});

test("a run that really failed is not started again, although a skipped run followed", () => {
  const failed = { "CI / Lint": "failure", "CI Status": "failure" };
  const jobs: Record<string, Record<string, string>> = {
    "a job failed": failed,
    "a job failed before the others were cancelled": { ...CI_WORKFLOWS_JOBS, ...failed },
    "a job ran into its time limit": { ...CI_WORKFLOWS_JOBS, "CI / Lint": "timed_out" },
    "only CI Status failed": { "CI / Lint": "success", "CI Status": "failure" },
  };
  for (const [name, conclusions] of Object.entries(jobs)) {
    const conclusion = name.includes("cancelled") ? "cancelled" : "failure";
    const runs = [CANCELLING, { ...CANCELLED, conclusion }];
    const { gh } = createGitHub([cancelled({ runs, jobs: toJobs(conclusions) })]);
    const { starts, problems, failures } = rerun(gh);
    assert.deepEqual([starts, problems, failures], [[], [], []], name);
  }
});

test("without a skipped run that cancelled the newest real run, no jobs are read", () => {
  const leftAlone: Record<string, Partial<FakePullRequest>> = {
    "no skipped run": { runs: [CANCELLED] },
    "the skipped run came first": { runs: [CANCELLED, { ...CANCELLING, id: 6 }] },
    "a newer commit cancelled it, and the skipped run came after its end": {
      runs: [{ ...CANCELLING, created_at: "2026-12-06T13:00:19Z" }, CANCELLED],
    },
    "a later run passed": { runs: [run({ id: 9 }), CANCELLING, CANCELLED] },
    "a later run failed": { runs: [run({ id: 9, conclusion: "failure" }), CANCELLING, CANCELLED] },
    "a later run is still running": {
      runs: [run({ id: 9, status: "in_progress", conclusion: null }), CANCELLING, CANCELLED],
    },
    "its repetition passed": {
      runs: [CANCELLING, { ...CANCELLED, run_attempt: 2, conclusion: "success" }],
      status: "SUCCESS",
    },
    draft: { isDraft: true },
    "needs-human": { label: "needs-human" },
    "do-not-merge": { label: "do-not-merge" },
    "younger than 30 minutes": { committedAt: "2026-12-06T14:30:01Z" },
  };
  for (const [name, rest] of Object.entries(leftAlone)) {
    const { gh, calls } = createGitHub([cancelled(rest)]);
    const { starts, problems, failures } = rerun(gh);
    assert.deepEqual([starts, problems, failures], [[], [], []], name);
    assert.ok(!calls.some(readsJobs), name);
  }
});

test("a cancelled run is started once per commit and waits for an active usage limit", () => {
  const again = createGitHub([cancelled({ runs: [CANCELLING, { ...CANCELLED, run_attempt: 2 }] })]);
  const { starts, problems } = rerun(again.gh);
  assert.deepEqual([starts, problems.length], [[], 1]);
  assert.match(problems[0] ?? "", /started again once and was cancelled again/u);
  const limited = createGitHub([
    cancelled(),
    { repository: "refused", number: 2, reset: "2026-12-06T20:00:00Z" },
  ]);
  const waiting = rerun(limited.gh);
  assert.deepEqual(waiting.starts, []);
  assert.match(waiting.summary, /Missing check runs: 1, of them 0 running and 0 to start\./u);
});

test("the repetition of a cancelled run counts, and not the skipped run after it", () => {
  const repeated = { ...CANCELLED, run_attempt: 2 };
  const startedAt = "2026-12-06T14:50:00Z";
  const running = {
    ...repeated,
    status: "in_progress",
    conclusion: null,
    run_started_at: startedAt,
  };
  const followed = rerun(createGitHub([cancelled({ runs: [CANCELLING, running] })]).gh);
  assert.deepEqual([followed.starts, followed.problems], [[], []]);
  assert.match(followed.summary, /Lost reviews: 1, of them 1 running/u);
  const passed = { ...repeated, conclusion: "success" };
  const refused = { sha: HEAD, outcome: "waiting", runs: [CANCELLING, passed] };
  const { starts, problems } = rerun(createGitHub([cancelled(refused)]).gh);
  assert.deepEqual(problems, []);
  assert.deepEqual(starts, [
    { repository: "one", number: 1, run: 7, attempt: 2, target: "jobs/2" },
  ]);
});

test("the summary names each started pull request and the reason", () => {
  const { summary } = rerun(
    createGitHub([
      { repository: "refused", number: 1 },
      lostReview("lost", { number: 2 }),
      unchecked("unchecked", { number: 3 }),
      { repository: "passed", number: 4, outcome: "pass" },
    ]).gh,
  );
  const [, list = ""] = summary.split("\nStarts:\n\n");
  assert.deepEqual(list.trimEnd().split("\n").toSorted(), [
    "- lost#2: its review ended without a result.",
    "- refused#1: the AI review was down.",
    "- unchecked#3: PR Require Checks skipped every job for its newest commit.",
  ]);
});

test("PR Require Checks runs for a repeated run, although its event still says draft", () => {
  const { jobs } = parseYaml(readFileSync(".github/workflows/pr-require-checks.yml", "utf8")) as {
    jobs: { ci: { if: string } };
  };
  assert.ok(jobs.ci.if.includes("(!github.event.pull_request.draft || github.run_attempt != '1')"));
});

const { jobs: workflowJobs } = parseYaml(
  readFileSync(".github/workflows/pr-review-rerun-refused.yml", "utf8"),
) as {
  jobs: Record<
    string,
    { if?: string; steps: { id?: string; run?: string; with?: { repositories?: string } }[] }
  >;
};
const startSteps = workflowJobs["rerun-review"]?.steps ?? [];

test("a start gets a token for one repository that may only start runs", () => {
  const mint = startSteps.find(({ id }) => id === "app-token")?.with ?? {};
  assert.equal(mint.repositories, `\${{ matrix.review.repository }}`);
  assert.deepEqual(
    Object.entries(mint).filter(([name]) => name.startsWith("permission-")),
    [["permission-actions", "write"]],
  );
});

test("a repository that cannot be read fails the run, and the other reviews still start", (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "rerun-reviews-"));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
  const pullRequests = [
    { repository: "broken", number: 1, reset: ago(1) },
    { repository: "good", number: 2, reset: ago(1) },
  ];
  const search = JSON.stringify(searchPage(pullRequests, [])).replaceAll(
    "2026-12-06T14:00:00Z",
    ago(2),
  );
  const checkRun = run({ created_at: ago(3), run_started_at: ago(3) });
  const answers = {
    graphql: search,
    "/environments/": JSON.stringify({
      protection_rules: [{ type: "wait_timer", wait_timer: settings.timers.at(-1)?.minutes }],
    }),
    "refused.yml/runs": '{"workflow_runs":[]}',
    "/jobs?": '{"jobs":[{"id":2,"name":"CI Status"}]}',
    "/good/": JSON.stringify({ workflow_runs: [checkRun] }),
    "/dispatches": "{}",
  };
  const cases = Object.entries(answers).map(([part, answer], index) => {
    writeFileSync(path.join(directory, String(index)), answer);
    return `*"${part}"*) cat "${path.join(directory, String(index))}" ;;`;
  });
  const stub = `#!/usr/bin/env bash\ncase "$*" in\n${cases.join("\n")}\n*) exit 1 ;;\nesac\n`;
  writeFileSync(path.join(directory, "gh"), stub, { mode: 0o755 });
  const output = path.join(directory, "output");
  writeFileSync(output, "");
  const { status, stdout } = spawnSync(
    process.execPath,
    [".github/capabilities/refused-reviews/rerun-reviews.ts"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${directory}${path.delimiter}${process.env.PATH ?? ""}`,
        GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: "melodic-software/standards",
        GITHUB_RUN_ID: "99",
        GITHUB_STEP_SUMMARY: "",
      },
    },
  );
  assert.equal(status, 1);
  assert.match(stdout, /^::error::The refused review of broken#1 /mu);
  assert.match(readFileSync(output, "utf8"), /^starts=\[\{"repository":"good"/u);
  assert.doesNotMatch(workflowJobs["rerun-review"]?.if ?? "result", /select-reviews\.result/u);
});

test("a start that another run has made already is not repeated", (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "rerun-reviews-"));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  const log = path.join(directory, "log");
  const stub = `#!/usr/bin/env bash\necho "$*" >>"${log}"\n[[ $* == *POST* ]] || echo "$LIVE_ATTEMPT"\n[[ $LIVE_ATTEMPT != "" ]]\n`;
  writeFileSync(path.join(directory, "gh"), stub, { mode: 0o755 });
  const start = (liveAttempt: string) => {
    writeFileSync(log, "");
    const { status } = spawnSync("bash", ["-e", "-c", startSteps.at(-1)?.run ?? "exit 9"], {
      env: {
        ...process.env,
        PATH: `${directory}${path.delimiter}${process.env.PATH ?? ""}`,
        ...{ LIVE_ATTEMPT: liveAttempt, ATTEMPT: "2", RUN: "7", TARGET: "jobs/3" },
        ...{ REPOSITORY: "one", PULL_REQUEST: "1" },
      },
    });
    const isStarted = readFileSync(log, "utf8").includes(
      "-X POST repos/melodic-software/one/actions/jobs/3/rerun",
    );
    return { status, isStarted };
  };
  assert.deepEqual(start("2"), { status: 0, isStarted: true });
  assert.deepEqual(start("3"), { status: 0, isStarted: false });
  assert.deepEqual(start(""), { status: 1, isStarted: false });
});
