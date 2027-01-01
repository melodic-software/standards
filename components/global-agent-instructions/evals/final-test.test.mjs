import assert from "node:assert/strict";
import { test } from "node:test";

import { compare, FIRST_TRIES, isLoss, needsRetest, RETEST_TRIES, ships } from "./final-test.mjs";

const RUNS = 8000;

const LIVE_TEXT_PASS_RATES = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.11, 0.17, 0.2, 0.2, 0.2,
  0.3, 0.3, 0.3, 0.3, 0.33, 0.33, 0.33, 0.4, 0.4, 0.5, 0.5, 0.5, 0.5, 0.5, 0.6, 0.6, 0.6, 0.67,
  0.67, 0.67, 0.7, 0.7, 0.7, 0.7, 0.8, 0.8, 0.8, 0.83, 0.83, 0.83, 0.83, 0.83, 0.83, 0.83, 0.83,
  0.83, 0.9, 0.9, 0.9, 0.9, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
];

const PASS_RATES_OF_ALL_RUNS_BEFORE_2026_12_31 = [
  0.02, 0.03, 0.03, 0.03, 0.03, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.08, 0.08, 0.09, 0.09, 0.15,
  0.15, 0.16, 0.16, 0.18, 0.24, 0.26, 0.27, 0.27, 0.27, 0.28, 0.34, 0.36, 0.37, 0.37, 0.38, 0.38,
  0.42, 0.46, 0.46, 0.46, 0.5, 0.56, 0.56, 0.58, 0.63, 0.65, 0.65, 0.66, 0.66, 0.66, 0.67, 0.67,
  0.69, 0.71, 0.71, 0.73, 0.74, 0.76, 0.78, 0.78, 0.79, 0.8, 0.81, 0.82, 0.84, 0.86, 0.87, 0.87,
  0.87, 0.88, 0.9, 0.91, 0.92, 0.92, 0.94, 0.95, 0.96, 0.97, 0.97, 0.98, 0.98, 0.98, 0.98, 0.98,
  0.98, 0.99,
];

function seeded(seed) {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

function seededTries(random) {
  return (probability, tries) => {
    let passes = 0;
    for (let number = 0; number < tries; number += 1) passes += random() < probability ? 1 : 0;
    return { passes, tries };
  };
}

function simulate(currentRates, proposedRates) {
  const draw = seededTries(seeded(20261230));
  const both = (index, tries) => ({
    current: draw(currentRates[index], tries),
    proposed: draw(proposedRates[index], tries),
  });
  let shipped = 0;
  let firstCaseCaught = 0;
  for (let run = 0; run < RUNS; run += 1) {
    const first = currentRates.map((_, index) => both(index, FIRST_TRIES));
    const retests = new Map(
      [...first.keys()]
        .filter((index) => needsRetest(first[index]))
        .map((index) => [index, both(index, RETEST_TRIES)]),
    );
    if (ships(compare(first), [...retests.values()])) shipped += 1;
    if (retests.has(0) && isLoss(retests.get(0))) firstCaseCaught += 1;
  }
  return { ships: shipped / RUNS, firstCaseCaught: firstCaseCaught / RUNS };
}

const assertAbout = (share, expected) =>
  assert.ok(Math.abs(share - expected) < 0.02, `${share}, expected about ${expected}`);

test("an identical text ships in about 92 % or 87 % of the runs", () => {
  assertAbout(simulate(LIVE_TEXT_PASS_RATES, LIVE_TEXT_PASS_RATES).ships, 0.92);
  assertAbout(
    simulate(PASS_RATES_OF_ALL_RUNS_BEFORE_2026_12_31, PASS_RATES_OF_ALL_RUNS_BEFORE_2026_12_31)
      .ships,
    0.87,
  );
});

test("a text that passes 6 cases fewer ships in about 4 % of the runs", () => {
  for (const rates of [LIVE_TEXT_PASS_RATES, PASS_RATES_OF_ALL_RUNS_BEFORE_2026_12_31]) {
    const kept = 1 - 6 / rates.reduce((sum, rate) => sum + rate, 0);
    const worse = rates.map((rate) => rate * kept);
    assertAbout(simulate(rates, worse).ships, 0.04);
  }
});

test("a case that always passed and then loses half is caught in about 80 % of the runs", () => {
  assertAbout(
    simulate([1, ...LIVE_TEXT_PASS_RATES], [0.5, ...LIVE_TEXT_PASS_RATES]).firstCaseCaught,
    0.8,
  );
});

test("a case that always passed and then always fails is always caught", () => {
  const { ships: shipped, firstCaseCaught } = simulate(
    [1, ...LIVE_TEXT_PASS_RATES],
    [0, ...LIVE_TEXT_PASS_RATES],
  );
  assert.equal(firstCaseCaught, 1);
  assert.equal(shipped, 0);
});

const count = (current, proposed, tries) => ({
  current: { passes: current, tries },
  proposed: { passes: proposed, tries },
});

test("the difference is in cases, so cases without a difference do not change it", () => {
  const changed = [count(5, 0, 5), count(0, 5, 5), count(0, 5, 5)];
  const same = Array.from({ length: 50 }, () => count(5, 5, 5));
  assert.deepEqual(compare(changed), { difference: 1, lowerBound: 1 });
  assert.deepEqual(compare([...changed, ...same]), { difference: 1, lowerBound: 1 });
});

test("a fall of 2 of 5 needs new tries, and a fall of 10 of 30 is a loss", () => {
  assert.ok(needsRetest(count(4, 2, 5)));
  assert.ok(!needsRetest(count(4, 3, 5)));
  assert.ok(isLoss(count(19, 9, 30)));
  assert.ok(!isLoss(count(19, 10, 30)));
});

test("a confirmed loss of one case stops a text that is better overall", () => {
  const better = { difference: 3, lowerBound: 2 };
  assert.ok(ships(better, [count(19, 10, 30)]));
  assert.ok(!ships(better, [count(19, 9, 30)]));
  assert.ok(!ships({ difference: -1, lowerBound: -6 }, []));
});
