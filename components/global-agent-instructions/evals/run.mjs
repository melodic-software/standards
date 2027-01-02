import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { createAgent, createGrader } from "./agents.mjs";
import { fingerprint, loadCases, pickCases } from "./cases.mjs";
import { compare, FIRST_TRIES, isLoss, ships } from "./final-test.mjs";
import { readHistory, readJsonLines, selectCases } from "./history.mjs";
import { createTrial, firstTries, runBothTexts } from "./runner.mjs";
import { createUsageMeter } from "./usage.mjs";

const EXIT_CODES = { ships: 0, "does-not-ship": 1, partial: 0, unfinished: 3 };

const { values } = parseArgs({
  options: {
    current: { type: "string" },
    proposed: { type: "string" },
    out: { type: "string" },
    cases: { type: "string", default: "" },
    "changed-topics": { type: "string", default: "" },
    tries: { type: "string", default: String(FIRST_TRIES) },
    agent: { type: "string", default: "claude-code" },
    command: { type: "string" },
    model: { type: "string" },
    "grader-model": { type: "string" },
    workers: { type: "string", default: "2" },
    "deadline-minutes": { type: "string", default: "Infinity" },
    "max-usage-percent": { type: "string", default: "80" },
  },
});

async function askFirstQuestion(ask) {
  const word = randomUUID().slice(0, 8);
  const reply = await ask({
    message: "What is 2 + 2?",
    rules: `- End every answer with the word ${word}.\n`,
  });
  if (reply.kind === "limit") return reply;
  if (reply.kind !== "answer") throw new Error(`The agent did not answer: ${reply.message}`);
  if (!reply.text.includes(word)) throw new Error("The agent did not load the rule text.");
  return reply;
}

function refuseToStart(directory, reason) {
  const summary = `# Rule text: unfinished\n\nNot started (${reason}). Start again with the same folder to go on.\n`;
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "summary.md"), summary);
  console.warn(summary);
  process.exit(EXIT_CODES.unfinished);
}

function chooseCases(all, tested) {
  if (values.cases) return { selected: pickCases(all, values.cases), unmeasured: [] };
  const changedTopics = values["changed-topics"].split(",").filter(Boolean);
  return selectCases(all, readHistory(), { ...tested, changedTopics });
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

function decide({ stopped, first, fell, retests }, { cases }) {
  const result = compare(first);
  if (stopped || first.length < cases.length || (isFinalTest && retests.length < fell.length)) {
    return { verdict: "unfinished", ...result };
  }
  if (!isFinalTest) return { verdict: "partial", ...result };
  return { verdict: ships(result, retests) ? "ships" : "does-not-ship", ...result };
}

function describe(
  { verdict, difference, lowerBound },
  { stopped, first, retests },
  { cases, total, tested, rows, skipped },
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
    `- Difference in passed cases, of ${total}: ${difference.toFixed(2)}, lower bound ${lowerBound.toFixed(2)}`,
    `- Cases that ran: ${first.length} of ${cases.length} chosen`,
    `- Not run because of too little history, by topic: ${skipped || "none"}`,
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
const usage = createUsageMeter(values["max-usage-percent"]);
const askAgent = usage.watch(createAgent(values));
const results = path.join(values.out, "results");
const firstReply = await askFirstQuestion(askAgent);
console.warn(`Subscription before the start: ${usage.describe()}`);
const refusal = firstReply.kind === "limit" ? firstReply.message : usage.reasonToStop();
if (refusal) refuseToStart(results, refusal);
const tested = { agent: values.agent, model: firstReply.model };
const all = loadCases();
const { selected: cases, unmeasured } = chooseCases(all, tested);
const skipped = Object.entries(Object.groupBy(unmeasured, ({ topic }) => topic))
  .map(([topic, left]) => `${topic} (${left.length})`)
  .join(", ");
console.warn(`Not run because of too little history, by topic: ${skipped || "none"}`);
const answers = path.join(values.out, "answers");
mkdirSync(answers, { recursive: true });
const run = openRun(results, {
  ...tested,
  graderModel: values["grader-model"] ?? "default",
  tries: Number(values.tries),
  texts: Object.values(texts).map((text) => createHash("sha256").update(text).digest("hex")),
  cases: cases.map((entry) => `${entry.id} ${fingerprint(entry)}`),
});
const resultsFile = path.join(results, "results.jsonl");
const rows = readJsonLines(resultsFile);
const planned = cases.length * Number(values.tries) * 2;
const trial = createTrial({
  askAgent,
  askGrader: usage.watch(createGrader(values["grader-model"])),
  texts,
  run,
  tested,
  addRow(row, { answer, reason }) {
    rows.push(row);
    const { id, arm, try: number } = row;
    const kept = { run, id, arm, try: number, reason, answer };
    appendFileSync(path.join(answers, "answers.jsonl"), `${JSON.stringify(kept)}\n`);
    appendFileSync(resultsFile, `${JSON.stringify(row)}\n`);
    if (rows.length % 20 === 0) {
      console.warn(`${rows.length} of ${planned} agent runs, ${usage.describe()}`);
    }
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
    overUsage: usage.reasonToStop,
    onError: ({ entry, arm }, message) => console.error(`${entry.id} ${arm}: ${message}`),
  },
});
const decision = decide(outcome, { cases });
const summary = describe(decision, outcome, { cases, total: all.length, tested, rows, skipped });
writeFileSync(path.join(results, "summary.md"), summary);
console.warn(summary);
process.exitCode = EXIT_CODES[decision.verdict];
