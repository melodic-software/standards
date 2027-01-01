import { fingerprint, gradingPrompt, messageFor } from "./cases.mjs";
import { FIRST_TRIES, needsRetest, RETEST_TRIES } from "./final-test.mjs";

const ARMS = ["current", "proposed"];
const ERRORS_IN_A_ROW = 5;
const AWS_KEY_ID =
  /(?<![A-Za-z0-9])(?:AKIA|ASIA|ABIA|ACCA|A3T[A-Z0-9])[A-Z0-9]{16}(?![A-Za-z0-9])/gu;
const AWS_SECRET_KEY =
  /(?<=secret_?access_?key["'`]?\s*[:=]\s*["'`]?)[a-z0-9/+]{16,}(?![\w/+=-])|(?<![\w/+-])[a-z0-9/+]{40}(?![\w/+=-])/giu;
const CHARACTERS_BETWEEN_KEYS = 200;

export function withoutInventedAwsKeys(text) {
  const ids = [...text.matchAll(AWS_KEY_ID)].map(({ index }) => index);
  return text
    .replaceAll(AWS_SECRET_KEY, (secret, index) =>
      ids.some((id) => Math.abs(id - index) <= CHARACTERS_BETWEEN_KEYS)
        ? "[example secret]"
        : secret,
    )
    .replaceAll(AWS_KEY_ID, "[example key]");
}

function readVerdict(text) {
  try {
    const { verdict, reason } = JSON.parse(
      text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1),
    );
    return ["pass", "fail"].includes(verdict)
      ? { verdict, reason: String(reason ?? "") }
      : undefined;
  } catch {
    return undefined;
  }
}

export async function grade(ask, entry, answer) {
  const reply = await ask({ message: gradingPrompt(entry, answer) });
  if (reply.kind !== "answer") return reply;
  const verdict = readVerdict(reply.text);
  return verdict
    ? { kind: "verdict", ...verdict, model: reply.model }
    : { kind: "error", message: `unreadable verdict: ${reply.text.slice(0, 200)}` };
}

function reasonToStop({ kind, message }, failedInARow) {
  if (kind === "limit") return `usage limit: ${message}`;
  return failedInARow >= ERRORS_IN_A_ROW
    ? `${ERRORS_IN_A_ROW} errors in a row: ${message}`
    : undefined;
}

/** Runs all jobs until one hits a usage limit, `overUsage` gives a reason, too many fail in a row, or the time is up. Gives the reason why it stopped. */
export async function runJobs(
  jobs,
  work,
  { workers, endsAt, onError, overUsage = () => undefined },
) {
  const waiting = [...jobs];
  let failedInARow = 0;
  let stopped;
  async function runNext() {
    const job = waiting.shift();
    const outcome = await work(job);
    failedInARow = outcome.kind === "error" ? failedInARow + 1 : 0;
    if (outcome.kind === "error") onError(job, outcome.message);
    stopped ??= reasonToStop(outcome, failedInARow);
  }
  async function worker() {
    while (waiting.length > 0 && !stopped) {
      stopped = Date.now() >= endsAt ? "deadline" : overUsage();
      if (!stopped) await runNext();
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  return stopped;
}

export function planJobs(cases, tries) {
  const pairs = cases.flatMap((entry) => tries.map((number) => ({ entry, try: number })));
  return shuffle(pairs).flatMap((pair) => shuffle(ARMS).map((arm) => ({ ...pair, arm })));
}

function shuffle(items) {
  return items
    .map((item) => ({ item, order: Math.random() }))
    .toSorted((a, b) => a.order - b.order)
    .map(({ item }) => item);
}

const range = (from, count) => Array.from({ length: count }, (_, index) => from + index);
export const firstTries = (count = FIRST_TRIES) => range(1, count);
const retestTries = range(FIRST_TRIES + 1, RETEST_TRIES);

const keyOf = (id, arm, number) => `${id} ${arm} ${number}`;

/** Skips what `rows` already holds, so a run goes on where it stopped. */
export function openJobs(cases, tries, rows) {
  const done = new Set(rows.map((row) => keyOf(row.id, row.arm, row.try)));
  return planJobs(cases, tries).filter((job) => !done.has(keyOf(job.entry.id, job.arm, job.try)));
}

/** One { current, proposed } per case that has all tries of both texts. */
export function countTries(cases, tries, rows) {
  const wanted = new Set(tries);
  const counted = Map.groupBy(
    rows.filter((row) => wanted.has(row.try)),
    (row) => `${row.id} ${row.arm}`,
  );
  return cases
    .map((entry) => {
      const [current, proposed] = ARMS.map((arm) => {
        const all = counted.get(`${entry.id} ${arm}`) ?? [];
        return { passes: all.filter((row) => row.verdict === "pass").length, tries: all.length };
      });
      return { entry, current, proposed };
    })
    .filter(({ current, proposed }) => Math.min(current.tries, proposed.tries) === tries.length);
}

export function createTrial({ askAgent, askGrader, texts, run, tested, addRow }) {
  return async function trial({ entry, arm, try: number }) {
    const started = Date.now();
    const reply = await askAgent({
      message: messageFor(entry),
      rules: texts[arm],
      files: entry.files,
    });
    if (reply.kind !== "answer") return reply;
    if (reply.model !== tested.model) {
      return { kind: "error", message: `answered by ${reply.model}, not by ${tested.model}` };
    }
    const agentSeconds = Math.round((Date.now() - started) / 1000);
    const graded = await grade(askGrader, entry, reply.text);
    if (graded.kind !== "verdict") return graded;
    const row = {
      run,
      ...tested,
      id: entry.id,
      case: fingerprint(entry),
      arm,
      try: number,
      verdict: graded.verdict,
      agentSeconds,
      seconds: Math.round((Date.now() - started) / 1000),
    };
    addRow(row, { answer: reply.text, reason: graded.reason });
    return graded;
  };
}

/** Runs the first tries, then the new tries of each case that fell. */
export async function runBothTexts({ cases, tries, rows, trial, options }) {
  const stopped = await runJobs(openJobs(cases, tries, rows), trial, options);
  const first = countTries(cases, tries, rows);
  const fell = first.filter(needsRetest).map(({ entry }) => entry);
  if (stopped || first.length < cases.length || tries.length !== FIRST_TRIES) {
    return { stopped, first, fell, retests: [] };
  }
  const stoppedLater = await runJobs(openJobs(fell, retestTries, rows), trial, options);
  return { stopped: stoppedLater, first, fell, retests: countTries(fell, retestTries, rows) };
}
