import assert from "node:assert/strict";
import { test } from "node:test";

import {
  type Alarm,
  decideStarts,
  limitEndsAt,
  nextLookAt,
  type RefusedReview,
  type Review,
} from "./decide-starts.ts";
import { settings } from "./settings.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2026-12-06T15:00:00Z");
const TIMER_DELAY = 5000;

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

test("missing checks share the places with the reviews and wait for an active usage limit", () => {
  const missing = [21, 22].map((number) => loss(number, { startedAt: NOW - 5 * MINUTE }));
  const lost = [1, 2, 3].map((number) => loss(number));
  assert.deepEqual(numbers(decide([], { lost, unchecked: missing }).start), [3, 2, 1, 21]);
  assert.deepEqual(decide([refusal(1)], { unchecked: missing }).start, []);
});
