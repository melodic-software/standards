import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import type { GhApi } from "../shared/github.ts";
import {
  type Alarm,
  decideStarts,
  limitEndsAt,
  nextLookAt,
  type RefusedReview,
  type Review,
} from "./decide-starts.ts";
import { rerunReviews } from "./rerun-reviews.ts";
import { settings } from "./settings.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2026-12-06T15:00:00Z");
const HEAD = "a".repeat(40);
const TIMER_DELAY = 5000;
const PAGE_SIZE = 2;

function randomFrom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state % below;
  };
}

const refusal = (number: number, rest: Partial<RefusedReview> = {}): RefusedReview => ({
  repository: "tools",
  number,
  refusedAt: NOW - number * MINUTE,
  resetsAt: NOW + 5 * HOUR,
  startedAt: NOW - 2 * HOUR,
  runId: number,
  attempts: 1,
  ...rest,
});

const loss = (number: number, rest: Partial<Review> = {}): Review => ({
  repository: "tools",
  number,
  startedAt: NOW - 2 * HOUR - number * MINUTE,
  runId: number,
  attempts: 1,
  ...rest,
});

const decide = (
  refused: RefusedReview[],
  rest: {
    lost?: Review[];
    unchecked?: Review[];
    resultTimes?: number[];
    alarm?: Alarm;
    ignoreBefore?: number;
    tried?: ReadonlySet<string>;
    now?: number;
  } = {},
) =>
  decideStarts<Review>(
    {
      refused,
      lost: [],
      unchecked: [],
      resultTimes: [],
      alarm: undefined,
      ignoreBefore: undefined,
      tried: new Set(),
      now: NOW,
      ...rest,
    },
    settings,
  );

const numbers = (reviews: readonly Review[]) => reviews.map(({ number }) => number);

interface SimulatedReview extends RefusedReview {
  isDone: boolean;
}

interface Scenario {
  refusalsUntil: number;
  isResetNamed: boolean;
  reviews: number;
  reviewMinutes: number;
  dies?: number;
  unstartable?: readonly number[];
  random?: (below: number) => number;
}

function simulate(scenario: Scenario) {
  const { refusalsUntil, isResetNamed, reviewMinutes, dies, unstartable = [] } = scenario;
  const reviews = Array.from(
    { length: scenario.reviews },
    (_, index): SimulatedReview => ({
      ...refusal(index + 1),
      resetsAt: isResetNamed ? refusalsUntil : undefined,
      isDone: false,
    }),
  );
  const resultTimes: number[] = [];
  const starts: { at: number; number: number; isEarly: boolean }[] = [];
  let mostAtOnce = 0;
  let checks = 0;
  let tried: ReadonlySet<string> = new Set();
  const isOpen = ({ isDone, number }: SimulatedReview) =>
    !isDone && number !== dies && !unstartable.includes(number);
  let ends: { at: number; review: SimulatedReview; isRefused: boolean }[] = [];
  let now = NOW;

  const endReviews = () => {
    for (const { at, review, isRefused } of ends.filter((end) => end.at <= now)) {
      if (review.number === dies) continue;
      if (isRefused) review.refusedAt = at;
      else {
        review.isDone = true;
        resultTimes.push(at);
      }
    }
    ends = ends.filter((end) => end.at > now);
  };

  while (reviews.some(isOpen) && checks < 2000) {
    checks += 1;
    endReviews();
    const refused = reviews.filter(({ isDone }) => !isDone);
    const plan = decide(refused, { resultTimes, tried, now });
    for (const review of plan.start as SimulatedReview[]) {
      assert.ok(
        ends.every((end) => end.review !== review),
        "a review that runs starts again",
      );
      starts.push({ at: now, number: review.number, isEarly: now < refusalsUntil });
      if (unstartable.includes(review.number)) continue;
      review.startedAt = now;
      review.attempts += 1;
      const minutes = scenario.random ? scenario.random(reviewMinutes) : reviewMinutes;
      ends.push({ at: now + minutes * MINUTE + 1, review, isRefused: now < refusalsUntil });
    }
    mostAtOnce = Math.max(mostAtOnce, ends.length);
    if (!reviews.some(isOpen)) break;
    assert.ok(plan.alarm || unstartable.length > 0, "refused reviews are left without a check");
    tried = new Set(plan.alarm?.tried);
    now += plan.alarm ? plan.alarm.timer.ms + TIMER_DELAY : HOUR;
  }
  return { starts, mostAtOnce, checks, reviews, now };
}

test("without a refused or lost review there is nothing to do", () => {
  const nothing = { running: [], start: [], notStarted: [], alarm: undefined };
  assert.deepEqual(decide([]), nothing);
});

test("before the reset nothing starts, and the longest timer that fits is set", () => {
  const plan = decide([refusal(1), refusal(2)]);
  assert.deepEqual(plan.start, []);
  assert.equal(plan.alarm?.until, NOW + 5 * HOUR);
  assert.equal(plan.alarm.timer.environment, "quota-wait-240");
  const short = decide([refusal(1, { resetsAt: NOW + 20_000 })]);
  assert.equal(short.alarm?.timer.environment, "quota-wait-1");
});

