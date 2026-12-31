import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { createAgent, createGrader } from "./agents.mjs";
import { loadCases } from "./cases.mjs";
import { compare, FIRST_TRIES, isLoss, ships } from "./final-test.mjs";
import { readHistory, readJsonLines, selectCases } from "./history.mjs";
import { createTrial, firstTries, runBothTexts } from "./runner.mjs";

const EXIT_CODES = { ships: 0, "does-not-ship": 1, partial: 0, unfinished: 3 };

const { values } = parseArgs({
  options: {
    current: { type: "string" },
    proposed: { type: "string" },
    out: { type: "string" },
    cases: { type: "string", default: "" },
    tries: { type: "string", default: String(FIRST_TRIES) },
    agent: { type: "string", default: "claude-code" },
    command: { type: "string" },
    model: { type: "string" },
    "grader-model": { type: "string" },
    workers: { type: "string", default: "2" },
    "deadline-minutes": { type: "string", default: "Infinity" },
  },
});

// Why: an agent that ignores the rule text would make both texts look equal.
async function readServedModel(ask) {
  const word = randomUUID().slice(0, 8);
  const reply = await ask({
    message: "What is 2 + 2?",
    rules: `- End every answer with the word ${word}.\n`,
  });
  if (reply.kind !== "answer") throw new Error(`The agent did not answer: ${reply.message}`);
  if (!reply.text.includes(word)) throw new Error("The agent did not load the rule text.");
  return reply.model;
}

function chooseCases(all, tested) {
  if (values.cases === "all") return all;
  if (!values.cases) return selectCases(all, readHistory(), tested);
  const wanted = new Set(values.cases.split(","));
  const chosen = all.filter(({ id }) => wanted.has(id));
  if (chosen.length !== wanted.size) throw new Error("--cases names a case that does not exist.");
  return chosen;
}

function openRun(directory, inputs) {
  const file = path.join(directory, "run.json");
  mkdirSync(directory, { recursive: true });
  if (!existsSync(file)) {
    writeFileSync(file, `${JSON.stringify({ run: randomUUID(), ...inputs }, null, 2)}\n`);
  }
  const { run, ...earlier } = JSON.parse(readFileSync(file, "utf8"));
  if (JSON.stringify(earlier) !== JSON.stringify(inputs)) {
    throw new Error(`${file} belongs to a run with other texts, cases, tries, agent or model.`);
  }
  return run;
}

function decide({ stopped, first, fell, retests }, { cases, total }) {
  const result = compare(first, total);
  if (stopped || first.length < cases.length || (isFinalTest && retests.length < fell.length)) {
    return { verdict: "unfinished", ...result };
  }
  if (!isFinalTest) return { verdict: "partial", ...result };
  return { verdict: ships(result, retests) ? "ships" : "does-not-ship", ...result };
}

function describe(
  { verdict, points, lowerBound },
  { stopped, first, retests },
  { cases, total, tested, rows },
) {
  const list = (counts) =>
    counts.map(({ entry, current, proposed }) => {
      const size = `of ${current.tries}`;
      return `| ${entry.id} | ${current.passes} ${size} | ${proposed.passes} ${size} |`;
    });
  const changed = first.filter(({ current, proposed }) => current.passes !== proposed.passes);
  return [
    `# Rule text: ${verdict}`,
    "",
    ...(stopped
      ? [`Stopped early (${stopped}). Start again with the same folder to go on.`, ""]
      : []),
    `- Difference over all ${total} cases: ${points.toFixed(2)} points, lower bound ${lowerBound.toFixed(2)}`,
    `- Cases that ran: ${first.length} of ${cases.length} chosen`,
    `- Agent runs: ${rows.length}, agent: ${tested.agent}, model: ${tested.model}`,
    `- Cases with a loss that a retest confirmed: ${retests.filter(isLoss).length} of ${retests.length} retested`,
    "",
    "| Case | Current text | Proposed text |",
    "| --- | --- | --- |",
    ...list(changed),
    ...(retests.length > 0
      ? ["", "| Retest | Current text | Proposed text |", "| --- | --- | --- |"]
      : []),
    ...list(retests),
    "",
  ].join("\n");
}

const isFinalTest = Number(values.tries) === FIRST_TRIES && ["", "all"].includes(values.cases);
const texts = {
  current: readFileSync(values.current, "utf8"),
  proposed: readFileSync(values.proposed, "utf8"),
};
const endsAt = Date.now() + Number(values["deadline-minutes"]) * 60_000;
const askAgent = createAgent(values);
const tested = { agent: values.agent, model: await readServedModel(askAgent) };
const all = loadCases();
const cases = chooseCases(all, tested);
const run = openRun(values.out, {
  ...tested,
  graderModel: values["grader-model"] ?? "default",
  tries: Number(values.tries),
  texts: Object.values(texts).map((text) => createHash("sha256").update(text).digest("hex")),
  cases: cases.map(({ id }) => id),
});
const resultsFile = path.join(values.out, "results.jsonl");
const rows = readJsonLines(resultsFile);
const planned = cases.length * Number(values.tries) * 2;
const trial = createTrial({
  askAgent,
  askGrader: createGrader(values["grader-model"]),
  texts,
  run,
  tested,
  addRow(row) {
    rows.push(row);
    appendFileSync(resultsFile, `${JSON.stringify(row)}\n`);
    if (rows.length % 20 === 0) console.warn(`${rows.length} of ${planned} agent runs`);
  },
});
const outcome = await runBothTexts({
  cases,
  tries: firstTries(Number(values.tries)),
  rows,
  trial,
  options: {
    workers: Number(values.workers),
    endsAt,
    onError: ({ entry, arm }, message) => console.error(`${entry.id} ${arm}: ${message}`),
  },
});
const decision = decide(outcome, { cases, total: all.length });
const summary = describe(decision, outcome, { cases, total: all.length, tested, rows });
writeFileSync(path.join(values.out, "summary.md"), summary);
console.warn(summary);
process.exitCode = EXIT_CODES[decision.verdict];
