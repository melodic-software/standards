import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { fingerprint, loadCases } from "./cases.mjs";

const HISTORY = path.join(import.meta.dirname, "history.jsonl");

export function readJsonLines(file) {
  return existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
}

function stateOf(count) {
  if (!count) return "never-ran";
  return Math.min(count.passes, count.tries - count.passes) >= 2 ? "tells-apart" : "steady";
}

/** Results of another agent or model, or of an earlier wording of the case, do not count. */
export function statesOf(cases, history, { agent, model }) {
  const counts = new Map(
    history
      .filter((line) => line.agent === agent && line.model === model)
      .map((line) => [`${line.id} ${line.case}`, line]),
  );
  return new Map(
    cases.map((entry) => [entry.id, stateOf(counts.get(`${entry.id} ${fingerprint(entry)}`))]),
  );
}

/** The cases that are known to tell texts apart, and every case of `changedTopics`, the file names of the changed rules without `.json`. */
export function selectCases(cases, history, { changedTopics, ...tested }) {
  const topics = new Set(changedTopics);
  if (topics.size === 0) {
    throw new Error("No topic was named. Name those of the changed rules, or run all cases.");
  }
  const unknown = [...topics].filter((name) => !cases.some(({ topic }) => topic === name));
  if (unknown.length > 0) throw new Error(`No case file has the name ${unknown.join(", ")}.`);
  const states = statesOf(cases, history, tested);
  const neverRan = cases.filter(({ id }) => states.get(id) === "never-ran");
  if (neverRan.length > cases.length / 2) {
    throw new Error(
      `${neverRan.length} of ${cases.length} cases never ran on ${tested.agent} with ${tested.model}. Run all cases.`,
    );
  }
  return cases.filter(({ id, topic }) => topics.has(topic) || states.get(id) === "tells-apart");
}

export function addResults(cases, history, rows) {
  const current = new Map(cases.map((entry) => [entry.id, fingerprint(entry)]));
  const counts = new Map();
  const add = ({ agent, model, id, case: print, passes, tries, runs }) => {
    if (current.get(id) !== print) return;
    const key = JSON.stringify([agent, model, id]);
    const sum = counts.get(key) ?? { agent, model, id, case: print, passes: 0, tries: 0, runs: [] };
    counts.set(key, {
      ...sum,
      passes: sum.passes + passes,
      tries: sum.tries + tries,
      runs: [...new Set([...sum.runs, ...runs])].toSorted((a, b) => a.localeCompare(b, "en")),
    });
  };
  const known = new Set(history.flatMap(({ runs }) => runs));
  for (const line of history) add(line);
  for (const row of rows) {
    if (known.has(row.run)) throw new Error(`The history already holds run ${row.run}.`);
    add({ ...row, passes: row.verdict === "pass" ? 1 : 0, tries: 1, runs: [row.run] });
  }
  return [...counts.values()].toSorted(
    (a, b) =>
      a.agent.localeCompare(b.agent, "en") ||
      a.model.localeCompare(b.model, "en") ||
      a.id.localeCompare(b.id, "en"),
  );
}

export const readHistory = () => readJsonLines(HISTORY);

if (import.meta.main) {
  const { positionals } = parseArgs({ allowPositionals: true });
  const cases = loadCases();
  const history = addResults(
    cases,
    readHistory(),
    positionals.flatMap((file) => readJsonLines(file)),
  );
  writeFileSync(HISTORY, history.map((line) => `${JSON.stringify(line)}\n`).join(""));
  for (const lines of Map.groupBy(history, (line) => `${line.agent} ${line.model}`).values()) {
    const { agent, model } = lines[0];
    const states = [...statesOf(cases, history, { agent, model }).values()];
    const tally = Object.entries(Object.groupBy(states, (state) => state));
    console.warn(
      `${agent}, ${model}: ${tally.map(([state, all]) => `${all.length} ${state}`).join(", ")}`,
    );
  }
}