test("after the reset a group starts in the same run, the longest wait first", () => {
  const refused = [1, 2, 3, 4, 5, 6].map((number) => refusal(number, { resetsAt: NOW }));
  const plan = decide(refused);
  assert.deepEqual(numbers(plan.start), [6, 5, 4, 3].slice(0, settings.reviewsAtOnce));
  assert.equal(plan.alarm?.until, NOW + MINUTE);
});

test("the newest refusal decides", () => {
  const isOver = refusal(2, { resetsAt: NOW - MINUTE });
  assert.deepEqual(decide([isOver, refusal(1)]).start, []);
  assert.deepEqual(
    numbers(decide([refusal(2), { ...isOver, number: 1, refusedAt: NOW }]).start),
    [],
  );
  assert.deepEqual(
    numbers(decide([refusal(3), refusal(1, { resetsAt: NOW - 1, refusedAt: NOW - MINUTE })]).start),
    [3, 1],
  );
});

test("a reset that is unknown or before the refusal gives waits that grow", () => {
  for (const resetsAt of [undefined, NOW - 2 * HOUR]) {
    const waits = [1, 2, 3, 4, 5].map((attempts) => {
      const review = refusal(1, { resetsAt, attempts });
      return (limitEndsAt(review, settings) - review.refusedAt) / HOUR;
    });
    assert.deepEqual(waits, [1, 2, 4, 8, 8]);
  }
});

test("the looks at a running review come after 1, 2, 5, 5 minutes, up to its longest time", () => {
  const looks = [NOW];
  while ((looks.at(-1) ?? 0) < NOW + settings.reviewMaxMs) {
    looks.push(nextLookAt(NOW, looks.at(-1) ?? 0, settings));
  }
  const waits = looks.slice(1).map((look, index) => (look - (looks[index] ?? 0)) / MINUTE);
  assert.deepEqual(waits.slice(0, 5), [1, 2, 5, 5, 5]);
  assert.equal(looks.at(-1), NOW + settings.reviewMaxMs);
});

test("running reviews take their places, and one without a result goes to the end", () => {
  const started = (number: number, minutesAgo: number) =>
    refusal(number, {
      resetsAt: NOW - HOUR,
      refusedAt: NOW - 3 * HOUR,
      startedAt: NOW - minutesAgo * MINUTE,
    });
  const plan = decide([started(1, 61), started(2, 10), started(3, 200), started(4, 5)]);
  assert.deepEqual(numbers(plan.running), [2, 4]);
  assert.deepEqual(numbers(plan.start), [3, 1]);
});

test("a result ends the wait only when its review cannot have started before the refusal", () => {
  const review = refusal(1, { refusedAt: NOW - 2 * HOUR });
  const early = review.refusedAt + settings.reviewMaxMs;
  assert.deepEqual(decide([review], { resultTimes: [early] }).start, []);
  assert.deepEqual(numbers(decide([review], { resultTimes: [early + 1] }).start), [1]);
});

test("a start by hand ignores older refusals until a new one comes", () => {
  const first = decide([refusal(1), refusal(2)], { ignoreBefore: NOW });
  assert.deepEqual(numbers(first.start), [2, 1]);
  assert.equal(first.alarm?.ignoreBefore, NOW);
  const alarm = { until: NOW + MINUTE, ignoreBefore: NOW };
  assert.deepEqual(numbers(decide([refusal(1)], { alarm }).start), [1]);
  const refusedAgain = refusal(1, { refusedAt: NOW + 30_000 });
  assert.deepEqual(decide([refusedAgain], { alarm, now: NOW + MINUTE }).start, []);
});

test("a timer stays unless it is later, over or knows less", () => {
  const until = NOW + 5 * HOUR;
  const change = (alarm: Alarm, ignoreBefore?: number) =>
    decide([refusal(1)], ignoreBefore === undefined ? { alarm } : { alarm, ignoreBefore }).alarm;
  assert.equal(change({ until, ignoreBefore: undefined }), undefined);
  assert.equal(change({ until: until - HOUR, ignoreBefore: undefined }), undefined);
  assert.equal(change({ until: until + 1, ignoreBefore: undefined })?.until, until);
  assert.equal(change({ until: NOW, ignoreBefore: undefined })?.until, until);
  assert.equal(change({ until: NOW + 1, ignoreBefore: undefined }, NOW)?.ignoreBefore, NOW);
});

test("the outage of December 6: no start before the reset, all of them soon after it", () => {
  const refusalsUntil = Date.parse("2026-12-11T08:00:00Z");
  const { starts, mostAtOnce, checks } = simulate({
    refusalsUntil,
    isResetNamed: true,
    reviews: 9,
    reviewMinutes: 6,
  });
  assert.equal(starts.length, 9);
  const first = starts[0];
  assert.ok(first && !first.isEarly && first.at - refusalsUntil <= 2 * MINUTE);
  assert.equal(mostAtOnce, settings.reviewsAtOnce);
  assert.ok(checks <= 30, `${String(checks)} checks`);
});

