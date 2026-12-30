import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { parseArgs } from "node:util";

const DEFAULTS = new URL("../check-defaults/check-defaults.json", import.meta.url);
const MS_PER_SECOND = 1000;
const SIDES = ["base", "change"];

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function judge(results, { maxSlowdownSeconds, maxSlowdownPercent }) {
  const [base, change] = SIDES.map((side) =>
    results
      .filter(({ parameters }) => parameters.side.value === side)
      .map(({ summary }) => summary.time_wall_clock.median),
  );
  const seconds = median(change.map((time, pair) => time - base[pair]));
  const percent = (seconds / median(base)) * 100;
  return {
    base: median(base),
    change: median(change),
    seconds,
    percent,
    isSlower: seconds > maxSlowdownSeconds && percent > maxSlowdownPercent,
  };
}

function measure({ command, trees, prepare, pairs }) {
  const rounds = Array.from({ length: pairs }, (_, index) => index + 1).join(",");
  const { status, error, stdout } = spawnSync(
    "hyperfine",
    [
      ...["--runs", "1", "--style", "none", "--export-json", "-"],
      // Why: the list named first changes fastest, so base and change run in turn.
      ...["--parameter-list", "side", SIDES.join(","), "--parameter-list", "round", rounds],
      ...(prepare ? ["--prepare", prepare] : []),
      command,
    ],
    {
      cwd: trees,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: Number.POSITIVE_INFINITY,
    },
  );
  if (error) throw error;
  if (status !== 0) {
    throw new Error(
      `'${command}' was not timed; hyperfine says why above. Fix: run it in ${trees} and correct what it reports. Not a fix: leaving the command out.`,
    );
  }
  return JSON.parse(stdout).results;
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      trees: { type: "string", default: "." },
      prepare: { type: "string" },
      budget: { type: "string" },
    },
  });
  const [command] = positionals;
  const defaults = JSON.parse(readFileSync(DEFAULTS, "utf8"));
  const limits = defaults.commandTiming;
  const { base, change, seconds, percent, isSlower } = judge(
    measure({ command, pairs: limits.pairs, ...values }),
    limits,
  );
  process.stdout.write(
    `${command}: base ${base.toFixed(2)} s, change ${change.toFixed(2)} s, median difference of ${limits.pairs} pairs ${seconds.toFixed(3)} s (${percent.toFixed(1)} %). Limit: ${limits.maxSlowdownSeconds} s and ${limits.maxSlowdownPercent} %.\n`,
  );
  const budget = defaults[values.budget] / MS_PER_SECOND;
  if (change > budget)
    process.stdout.write(`NOTICE: this computer needs more than the ${budget} s budget.\n`);
  if (!isSlower) return;
  process.stderr.write(
    `${command}: this change makes it slower. Fix: find the step that got slower and make it faster. Not a fix: a higher limit in check-defaults.json or leaving a check out.\n`,
  );
  process.exitCode = 1;
}

if (import.meta.main) main();
