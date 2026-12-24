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

const advisoryLines = (result) =>
  result.advisoryFindings.map(({ rule, line, severity }) => [rule, line, severity]);

for (const [name, head, base, line] of [
  ["an unchanged file with old names", OLD, OLD, 1],
  ["an edit of an old line that keeps its name", "Opus 9.1 reviews each change.\n", OLD, 1],
  ["an old line that moves", `Intro.\n\n${OLD}`, OLD, 3],
  ["a file that is read without a base", OLD, undefined, 1],
]) {
  test(`only advises about ${name}`, () => {
    const result = evaluate(head, base);
    assert.deepEqual(result.blockingFindings, []);
    assert.deepEqual(advisoryLines(result), [["model-version", line, "warning"]]);
  });
}

test("a name without a version is not reported", () => {
  const { blockingFindings, advisoryFindings } = evaluate("Use opus.\n", "");
  assert.deepEqual([blockingFindings, advisoryFindings], [[], []]);
});

test("an added name shows once, beside the advice about an old one", () => {
  const result = evaluate(`${OLD}Use Opus 9.\n`, OLD);
  assert.deepEqual(blockedLines(result), [["model-version", 2]]);
  assert.deepEqual(advisoryLines(result), [["model-version", 1, "warning"]]);
});

test("a new file is compared with nothing", () => {
  const files = [{ path: PAGE, content: OLD }];
  assert.deepEqual(blockedLines(evaluatePolicyRatchets({ files, baseFiles: [] })), [
    ["model-version", 1],
  ]);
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
