import assert from "node:assert/strict";
import test from "node:test";

import { judge } from "./compare-times.mjs";

const LIMITS = { maxSlowdownSeconds: 0.2, maxSlowdownPercent: 5 };

function resultsOf(pairs) {
  return pairs.flatMap(([base, change]) =>
    Object.entries({ base, change }).map(([side, seconds]) => ({
      parameters: { side: { value: side } },
      summary: { time_wall_clock: { median: seconds } },
    })),
  );
}

for (const [description, pairs, isSlower] of [
  ["a slowdown above both limits fails", [[2, 2.3]], true],
  ["a slowdown at the limit in seconds passes", [[1, 1.2]], false],
  ["a slowdown above the seconds but not the percent passes", [[10, 10.3]], false],
  ["a slowdown above the percent but not the seconds passes", [[1, 1.1]], false],
  ["a faster change passes", [[2, 1]], false],
  [
    "one slow pair of three does not fail",
    [
      [1, 1],
      [1, 9],
      [1, 1],
    ],
    false,
  ],
  [
    "one quiet pair of three does not hide a slowdown",
    [
      [1, 1.5],
      [9, 1],
      [1, 1.5],
    ],
    true,
  ],
  [
    "load that grows during the run is not blamed on the change",
    [
      [1, 1.1],
      [5, 5.1],
      [9, 9.1],
    ],
    false,
  ],
]) {
  test(description, () => {
    assert.equal(judge(resultsOf(pairs), LIMITS).isSlower, isSlower);
  });
}

test("the reported slowdown is the median difference of the pairs", () => {
  const { base, seconds, percent } = judge(
    resultsOf([
      [1, 2],
      [2, 4],
      [4, 5],
      [2, 5],
    ]),
    LIMITS,
  );
  assert.deepEqual([base, seconds, percent], [2, 1.5, 75]);
});