test("a review that dies every time does not hold up the others", () => {
  const { reviews } = simulate({
    refusalsUntil: NOW + HOUR,
    isResetNamed: true,
    reviews: 12,
    reviewMinutes: 6,
    dies: 12,
  });
  assert.deepEqual(numbers(reviews.filter(({ isDone }) => !isDone)), [12]);
});

test("a start without effect is tried again only by the next hourly run", () => {
  const stuck = refusal(1, { resetsAt: NOW - 1, refusedAt: NOW - HOUR, attempts: 3 });
  const first = decide([stuck]);
  assert.deepEqual(first.alarm?.tried, ["1.3"]);
  const second = decide([stuck, { ...stuck, number: 2, runId: 2 }], { tried: new Set(["1.3"]) });
  assert.deepEqual([numbers(second.notStarted), numbers(second.start)], [[1], [2]]);
  assert.deepEqual(second.alarm?.tried, ["1.3", "2.3"]);
  assert.equal(decide([stuck], { tried: new Set(["1.3"]) }).alarm, undefined);
  assert.deepEqual(
    numbers(decide([{ ...stuck, attempts: 4 }], { tried: new Set(["1.3"]) }).start),
    [1],
  );
});

test("reviews that cannot start do not hold up the others", () => {
  const { reviews, now } = simulate({
    refusalsUntil: NOW + HOUR,
    isResetNamed: true,
    reviews: 9,
    reviewMinutes: 6,
    unstartable: [5, 6, 7, 8, 9],
  });
  assert.deepEqual(numbers(reviews.filter(({ isDone }) => !isDone)), [5, 6, 7, 8, 9]);
  assert.ok(now < NOW + 2 * HOUR);
});

test("every review ends for random limits", () => {
  for (let seed = 1; seed <= 500; seed += 1) {
    const random = randomFrom(seed);
    const isResetNamed = random(2) === 0;
    const { reviews, starts, mostAtOnce } = simulate({
      refusalsUntil: NOW + random(150 * 60) * MINUTE,
      isResetNamed,
      reviews: 1 + random(15),
      reviewMinutes: 1 + random(50),
      random,
    });
    const label = `seed ${String(seed)}`;
    assert.ok(
      reviews.every(({ isDone }) => isDone),
      label,
    );
    assert.ok(!isResetNamed || starts.every(({ isEarly }) => !isEarly), label);
    assert.ok(mostAtOnce <= settings.reviewsAtOnce, label);
  }
});

test("a lost review starts without a limit of its own, and not while a limit is active", () => {
  const lost = [loss(1)];
  const alone = decide([], { lost });
  assert.deepEqual(numbers(alone.start), [1]);
  assert.equal(alone.alarm?.until, NOW + MINUTE);
  const limited = decide([refusal(2)], { lost });
  assert.deepEqual(limited.start, []);
  assert.equal(limited.alarm?.until, NOW + 5 * HOUR);
  const isOver = refusal(2, { resetsAt: NOW - 1 });
  assert.deepEqual(numbers(decide([isOver], { lost }).start), [1, 2]);
  assert.deepEqual(numbers(decide([refusal(2)], { lost, ignoreBefore: NOW }).start), [1, 2]);
});

test("refused and lost reviews share the places, the longest wait first", () => {
  const refused = [1, 2, 3].map((number) => refusal(number, { resetsAt: NOW }));
  const lost = [11, 12, 13].map((number) => loss(number));
  const plan = decide(refused, { lost });
  assert.deepEqual(numbers(plan.start), [13, 12, 11, 3]);
  assert.equal(plan.start.length, settings.reviewsAtOnce);
  const running = [14, 15].map((number) => loss(number, { startedAt: NOW - 5 * MINUTE }));
  const next = decide(refused, { lost: [...lost, ...running] });
  assert.deepEqual(
    [numbers(next.running), numbers(next.start)],
    [
      [14, 15],
      [13, 12],
    ],
  );
});

test("a start of a lost review without effect is tried again only by the next hourly run", () => {
  const lost = [loss(1)];
  const tried = decide([], { lost }).alarm?.tried;
  assert.deepEqual(tried, ["1.1"]);
  const second = decide([], { lost, tried: new Set(tried) });
  assert.deepEqual([numbers(second.notStarted), second.start], [[1], []]);
  assert.equal(second.alarm, undefined);
});

interface FakePullRequest {
  repository: string;
  number: number;
  outcome?: string;
  sha?: string;
  reset?: string;
  type?: string;
  runs?: object[];
  reviews?: object[];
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
      () => ({
        jobs: [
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

test("missing checks share the places with the reviews and wait for an active usage limit", () => {
  const missing = [21, 22].map((number) => loss(number, { startedAt: NOW - 5 * MINUTE }));
  const lost = [1, 2, 3].map((number) => loss(number));
  assert.deepEqual(numbers(decide([], { lost, unchecked: missing }).start), [3, 2, 1, 21]);
  assert.deepEqual(decide([refusal(1)], { unchecked: missing }).start, []);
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
    "- refused#1: a usage limit refused its review.",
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
