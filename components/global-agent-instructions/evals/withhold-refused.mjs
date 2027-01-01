import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { readJsonLines } from "./history.mjs";

function hidingErrorText(place, work) {
  try {
    return work();
  } catch (error) {
    throw new Error(`${place}: ${error.name}`);
  }
}

function judge(file, scanLeak) {
  const kept = [];
  const refused = [];
  for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
    if (!line) continue;
    const place = `${path.basename(file)}, line ${index + 1}`;
    const { block } = hidingErrorText(`The scanner failed on ${place}`, () =>
      scanLeak(Buffer.from(line)),
    );
    if (!block) {
      kept.push(line);
      continue;
    }
    const {
      run,
      id,
      arm,
      try: number,
    } = hidingErrorText(`No JSON in ${place}`, () => JSON.parse(line));
    refused.push({ run, id, arm, try: number, rule: block });
  }
  return { file, kept, refused };
}

function describe(leftOut) {
  const rows = leftOut.map(
    ({ id, arm, try: number, rule }) => `| ${id} | ${arm} | ${number} | ${rule} |`,
  );
  return [
    "",
    `Answers left out of the stored answers, because the scanner refused them: ${leftOut.length}`,
    "",
    ...(rows.length > 0
      ? ["| Case | Text | Try | Rule of the scanner |", "| --- | --- | --- | --- |", ...rows, ""]
      : []),
  ].join("\n");
}

const { values } = parseArgs({ options: { out: { type: "string" }, scanner: { type: "string" } } });
const { scanLeak } = await import(pathToFileURL(path.resolve(values.scanner)).href);
if (typeof scanLeak !== "function") throw new Error(`${values.scanner} exports no scanLeak.`);
const answers = path.join(values.out, "answers");
const names = existsSync(answers)
  ? readdirSync(answers).filter((name) => name.endsWith(".jsonl"))
  : [];
const judged = names.map((name) => judge(path.join(answers, name), scanLeak));

const results = path.join(values.out, "results");
const record = path.join(results, "left-out.jsonl");
mkdirSync(results, { recursive: true });
for (const { file, kept, refused } of judged.filter((each) => each.refused.length > 0)) {
  appendFileSync(record, refused.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  writeFileSync(file, kept.map((line) => `${line}\n`).join(""));
}
const section = describe(readJsonLines(record));
appendFileSync(path.join(results, "summary.md"), section);
console.warn(section);
