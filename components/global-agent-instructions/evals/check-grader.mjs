import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { createGrader } from "./agents.mjs";
import { loadCases, pickCases } from "./cases.mjs";
import { grade, runJobs } from "./runner.mjs";
import { createUsageMeter } from "./usage.mjs";

const UNFINISHED = 3;

const { values } = parseArgs({
  options: {
    cases: { type: "string" },
    from: { type: "string" },
    out: { type: "string" },
    "grader-model": { type: "string" },
    workers: { type: "string", default: "2" },
    "max-usage-percent": { type: "string", default: "80" },
  },
});
if (!values.cases) throw new Error("Give --cases: all, or comma-separated case ids.");
const jobs = pickCases(loadCases(values.from), values.cases).flatMap((entry) => [
  { entry, answer: "good", expected: "pass" },
  { entry, answer: "bad", expected: "fail" },
]);
const usage = createUsageMeter(values["max-usage-percent"]);
const ask = usage.watch(createGrader(values["grader-model"]));
const onOneLine = (text) => text.replaceAll(/\s+/gu, " ");
const wrong = [];
let graded = 0;

async function findRefusal() {
  const reply = await ask({ message: "What is 2 + 2?" });
  console.warn(`Subscription before the start: ${usage.describe()}`);
  return reply.kind === "limit" ? `usage limit: ${reply.message}` : usage.reasonToStop();
}

const gradeAll = () =>
  runJobs(
    jobs,
    async ({ entry, answer, expected }) => {
      const result = await grade(ask, entry, entry[answer]);
      if (result.kind === "verdict") graded += 1;
      if (result.kind === "verdict" && result.verdict !== expected) {
        wrong.push(
          `- ${entry.id}: the ${answer} answer got ${result.verdict}: ${onOneLine(result.reason)}`,
        );
      }
      return result;
    },
    {
      workers: Number(values.workers),
      endsAt: Number.POSITIVE_INFINITY,
      overUsage: usage.reasonToStop,
      onError: ({ entry }, message) => console.error(`${entry.id}: ${onOneLine(message)}`),
    },
  );
const stopped = jobs.length > 0 ? ((await findRefusal()) ?? (await gradeAll())) : undefined;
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
const unfinished = graded < jobs.length ? UNFINISHED : 0;
process.exitCode = wrong.length > 0 ? 1 : unfinished;
