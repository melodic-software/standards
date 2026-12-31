import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import type { GhApi } from "../shared/github.ts";
import {
  type Alarm,
  decideStarts,
  limitEndsAt,
  nextLookAt,
  type RefusedReview,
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
  attempts: 1,
  ...rest,
});

const decide = (
  refused: RefusedReview[],
  rest: { resultTimes?: number[]; alarm?: Alarm; ignoreBefore?: number; now?: number } = {},
) =>
  decideStarts(
    { refused, resultTimes: [], alarm: undefined, ignoreBefore: undefined, now: NOW, ...rest },
    settings,
  );

const numbers = (reviews: readonly RefusedReview[]) => reviews.map(({ number }) => number);

interface SimulatedReview extends RefusedReview {
  isDone: boolean;
}

interface Scenario {
  refusalsUntil: number;
  isResetNamed: boolean;
  reviews: number;
  reviewMinutes: number;
  dies?: number;
  random?: (below: number) => number;
}

function simulate(scenario: Scenario) {
  const { refusalsUntil, isResetNamed, reviewMinutes, dies } = scenario;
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

  while (reviews.some(({ isDone, number }) => !isDone && number !== dies) && checks < 2000) {
    checks += 1;
    endReviews();
    const refused = reviews.filter(({ isDone }) => !isDone);
    const plan = decide(refused, { resultTimes, now });
    for (const review of plan.start as SimulatedReview[]) {
      assert.ok(
        ends.every((end) => end.review !== review),
        "a review that runs starts again",
      );
      starts.push({ at: now, number: review.number, isEarly: now < refusalsUntil });
      review.startedAt = now;
      review.attempts += 1;
      const minutes = scenario.random ? scenario.random(reviewMinutes) : reviewMinutes;
      ends.push({ at: now + minutes * MINUTE + 1, review, isRefused: now < refusalsUntil });
    }
    mostAtOnce = Math.max(mostAtOnce, ends.length);
    if (refused.length === 0) break;
    assert.ok(plan.alarm, "refused reviews are left without a next check");
    now += plan.alarm.timer.ms + TIMER_DELAY;
  }
  return { starts, mostAtOnce, checks, reviews, now };
}

test("without a refused review there is nothing to do", () => {
  assert.deepEqual(decide([]), { running: [], start: [], alarm: undefined });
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

interface FakePullRequest {
  repository: string;
  number: number;
  outcome?: string;
  sha?: string;
  reset?: string;
  type?: string;
  runs?: object[];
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

const toNode = ({ repository, number, type, sha, outcome, reset }: FakePullRequest) => ({
  number,
  headRefOid: HEAD,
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
});

function searchPage(pullRequests: FakePullRequest[], args: readonly string[]) {
  const cursor = args.find((arg) => arg.startsWith("cursor="))?.slice("cursor=".length);
  const first = Number(cursor ?? 0);
  const next = first + PAGE_SIZE;
  const pageInfo = { hasNextPage: next < pullRequests.length, endCursor: String(next) };
  const nodes = pullRequests.slice(first, next).map(toNode);
  return { data: { search: { nodes, pageInfo } } };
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
    { repository: "melodic-software/standards", runId: 99, ignoreBefore: undefined, now },
    settings,
  );

test("only a refused review of the newest commit, written by the reviewer, counts", () => {
  const { gh } = createGitHub([
    { repository: "one", number: 1 },
    { repository: "two", number: 2, sha: "b".repeat(40) },
    { repository: "three", number: 3, type: "User" },
    { repository: "four", number: 4, outcome: "pass" },
    { repository: "five", number: 5, runs: [run({ conclusion: "failure" }), run()] },
  ]);
  assert.deepEqual(rerun(gh).starts, [{ repository: "one", number: 1, target: "jobs/2" }]);
});

test("where a push starts the review, the refused run itself starts again", () => {
  const { gh, calls } = createGitHub([
    {
      repository: "ci-workflows",
      number: 1,
      runs: [
        run({ id: 3, created_at: "2026-12-06T14:20:00Z" }),
        run({ id: 4, conclusion: "skipped" }),
        run({ id: 5, conclusion: "failure" }),
      ],
    },
  ]);
  assert.deepEqual(rerun(gh).starts, [{ repository: "ci-workflows", number: 1, target: "runs/5" }]);
  assert.ok(calls.some(({ path }) => path.includes("/on-pull-request-review.yml/runs?")));
});

test("a check that still runs after the longest time is left alone", () => {
  const runs = [run({ status: "in_progress", conclusion: null })];
  const { gh } = createGitHub([{ repository: "one", number: 1, runs }]);
  assert.equal(rerun(gh).summary, "Refused reviews: 0, of them 0 running and 0 to start.\n");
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
      inputs: { timer: "quota-wait-240", until: "2026-12-06T20:00:00Z", "ignore-before": "" },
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

test("a start gets a token for one repository that may only start runs", () => {
  const { jobs } = parseYaml(
    readFileSync(".github/workflows/pr-review-rerun-refused.yml", "utf8"),
  ) as { jobs: Record<string, { steps: { id?: string; with?: { repositories?: string } }[] }> };
  const mint = jobs["rerun-review"]?.steps.find(({ id }) => id === "app-token")?.with ?? {};
  assert.equal(mint.repositories, `\${{ matrix.review.repository }}`);
  assert.deepEqual(
    Object.entries(mint).filter(([name]) => name.startsWith("permission-")),
    [["permission-actions", "write"]],
  );
});
