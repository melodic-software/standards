import assert from "node:assert/strict";
import { test } from "node:test";

import { compare, FIRST_TRIES, isLoss, needsRetest, RETEST_TRIES, ships } from "./final-test.mjs";

const TOTAL_CASES = 304;
const RUNS = 8000;

// Why: the noise of the test depends on these pass rates of the live text, from three runs on the cases that can tell texts apart.
const RATES = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.11, 0.17, 0.2, 0.2, 0.2,
  0.3, 0.3, 0.3, 0.3, 0.33, 0.33, 0.33, 0.4, 0.4, 0.5, 0.5, 0.5, 0.5, 0.5, 0.6, 0.6, 0.6, 0.67,
  0.67, 0.67, 0.7, 0.7, 0.7, 0.7, 0.8, 0.8, 0.8, 0.83, 0.83, 0.83, 0.83, 0.83, 0.83, 0.83, 0.83,
  0.83, 0.9, 0.9, 0.9, 0.9, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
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

function shareThatShips(proposedRates) {
  const draw = seededTries(seeded(20261230));
  const both = (index, tries) => ({
    current: draw(RATES[index], tries),
    proposed: draw(proposedRates[index], tries),
  });
  let shipped = 0;
  for (let run = 0; run < RUNS; run += 1) {
    const first = RATES.map((_, index) => both(index, FIRST_TRIES));
    const retests = [...first.keys()]
      .filter((index) => needsRetest(first[index]))
      .map((index) => both(index, RETEST_TRIES));
    if (ships(compare(first, TOTAL_CASES), retests)) shipped += 1;
  }
  return shipped / RUNS;
}

test("an identical text ships in about 93 % of the runs", () => {
  const share = shareThatShips(RATES);
  assert.ok(Math.abs(share - 0.93) < 0.02, `${share}`);
});

test("a text that is 2 points worse ships in about 6 % of the runs", () => {
  const kept = 1 - (0.02 * TOTAL_CASES) / RATES.reduce((sum, rate) => sum + rate, 0);
  const share = shareThatShips(RATES.map((rate) => rate * kept));
  assert.ok(Math.abs(share - 0.06) < 0.02, `${share}`);
});

const count = (current, proposed, tries) => ({
  current: { passes: current, tries },
  proposed: { passes: proposed, tries },
});

test("the difference is in points over all cases", () => {
  const { points, lowerBound } = compare([count(5, 0, 5), count(0, 5, 5), count(0, 5, 5)], 100);
  assert.equal(points, 1);
  assert.equal(lowerBound, 1);
});

test("a fall of 3 of 5 needs new tries, and a fall of 6 of 12 is a loss", () => {
  assert.ok(needsRetest(count(4, 1, 5)));
  assert.ok(!needsRetest(count(4, 2, 5)));
  assert.ok(isLoss(count(9, 3, 12)));
  assert.ok(!isLoss(count(9, 4, 12)));
});

test("a confirmed loss of one case stops a text that is better overall", () => {
  const better = { points: 3, lowerBound: 2 };
  assert.ok(ships(better, [count(9, 4, 12)]));
  assert.ok(!ships(better, [count(9, 3, 12)]));
  assert.ok(!ships({ points: -1, lowerBound: -2 }, []));
});
