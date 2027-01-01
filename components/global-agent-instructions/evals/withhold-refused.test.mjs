import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const SCRIPT = path.join(import.meta.dirname, "withhold-refused.mjs");
const SUSPICIOUS = ["AKIA", "IOSFODNN7", "ABCDEFG"].join("");
const REFUSES_SUSPICIOUS = `export const scanLeak = (bytes) =>
  bytes.toString("utf8").includes(${JSON.stringify(SUSPICIOUS)}) ? { block: "AWS access key", credential: true } : {};`;
const FAILS_ON_SUSPICIOUS = `export const scanLeak = (bytes) => {
  const text = bytes.toString("utf8");
  if (text.includes(${JSON.stringify(SUSPICIOUS)})) throw new TypeError(text);
  return {};
};`;

const row = (id, { answer = "fine", reason = "good" } = {}) => ({
  run: "r",
  id,
  arm: "proposed",
  try: 3,
  reason,
  answer,
});
const toLines = (rows) => rows.map((each) => `${JSON.stringify(each)}\n`).join("");

function withhold({ answers, earlier, scanner = REFUSES_SUSPICIOUS }) {
  const folder = mkdtempSync(path.join(tmpdir(), "withhold-"));
  const at = (name) => path.join(folder, name);
  const verdicts = toLines([{ id: "verdicts stay" }]);
  try {
    mkdirSync(at("results"));
    mkdirSync(at("answers"));
    writeFileSync(at("results/summary.md"), "# Rule text: ships\n");
    writeFileSync(at("results/results.jsonl"), verdicts);
    if (earlier) writeFileSync(at("results/left-out.jsonl"), toLines(earlier));
    writeFileSync(at("answers/answers.jsonl"), answers);
    if (scanner) writeFileSync(at("scanner.mjs"), scanner);
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [SCRIPT, "--out", folder, "--scanner", at("scanner.mjs")],
      { encoding: "utf8" },
    );
    const summary = readFileSync(at("results/summary.md"), "utf8");
    assert.equal(readFileSync(at("results/results.jsonl"), "utf8"), verdicts);
    assert.ok(![stdout, stderr, summary].some((text) => text.includes(SUSPICIOUS)));
    return { status, summary, kept: readFileSync(at("answers/answers.jsonl"), "utf8") };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("only the refused answer is left out, and the summary names it without its text", () => {
  for (const suspicious of [
    { answer: `Use ${SUSPICIOUS}.` },
    { reason: `It has ${SUSPICIOUS}.` },
  ]) {
    const { status, summary, kept } = withhold({
      answers: toLines([row("a"), row("b", suspicious), row("c")]),
    });
    assert.equal(status, 0);
    assert.equal(kept, toLines([row("a"), row("c")]));
    assert.match(summary, /^# Rule text: ships\n/u);
    assert.match(summary, /refused them: 1\n/u);
    assert.match(summary, /\| b \| proposed \| 3 \| AWS access key \|/u);
  }
});

test("the summary of a continued run still counts the answers that were left out before", () => {
  const { summary } = withhold({
    answers: toLines([row("b", { answer: SUSPICIOUS })]),
    earlier: [{ run: "r", id: "a", arm: "current", try: 1, rule: "private key" }],
  });
  assert.match(summary, /refused them: 2\n/u);
  assert.match(summary, /\| a \| current \| 1 \| private key \|/u);
});

test("nothing is left out when the scanner refuses nothing", () => {
  const answers = toLines([row("a"), row("b")]);
  const { status, summary, kept } = withhold({ answers });
  assert.deepEqual([status, kept], [0, answers]);
  assert.match(summary, /refused them: 0\n$/u);
});

test("a scanner that fails, is missing or cannot judge fails the step and changes nothing", () => {
  const answers = toLines([row("a"), row("b", { answer: SUSPICIOUS })]);
  for (const scanner of [
    FAILS_ON_SUSPICIOUS,
    null,
    "export const other = 1;",
    "export const scanLeak = () => undefined;",
  ]) {
    const { status, summary, kept } = withhold({ answers, scanner });
    assert.deepEqual([status, kept, summary], [1, answers, "# Rule text: ships\n"]);
  }
});

test("a refused line that is cut off fails the step, and the error does not repeat it", () => {
  const { status } = withhold({ answers: `{"answer": ${SUSPICIOUS}` });
  assert.equal(status, 1);
});
