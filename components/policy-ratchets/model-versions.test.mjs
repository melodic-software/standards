import assert from "node:assert/strict";
import test from "node:test";

import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";

const PAGE = "docs/page.md";
const OLD = "Opus 9.1 reviews the change.\n";

function evaluate(head, base, { file = PAGE, mode = "enforcing" } = {}) {
  return evaluatePolicyRatchets({
    files: [{ path: file, content: head }],
    ...(base === undefined ? {} : { baseFiles: [{ path: file, content: base }] }),
    mode,
  });
}

const blockedLines = (result) => result.blockingFindings.map(({ rule, line }) => [rule, line]);

for (const [name, head, base, lines] of [
  ["a name in a changed line of clean text", "Use Opus 9.\n", "Use opus.\n", [1]],
  ["a newer version in an old line", "Opus 9.2 reviews the change.\n", OLD, [1]],
  ["one more use of an old name", `Ask Opus 9.1.\n${OLD}`, OLD, [1]],
]) {
  test(`blocks ${name}`, () => {
    const result = evaluate(head, base);
    assert.deepEqual(
      blockedLines(result),
      lines.map((line) => ["model-version", line]),
    );
    assert.match(result.blockingFindings[0].message, /\. Fix: \S.*\. Not a fix: \S.*\.$/u);
  });
}

for (const [name, head, base] of [
  ["an unchanged file with old names", OLD, OLD],
  ["an edit of an old line that keeps its name", "Opus 9.1 reviews each change.\n", OLD],
  ["an old line that moves", `Intro.\n\n${OLD}`, OLD],
  ["a name without a version", `Use opus.\n${OLD}`, OLD],
]) {
  test(`says nothing about ${name}`, () => {
    const { blockingFindings, advisoryFindings } = evaluate(head, base);
    assert.deepEqual([blockingFindings, advisoryFindings], [[], []]);
  });
}

test("a new file is compared with nothing, and a run without a base reports nothing", () => {
  const files = [{ path: PAGE, content: OLD }];
  assert.deepEqual(blockedLines(evaluatePolicyRatchets({ files, baseFiles: [] })), [
    ["model-version", 1],
  ]);
  assert.deepEqual(evaluate(OLD).blockingFindings, []);
});

test("advisory mode warns, and excluded paths stay out", () => {
  const advisory = evaluate(OLD, "", { mode: "advisory" });
  assert.equal(advisory.ok, true);
  assert.deepEqual(
    advisory.advisoryFindings.map(({ rule, severity }) => [rule, severity]),
    [["model-version", "warning"]],
  );
  for (const file of ["CHANGELOG.md", ".changes/a/fix.md", "sources/docs/card.md", "a_test.go"]) {
    assert.deepEqual(evaluate(OLD, "", { file }).blockingFindings, []);
  }
});

test("the live files of a plugin named evals are read, and eval cases, ID probes and records are not", () => {
  const added = (file) => blockedLines(evaluate("claude-opus-9-1\n", "", { file })).length;
  for (const file of [
    "plugins/evals/long-tasks/arms/opus-high.json",
    "plugins/evals/skills/plugin-eval/SKILL.md",
    "plugins/evals/.claude-plugin/plugin.json",
    "plugins/a/skills/evals/SKILL.md",
    "plugins/a/skills/behavior-probes/cases/rule-matching/other/settings.json",
  ]) {
    assert.equal(added(file), 1, file);
  }
  for (const file of [
    "evals/a.json",
    "plugins/a/evals/b/case.yaml",
    "plugins/evals/evals/b/case.yaml",
    "plugins/evals/skills/plugin-eval/evals/evals.json",
    "scripts/skills/a/evals/evals.json",
    "plugins/evals/long-tasks/tasks/b/fixture/settings.json",
    "plugins/a/skills/behavior-probes/cases/rule-matching/agent-model-haiku-id-denied/expect.json",
    "plugins/a/skills/b/reference/records.md",
  ]) {
    assert.equal(added(file), 0, file);
  }
});

test("a line that must name the version is cleared as the message says", () => {
  const workflow = ".github/workflows/a.yml";
  const step = "          claude --model claude-opus-9-1\n";
  const marker = `${["# literal-ban", " allow model-version"].join(":")} outside-limit: the vendor asks for this version\n`;
  const inWorkflow = evaluate(step, "", { file: workflow });
  assert.deepEqual(blockedLines(inWorkflow), [["model-version", 1]]);
  assert.match(inWorkflow.blockingFindings[0].message, /move the name to a script that it calls/u);
  assert.ok(
    blockedLines(evaluate(marker + step, "", { file: workflow })).some(
      ([rule]) => rule === "model-version",
    ),
  );
  assert.deepEqual(
    evaluate(marker + step.trim(), "", { file: "scripts/a.sh" }).blockingFindings,
    [],
  );
});
