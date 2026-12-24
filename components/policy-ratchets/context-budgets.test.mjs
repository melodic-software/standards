import assert from "node:assert/strict";
import test from "node:test";

import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";

const linesOf = (count) => "rule\n".repeat(count);
const PROMPT = ".github/prompts/triage.md";

function limitsHit(path, content, ratchets) {
  return evaluatePolicyRatchets({ files: [{ path, content }], ratchets }).blockingFindings.map(
    ({ maxBytes, maxLines }) => (maxLines ? `${maxLines} lines` : `${maxBytes} bytes`),
  );
}

for (const [path, cap] of [
  ["AGENTS.md", 200],
  ["CLAUDE.md", 200],
  ["packages/core/AGENTS.md", 200],
  [PROMPT, 100],
]) {
  test(`${path} may have ${cap} lines and no more`, () => {
    assert.deepEqual(limitsHit(path, linesOf(cap)), []);
    assert.deepEqual(limitsHit(path, linesOf(cap).trimEnd()), []);
    assert.deepEqual(limitsHit(path, linesOf(cap + 1)), [`${cap} lines`]);
  });
}

for (const [path, cap] of [
  ["AGENTS.md", 8192],
  ["CLAUDE.md", 8192],
  ["packages/core/AGENTS.md", 8192],
  [PROMPT, 3072],
]) {
  test(`${path} may have ${cap} bytes and no more`, () => {
    assert.deepEqual(limitsHit(path, "x".repeat(cap)), []);
    assert.deepEqual(limitsHit(path, "x".repeat(cap + 1)), [`${cap} bytes`]);
  });
}

for (const path of ["CLAUDE.md", "packages/core/AGENTS.md", PROMPT]) {
  test(`each message names ${path}, also when a shared limit applies`, () => {
    const files = [{ path, content: `${"x".repeat(9000)}\n${linesOf(201)}` }];
    const messages = [undefined, { contextBudgets: { [path]: { maxBytes: 100 } } }].flatMap(
      (ratchets) => evaluatePolicyRatchets({ files, ratchets }).blockingFindings,
    );
    assert.equal(messages.length, 4);
    for (const { message } of messages) assert.ok(message.startsWith(`${path} `), message);
  });
}

test("other Markdown files have no line limit", () => {
  assert.deepEqual(limitsHit("docs/guide.md", linesOf(5000)), []);
});

test("an entry that sets one limit keeps the other", () => {
  const long = `${"x".repeat(9000)}\n${linesOf(201)}`;
  const only = (entry) => ({ contextBudgets: { "AGENTS.md": entry } });
  assert.deepEqual(limitsHit("AGENTS.md", long), ["200 lines", "8192 bytes"]);
  assert.deepEqual(limitsHit("AGENTS.md", long, only({ maxLines: 300 })), ["8192 bytes"]);
  assert.deepEqual(limitsHit("AGENTS.md", long, only({ maxBytes: 20_000 })), ["200 lines"]);
});

test("an entry for one path replaces only the limit that it names, for that path only", () => {
  const ratchets = { contextBudgets: { [PROMPT]: { maxLines: 150 } } };
  assert.deepEqual(limitsHit(PROMPT, linesOf(150), ratchets), []);
  assert.deepEqual(limitsHit(PROMPT, `${"x".repeat(3073)}\n`, ratchets), ["3072 bytes"]);
  assert.deepEqual(limitsHit(".github/prompts/other.md", linesOf(150), ratchets), ["100 lines"]);
});
