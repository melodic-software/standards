export const FIRST_TRIES = 5;
export const RETEST_TRIES = 30;
const RETEST_FALL = 2;
const LOSS_FALL = 10;
const MARGIN_POINTS = -2;
const ONE_SIDED_95 = 1.6449;

const rate = ({ passes, tries }) => passes / tries;
const varianceOfRate = (count) => (rate(count) * (1 - rate(count))) / (count.tries - 1);
const fall = ({ current, proposed }) => current.passes - proposed.passes;

/**
 * `counts` holds one { current, proposed } per case that ran, each { passes, tries }.
 * Cases that did not run count as no difference, so the result is in points over all cases.
 */
export function compare(counts, totalCases) {
  let sum = 0;
  let variance = 0;
  for (const { current, proposed } of counts) {
    sum += rate(proposed) - rate(current);
    variance += varianceOfRate(proposed) + varianceOfRate(current);
  }
  const points = (100 * sum) / totalCases;
  return { points, lowerBound: points - (ONE_SIDED_95 * 100 * Math.sqrt(variance)) / totalCases };
}

export const needsRetest = (firstTries) => fall(firstTries) >= RETEST_FALL;
export const isLoss = (retest) => fall(retest) >= LOSS_FALL;

export function ships({ lowerBound }, retests) {
  return lowerBound > MARGIN_POINTS && !retests.some(isLoss);
}
