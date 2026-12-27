import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluatePolicyRatchets,
  mergeEvaluations,
  resolvePolicyRatchetSettings,
} from "./lib/evaluator.mjs";

const WORKFLOW = ".github/workflows/sample.yml";
const NO_TIMEOUT = "jobs:\n  build:\n    runs-on: ubuntu-24.04\n";

function blockingRules(input) {
  return evaluatePolicyRatchets(input).blockingFindings.map((finding) => finding.rule);
}

function workflowOfLines(count) {
  const jobs = "jobs:\n  build:\n    timeout-minutes: 5\n";
  return `${jobs}${"\n".repeat(count - 4)}name: Sample\n`;
}

function advisoryRules(input) {
  return evaluatePolicyRatchets(input).advisoryFindings.map((finding) => finding.rule);
}

test("a contextBudgetsKb override keeps the default budgets it does not name", () => {
  const files = [{ path: "AGENTS.md", content: "x".repeat(9_000) }];
  assert.deepEqual(advisoryRules({ files, ratchets: { contextBudgetsKb: { prompts: 3 } } }), [
    "context-budget",
  ]);
  assert.deepEqual(
    advisoryRules({ files, ratchets: { contextBudgetsKb: { "AGENTS.md": 9 } } }),
    [],
  );
});

const linesOf = (count) => "x\n".repeat(count);

for (const path of ["AGENTS.md", "CLAUDE.md", "src/AGENTS.md"]) {
  test(`${path} is held to the shared line limit without any setting`, () => {
    assert.deepEqual(blockingRules({ files: [{ path, content: linesOf(200) }] }), []);
    assert.deepEqual(blockingRules({ files: [{ path, content: linesOf(201) }] }), [
      "context-budget",
    ]);
  });
}

test("a repository can raise or lower the shared line limit", () => {
  const withLimit = (maxLines, count) =>
    blockingRules({
      files: [{ path: "AGENTS.md", content: linesOf(count) }],
      ratchets: { contextBudgets: { "AGENTS.md": { maxLines } } },
    });
  assert.deepEqual(withLimit(250, 250), []);
  assert.deepEqual(withLimit(100, 101), ["context-budget"]);
});

test("the line limit leaves the advisory byte limit and its override in force", () => {
  const files = [{ path: "AGENTS.md", content: "x".repeat(3_000) }];
  assert.deepEqual(advisoryRules({ files }), []);
  assert.deepEqual(advisoryRules({ files, ratchets: { contextBudgetsKb: { "AGENTS.md": 2 } } }), [
    "context-budget",
  ]);
});

for (const path of ["CLAUDE.md", "src/AGENTS.md"]) {
  test(`a KB limit for ${path} wins over the shared byte limit`, () => {
    const files = [{ path, content: "x".repeat(3_000) }];
    const contextBudgets = { "AGENTS.md": { maxBytes: 9_000 } };
    assert.deepEqual(blockingRules({ files, ratchets: { contextBudgets } }), []);
    assert.deepEqual(
      advisoryRules({ files, ratchets: { contextBudgets, contextBudgetsKb: { [path]: 2 } } }),
      ["context-budget"],
    );
  });
}

for (const path of ["AGENTS.md", "CLAUDE.md", "src/AGENTS.md"]) {
  test(`a byte override for ${path} keeps the shared line limit`, () => {
    const files = [{ path, content: linesOf(201) }];
    const ratchets = { contextBudgets: { [path]: { maxBytes: 9_000 } } };
    assert.deepEqual(blockingRules({ files, ratchets }), ["context-budget"]);
  });
}

test("true and false turn a rule on and off", () => {
  const files = [{ path: WORKFLOW, content: NO_TIMEOUT }];
  assert.deepEqual(blockingRules({ files, ratchets: { requireJobTimeout: false } }), []);
  assert.deepEqual(blockingRules({ files, ratchets: { requireJobTimeout: true } }), [
    "require-job-timeout",
  ]);
});

