import process from "node:process";
import { parseArgs } from "node:util";

import { createGrader } from "./agents.mjs";
import { loadCases } from "./cases.mjs";
import { grade, runJobs } from "./runner.mjs";

const { values } = parseArgs({
  options: {
    cases: { type: "string" },
    "grader-model": { type: "string" },
    workers: { type: "string", default: "2" },
  },
});
const wanted = new Set(values.cases.split(","));
const jobs = loadCases()
  .filter(({ id }) => wanted.has(id))
  .flatMap((entry) => [
    { entry, answer: "good", expected: "pass" },
    { entry, answer: "bad", expected: "fail" },
  ]);
const ask = createGrader(values["grader-model"]);
let wrong = 0;
const stopped = await runJobs(
  jobs,
  async ({ entry, answer, expected }) => {
    const graded = await grade(ask, entry, entry[answer]);
    if (graded.kind === "verdict" && graded.verdict !== expected) {
      wrong += 1;
      console.error(`${entry.id}: the ${answer} answer got ${graded.verdict}: ${graded.reason}`);
    }
    return graded;
  },
  {
    workers: Number(values.workers),
    endsAt: Number.POSITIVE_INFINITY,
    onError({ entry }, message) {
      wrong += 1;
      console.error(`${entry.id}: ${message}`);
    },
  },
);
console.warn(
  `${jobs.length} known answers, ${wrong} not graded as expected${stopped ? `, stopped: ${stopped}` : ""}`,
);
process.exitCode = wrong > 0 || stopped ? 1 : 0;
