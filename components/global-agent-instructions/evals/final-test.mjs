export const FIRST_TRIES = 5;
export const RETEST_TRIES = 30;
const RETEST_FALL = 2;
const LOSS_FALL = 10;
const MARGIN_CASES = -6;
const ONE_SIDED_95 = 1.6449;

const rate = ({ passes, tries }) => passes / tries;
const varianceOfRate = (count) => (rate(count) * (1 - rate(count))) / (count.tries - 1);
const fall = ({ current, proposed }) => current.passes - proposed.passes;

/**
 * `counts` holds one { current, proposed } per case that ran, each { passes, tries }.
 * The result is in cases, so more cases in the suite don't loosen the limit.
 */
export function compare(counts) {
  let sum = 0;
  let variance = 0;
  for (const { current, proposed } of counts) {
    sum += rate(proposed) - rate(current);
    variance += varianceOfRate(proposed) + varianceOfRate(current);
  }
  return { difference: sum, lowerBound: sum - ONE_SIDED_95 * Math.sqrt(variance) };
}

export const needsRetest = (firstTries) => fall(firstTries) >= RETEST_FALL;
export const isLoss = (retest) => fall(retest) >= LOSS_FALL;

export function ships({ lowerBound }, retests) {
  return lowerBound > MARGIN_CASES && !retests.some(isLoss);
}