test("requireShaPinsStrict stays a boolean", () => {
  assert.equal(
    resolvePolicyRatchetSettings({ requireShaPinsStrict: true }).requireShaPinsStrict,
    true,
  );
});

test("an unset mode takes the policy.json mode, and an explicit mode wins", () => {
  const files = [{ path: WORKFLOW, content: NO_TIMEOUT }];
  const unchanged = { files, baseFiles: files };
  assert.deepEqual(blockingRules(unchanged), ["require-job-timeout"]);
  assert.deepEqual(blockingRules({ ...unchanged, mode: "auto" }), ["require-job-timeout"]);
  assert.deepEqual(blockingRules({ ...unchanged, ratchets: { mode: "auto" } }), []);
  assert.deepEqual(blockingRules({ ...unchanged, mode: "advisory" }), []);
});

test("the workflow line cap ignores the final newline", () => {
  const atCap = workflowOfLines(500);
  assert.equal(atCap.split("\n").length, 501);
  assert.deepEqual(blockingRules({ files: [{ path: WORKFLOW, content: atCap }] }), []);
  assert.deepEqual(blockingRules({ files: [{ path: WORKFLOW, content: atCap.trimEnd() }] }), []);

  const overCap = evaluatePolicyRatchets({
    files: [{ path: WORKFLOW, content: workflowOfLines(501) }],
  });
  assert.deepEqual(
    overCap.blockingFindings.map((finding) => finding.rule),
    ["max-workflow-lines"],
  );
  assert.match(overCap.blockingFindings[0].message, /501 lines \(max 500\)/u);
});

const TWO_LIMITS = [
  {
    file: { path: "AGENTS.md", content: "one\ntwo\nthree\nfour\n" },
    settings: [2, 3].map((maxLines) => ({ contextBudgets: { "AGENTS.md": { maxLines } } })),
  },
  {
    file: { path: "AGENTS.md", content: "one\ntwo\nthree\nfour\n" },
    settings: [2, 3].map((maxBytes) => ({ contextBudgets: { "AGENTS.md": { maxBytes } } })),
  },
  {
    file: { path: "AGENTS.md", content: "x".repeat(9_000) },
    advisory: true,
    settings: [1, 2].map((budget) => ({ contextBudgetsKb: { "AGENTS.md": budget } })),
  },
  {
    file: { path: "src/a.js", content: "export function a(p, q, r, s) {}\n" },
    settings: [2, 3].map((maxParams) => ({ maxParams })),
  },
  {
    file: { path: WORKFLOW, content: workflowOfLines(20) },
    settings: [10, 11].map((maxWorkflowLines) => ({ maxWorkflowLines })),
  },
];

for (const { file, settings, advisory = false } of TWO_LIMITS) {
  test(`one finding is reported once under ${settings.map((s) => JSON.stringify(s)).join(" and ")}`, () => {
    const [base, head] = settings.map((ratchets) =>
      evaluatePolicyRatchets({ files: [file], ratchets }),
    );
    const bucket = advisory ? "advisoryFindings" : "blockingFindings";
    assert.notEqual(base[bucket][0].message, head[bucket][0].message);
    assert.deepEqual(mergeEvaluations(base, head)[bucket], base[bucket]);
  });
}

test("a merge keeps findings that share a line and drops advisories that the other side blocks", () => {
  const files = [{ path: "src/a.js", content: "const text = '\u202e and \u202e';\n" }];
  const advisory = evaluatePolicyRatchets({ files, mode: "advisory" });
  const enforcing = evaluatePolicyRatchets({ files });
  assert.equal(advisory.advisoryFindings.length, 2);
  const merged = mergeEvaluations(advisory, enforcing);
  assert.equal(merged.ok, false);
  assert.deepEqual(merged.advisoryFindings, []);
  assert.deepEqual(merged.blockingFindings, enforcing.blockingFindings);
});
