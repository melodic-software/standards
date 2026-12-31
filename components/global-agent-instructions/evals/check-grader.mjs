import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { createGrader } from "./agents.mjs";
import { loadCases, pickCases } from "./cases.mjs";
import { grade, runJobs } from "./runner.mjs";

const { values } = parseArgs({
  options: {
    cases: { type: "string" },
    out: { type: "string" },
    "grader-model": { type: "string" },
    workers: { type: "string", default: "2" },
  },
});
if (!values.cases) throw new Error("Give --cases: all, or comma-separated case ids.");
const jobs = pickCases(loadCases(), values.cases).flatMap((entry) => [
  { entry, answer: "good", expected: "pass" },
  { entry, answer: "bad", expected: "fail" },
]);
const ask = createGrader(values["grader-model"]);
const wrong = [];
let graded = 0;
const stopped = await runJobs(
  jobs,
  async ({ entry, answer, expected }) => {
    const result = await grade(ask, entry, entry[answer]);
    if (result.kind === "verdict") graded += 1;
    if (result.kind === "verdict" && result.verdict !== expected) {
      wrong.push(`- ${entry.id}: the ${answer} answer got ${result.verdict}: ${result.reason}`);
    }
    return result;
  },
  {
    workers: Number(values.workers),
    endsAt: Number.POSITIVE_INFINITY,
    onError: ({ entry }, message) => console.error(`${entry.id}: ${message}`),
  },
);
const summary = [
  "# Grader on known answers",
  "",
  `${graded} of ${jobs.length} known answers graded, ${wrong.length} not as expected${stopped ? `, stopped: ${stopped}` : ""}`,
  "",
  ...wrong,
  "",
].join("\n");
const results = path.join(values.out, "results");
mkdirSync(results, { recursive: true });
writeFileSync(path.join(results, "summary.md"), summary);
console.warn(summary);
process.exitCode = wrong.length > 0 || graded < jobs.length ? 1 : 0;
