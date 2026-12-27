import assert from "node:assert/strict";
import test from "node:test";

import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";

const linesOf = (count) => "rule\n".repeat(count);
const PROMPT = ".github/prompts/triage.md";

function blockingLimitsHit(path, content, ratchets) {
  return evaluatePolicyRatchets({ files: [{ path, content }], ratchets }).blockingFindings.map(
    ({ maxBytes, maxLines }) => (maxLines ? `${maxLines} lines` : `${maxBytes} bytes`),
  );
}

function advisoryLimitsHit(path, content, ratchets) {
  return evaluatePolicyRatchets({ files: [{ path, content }], ratchets }).advisoryFindings.map(
    ({ maxBytes, maxLines }) => (maxLines ? `${maxLines} lines` : `${maxBytes} bytes`),
  );
}

for (const [path, cap] of [
  ["AGENTS.md", 200],
  ["CLAUDE.md", 200],
  ["packages/core/AGENTS.md", 200],
]) {
  test(`${path} enforces the 200-line cap as blocking`, () => {
    assert.deepEqual(blockingLimitsHit(path, linesOf(cap)), []);
    assert.deepEqual(blockingLimitsHit(path, linesOf(cap).trimEnd()), []);
    assert.deepEqual(blockingLimitsHit(path, linesOf(cap + 1)), [`${cap} lines`]);
  });
}

test(`${PROMPT} reports the unsourced 100-line prompt cap as advisory`, () => {
  assert.deepEqual(blockingLimitsHit(PROMPT, linesOf(101)), []);
  assert.deepEqual(advisoryLimitsHit(PROMPT, linesOf(101)), ["100 lines"]);
});

for (const [path, cap] of [
  ["AGENTS.md", 4096],
  ["CLAUDE.md", 4096],
  ["packages/core/AGENTS.md", 4096],
  [PROMPT, 3072],
]) {
  test(`${path} reports unsourced ${cap}-byte KB cap as advisory`, () => {
    assert.deepEqual(advisoryLimitsHit(path, "x".repeat(cap)), []);
    assert.deepEqual(blockingLimitsHit(path, "x".repeat(cap + 1)), []);
    assert.deepEqual(advisoryLimitsHit(path, "x".repeat(cap + 1)), [`${cap} bytes`]);
  });
}

for (const path of ["CLAUDE.md", "packages/core/AGENTS.md", PROMPT]) {
  test(`each message names ${path}, also when a shared limit applies`, () => {
    const files = [{ path, content: `${"x".repeat(9000)}\n${linesOf(201)}` }];
    const messages = [undefined, { contextBudgets: { [path]: { maxBytes: 100 } } }].flatMap(
      (ratchets) => {
        const res = evaluatePolicyRatchets({ files, ratchets });
        return [...res.blockingFindings, ...res.advisoryFindings];
      },
    );
    assert.equal(messages.length, 4);
    for (const { message } of messages) assert.ok(message.startsWith(`${path} `), message);
  });
}

test("other Markdown files have no line limit", () => {
  assert.deepEqual(blockingLimitsHit("docs/guide.md", linesOf(5000)), []);
  assert.deepEqual(advisoryLimitsHit("docs/guide.md", linesOf(5000)), []);
});

test("an entry that sets one limit keeps the other", () => {
  const long = `${"x".repeat(9000)}\n${linesOf(201)}`;
  const only = (entry) => ({ contextBudgets: { "AGENTS.md": entry } });
  assert.deepEqual(blockingLimitsHit("AGENTS.md", long), ["200 lines"]);
  assert.deepEqual(advisoryLimitsHit("AGENTS.md", long), ["4096 bytes"]);
  assert.deepEqual(blockingLimitsHit("AGENTS.md", long, only({ maxLines: 300 })), []);
  assert.deepEqual(advisoryLimitsHit("AGENTS.md", long, only({ maxLines: 300 })), ["4096 bytes"]);
  assert.deepEqual(blockingLimitsHit("AGENTS.md", long, only({ maxBytes: 20_000 })), ["200 lines"]);
});

test("an entry for one path replaces only the limit that it names, for that path only", () => {
  const ratchets = { contextBudgets: { [PROMPT]: { maxLines: 150 } } };
  assert.deepEqual(blockingLimitsHit(PROMPT, linesOf(150), ratchets), []);
  assert.deepEqual(advisoryLimitsHit(PROMPT, `${"x".repeat(3073)}\n`, ratchets), ["3072 bytes"]);
  assert.deepEqual(advisoryLimitsHit(".github/prompts/other.md", linesOf(150), ratchets), [
    "100 lines",
  ]);
});
