import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { createGrader } from "./agents.mjs";
import { fingerprint, loadCases } from "./cases.mjs";
import { readJsonLines } from "./history.mjs";
import { grade, runJobs } from "./runner.mjs";

const orderOf = (row) =>
  createHash("sha256").update([row.run, row.id, row.arm, row.try].join(" ")).digest("hex");

// Why: one answer of each group first, so that no single case fills the sample.
function takeSpread(groups, count) {
  return groups
    .flatMap((rows) =>
      rows
        .map((row) => ({ row, order: orderOf(row) }))
        .toSorted((a, b) => a.order.localeCompare(b.order, "en"))
        .map((entry, rank) => ({ ...entry, rank })),
    )
    .toSorted((a, b) => a.rank - b.rank || a.order.localeCompare(b.order, "en"))
    .slice(0, count)
    .map(({ row }) => row);
}

/** Half of the answers come from cases where the tries of one text got different verdicts. */
export function chooseAnswers(rows, count) {
  const groups = [...Map.groupBy(rows, (row) => `${row.id} ${row.arm}`).values()];
  const isMixed = (group) => new Set(group.map((row) => row.verdict)).size > 1;
  const half = Math.floor(count / 2);
  return [
    ...takeSpread(groups.filter(isMixed), half).map((row) => ({ ...row, mixed: true })),
    ...takeSpread(
      groups.filter((group) => !isMixed(group)),
      count - half,
    ).map((row) => ({ ...row, mixed: false })),
  ];
}

/** `kappa` is Cohen's kappa: the agreement beyond what both pass rates give by chance. */
export function agreementOf(pairs) {
  const share = (test) => pairs.filter(test).length / pairs.length;
  const agreement = share(({ first, second }) => first === second);
  const bothPass =
    share(({ first }) => first === "pass") * share(({ second }) => second === "pass");
  const bothFail =
    share(({ first }) => first === "fail") * share(({ second }) => second === "fail");
  const chance = bothPass + bothFail;
  return { agreement, kappa: chance === 1 ? 1 : (agreement - chance) / (1 - chance) };
}

function describe(pairs, planned, stopped) {
  const line = (name, list) => {
    if (list.length === 0) return `| ${name} | 0 | - | - |`;
    const { agreement, kappa } = agreementOf(list);
    return `| ${name} | ${list.length} | ${(100 * agreement).toFixed(1)} % | ${kappa.toFixed(2)} |`;
  };
  return [
    `# Second grader: ${[...new Set(pairs.map(({ secondModel }) => secondModel))].join(", ")}`,
    "",
    `${pairs.length} of ${planned} answers judged again${stopped ? `, stopped: ${stopped}` : ""}`,
    "",
    "| Answers | Count | Agreement | Cohen's kappa |",
    "| --- | --- | --- | --- |",
    line("All", pairs),
    line(
      "Tries disagreed",
      pairs.filter(({ mixed }) => mixed),
    ),
    line(
      "Tries agreed",
      pairs.filter(({ mixed }) => !mixed),
    ),
    "",
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      from: { type: "string" },
      out: { type: "string" },
      count: { type: "string", default: "120" },
      "grader-model": { type: "string", default: "sonnet" },
      workers: { type: "string", default: "2" },
    },
  });
  const cases = new Map(loadCases().map((entry) => [entry.id, entry]));
  const keyOf = (row) => [row.run, row.id, row.arm, row.try].join(" ");
  const answers = new Map(
    readJsonLines(path.join(values.from, "answers/answers.jsonl")).map((row) => [keyOf(row), row]),
  );
  const rows = readJsonLines(path.join(values.from, "results/results.jsonl"))
    .filter((row) => cases.has(row.id) && fingerprint(cases.get(row.id)) === row.case)
    .filter((row) => answers.has(keyOf(row)))
    .map((row) => ({ ...answers.get(keyOf(row)), ...row }));
  const ask = createGrader(values["grader-model"]);
  const pairs = [];
  const chosen = chooseAnswers(rows, Number(values.count));
  if (chosen.length < Number(values.count)) {
    throw new Error(`Only ${chosen.length} of ${values.count} answers are there to judge again.`);
  }
  const stopped = await runJobs(
    chosen,
    async (row) => {
      const graded = await grade(ask, cases.get(row.id), row.answer);
      if (graded.kind === "verdict") {
        const { verdict, reason, ...rest } = row;
        pairs.push({
          ...rest,
          first: verdict,
          firstReason: reason,
          second: graded.verdict,
          secondReason: graded.reason,
          secondModel: graded.model,
        });
      }
      return graded;
    },
    {
      workers: Number(values.workers),
      endsAt: Number.POSITIVE_INFINITY,
      onError: ({ id }, message) => console.error(`${id}: ${message}`),
    },
  );
  const summary = describe(pairs, chosen.length, stopped);
  mkdirSync(path.join(values.out, "results"), { recursive: true });
  mkdirSync(path.join(values.out, "answers"), { recursive: true });
  writeFileSync(
    path.join(values.out, "answers/graders.jsonl"),
    pairs.map((pair) => `${JSON.stringify(pair)}\n`).join(""),
  );
  writeFileSync(path.join(values.out, "results/summary.md"), summary);
  console.warn(summary);
  process.exitCode = pairs.length === chosen.length ? 0 : 3;
}

if (import.meta.main) await main();
