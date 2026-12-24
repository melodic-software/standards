import assert from "node:assert/strict";
import process from "node:process";

const SIZE_FACTOR = 4;
const LINEAR_GROWTH = SIZE_FACTOR;
const QUADRATIC_GROWTH = SIZE_FACTOR ** 2;
const GROWTH_LIMIT = Math.sqrt(LINEAR_GROWTH * QUADRATIC_GROWTH);
const LENGTH_TOLERANCE = 0.1;
const SAMPLE_MS = 5;
const MIN_ROUNDS = 3;
const MAX_ROUNDS = 10;
const NOISE_FREE_SAMPLE_MS = 1000;

function cpuMsPerScan(scan, content, scans) {
  const before = process.cpuUsage();
  for (let done = 0; done < scans; done += 1) scan(content);
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1000 / scans;
}

function scansForOneSample(scan, content) {
  let scans = 1;
  while (cpuMsPerScan(scan, content, scans) * scans < SAMPLE_MS) scans *= 2;
  return scans;
}

function assertLengthGrows(name, small, large) {
  const growth = large.length / small.length;
  assert.ok(
    Math.abs(growth - SIZE_FACTOR) <= LENGTH_TOLERANCE,
    `${name}: contentOfSize(size) is ${growth.toFixed(2)} times as long as contentOfSize(size / ${SIZE_FACTOR}), so their CPU times do not show how the scanner grows. ` +
      `Fix contentOfSize in this test: repeat the text as often as its argument says, so that the length grows ${SIZE_FACTOR} times. ` +
      "A higher tolerance or a removed case is not a fix.",
  );
}

export function assertLinearGrowth(label, { scanner, scan = scanner, contentOfSize, size }) {
  const name = `${scanner.name}, ${label}`;
  const small = contentOfSize(size / SIZE_FACTOR);
  const large = contentOfSize(size);
  assertLengthGrows(name, small, large);
  const largeScans = scansForOneSample(scan, small);
  const smallScansOfSameVolume = largeScans * SIZE_FACTOR;
  let smallMs = Number.POSITIVE_INFINITY;
  let largeMs = Number.POSITIVE_INFINITY;
  for (let round = 1; round <= MAX_ROUNDS; round += 1) {
    smallMs = Math.min(smallMs, cpuMsPerScan(scan, small, smallScansOfSameVolume));
    largeMs = Math.min(largeMs, cpuMsPerScan(scan, large, largeScans));
    if (round < MIN_ROUNDS) continue;
    if (largeMs <= GROWTH_LIMIT * smallMs) return;
    if (largeMs * largeScans > NOISE_FREE_SAMPLE_MS) break;
  }
  assert.fail(
    `${name}: ${SIZE_FACTOR} times the input took ${(largeMs / smallMs).toFixed(1)} times the CPU time (${smallMs.toFixed(2)} ms, then ${largeMs.toFixed(2)} ms). ` +
      `Linear growth is ${LINEAR_GROWTH} times, quadratic is ${QUADRATIC_GROWTH} times, and the limit is ${GROWTH_LIMIT} times. ` +
      `Fix ${scanner.name}, or the function it calls, so that it reads each character a fixed number of times: look for a regular expression that backtracks or starts again at every character, or a loop that reads the rest of the text for every match. ` +
      "A higher limit, a smaller input or a removed case is not a fix.",
  );
}
