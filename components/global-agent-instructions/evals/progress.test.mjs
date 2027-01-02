import assert from "node:assert/strict";
import { test } from "node:test";

import { createProgress, describePlan, expectedDuration, measureSpeed } from "./progress.mjs";

const START = Date.parse("2027-01-02T08:00:00Z");
const MINUTE = 60_000;

function follow({ runs, workers, earlier = 0, deadlineMinutes, secondsBetweenRuns, retests = 0 }) {
  const lines = [describePlan({ runs, earlier, workers })];
  let time = START;
  const progress = createProgress({
    runs,
    earlier,
    workers,
    endsAt: START + deadlineMinutes * MINUTE,
    describeUsage: () => "weekly limit 20 % used",
    log: (line) => lines.push(line),
    now: () => time,
  });
  const finish = (count) => {
    for (let run = 0; run < count; run += 1) {
      time += secondsBetweenRuns * 1000;
      progress.finishRun();
    }
  };
  finish(runs);
  if (retests > 0) progress.addRetests(retests);
  finish(retests);
  return lines;
}

const warningsIn = (lines) => lines.filter((line) => line.startsWith("::warning::"));

test("a slow comparison shows the plan, its progress and one warning", () => {
  const lines = follow({ runs: 800, workers: 4, deadlineMinutes: 310, secondsBetweenRuns: 30 });
  assert.deepEqual(lines.slice(0, 3), [
    "Planned: 800 agent runs, workers: 4, expected duration: 1 h 7 min (20 s for each run). Retests come on top.",
    "20 of 800 agent runs, 10 min elapsed, 2.0 runs per minute, expected end 2027-01-02 14:40 UTC, weekly limit 20 % used",
    "::warning::The comparison will probably end unfinished: at 2.0 runs per minute it needs until 2027-01-02 14:40 UTC, but its deadline is 2027-01-02 13:10 UTC.",
  ]);
  assert.equal(lines.length, 1 + 800 / 20 + 1);
  assert.equal(warningsIn(lines).length, 1);
});

test("a comparison that ends at its deadline or has none gets no warning", () => {
  const run = { runs: 800, workers: 4, secondsBetweenRuns: 30 };
  for (const deadlineMinutes of [400, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(warningsIn(follow({ ...run, deadlineMinutes })), []);
  }
});

test("the warning waits for five runs of each worker", () => {
  const run = { runs: 100, deadlineMinutes: 1, secondsBetweenRuns: 30 };
  assert.equal(warningsIn(follow({ ...run, workers: 20 })).length, 1);
  assert.equal(warningsIn(follow({ ...run, workers: 21 })).length, 0);
});

test("retests add to the plan and can cause the warning", () => {
  const run = { runs: 40, workers: 4, deadlineMinutes: 25, secondsBetweenRuns: 30 };
  assert.deepEqual(warningsIn(follow(run)), []);
  const lines = follow({ ...run, retests: 60 });
  assert.equal(warningsIn(lines).length, 1);
  assert.match(lines.at(-1), /^100 of 100 agent runs, 50 min elapsed/u);
});

test("earlier runs count in the totals but not in the speed", () => {
  const lines = follow({
    runs: 40,
    earlier: 60,
    workers: 4,
    deadlineMinutes: 310,
    secondsBetweenRuns: 30,
  });
  assert.match(lines[0], /^Planned: 40 agent runs after 60 earlier ones, workers: 4/u);
  assert.match(lines[1], /^80 of 100 agent runs, 10 min elapsed, 2\.0 runs per minute/u);
});

test("the duration follows from the runs, the workers and the speed", () => {
  assert.equal(expectedDuration(900, 6), 50 * MINUTE);
  assert.equal(expectedDuration(900, 24), 12.5 * MINUTE);
  assert.match(describePlan({ runs: 2400, earlier: 0, workers: 4 }), /duration: 3 h 20 min /u);
  assert.deepEqual(measureSpeed({ finished: 30, left: 60, startedAt: 0, now: 10 * MINUTE }), {
    elapsed: 10 * MINUTE,
    perMinute: 3,
    end: 30 * MINUTE,
  });
});
