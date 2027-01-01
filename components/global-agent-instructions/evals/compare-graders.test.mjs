import assert from "node:assert/strict";
import { test } from "node:test";

import { agreementOf, chooseAnswers } from "./compare-graders.mjs";

const pairsOf = (counts) =>
  counts.flatMap(([first, second, count]) =>
    Array.from({ length: count }, () => ({ first, second })),
  );

test("Cohen's kappa of a worked example", () => {
  const { agreement, kappa } = agreementOf(
    pairsOf([
      ["pass", "pass", 20],
      ["pass", "fail", 5],
      ["fail", "pass", 10],
      ["fail", "fail", 15],
    ]),
  );
  assert.equal(agreement, 0.7);
  assert.equal(Math.round(kappa * 1000) / 1000, 0.4);
});

test("graders that agree only by chance have a kappa of 0", () => {
  const { kappa } = agreementOf(
    pairsOf([
      ["pass", "pass", 10],
      ["pass", "fail", 10],
      ["fail", "pass", 10],
      ["fail", "fail", 10],
    ]),
  );
  assert.equal(kappa, 0);
});

test("half of the answers come from cases whose tries disagreed, spread over the cases", () => {
  const rows = ["a", "b", "c", "d", "e", "f"].flatMap((id, index) =>
    [1, 2, 3, 4, 5].map((number) => ({
      run: "r",
      id,
      arm: "current",
      try: number,
      verdict: index < 3 && number === 1 ? "fail" : "pass",
    })),
  );
  const chosen = chooseAnswers(rows, 6);
  assert.deepEqual(
    chosen.map(({ id, mixed }) => `${id} ${mixed}`).toSorted((a, b) => a.localeCompare(b, "en")),
    ["a true", "b true", "c true", "d false", "e false", "f false"],
  );
  assert.deepEqual(chooseAnswers(rows.toReversed(), 6), chosen);
});
