import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const text = readFileSync(path.join(import.meta.dirname, "instructions.md"), "utf8");

function sectionsOf(markdown) {
  const sections = new Map();
  let rules;
  for (const line of markdown.split("\n").filter(Boolean)) {
    const section = /^## (\S.*)$/u.exec(line)?.[1];
    const rule = /^- \*\*([^*]+):\*\* \S/u.exec(line)?.[1];
    assert.ok(section || rule, `not a section or a rule (- **Name:** text): ${line}`);
    if (section) {
      assert.ok(!sections.has(section), `section name used twice: ${section}`);
      rules = [];
      sections.set(section, rules);
    } else {
      assert.ok(rules, `rule outside a section: ${line}`);
      rules.push(rule);
    }
  }
  return sections;
}

const scratchPaths = [
  /\$\{?(?:XDG_CACHE_HOME|TMPDIR)\b/giu,
  /(?<![\w.-])(?:\/var)?\/tmp\b/giu,
  /(?<![\w-])\.?cache\/[^\s/`]+\//giu,
  /(?<![\w-])\.cache\b/giu,
];

const codingHarnessFiles = [
  /(?<![\w-])\.(?:agents|claude|codex|copilot|cursor|gemini)\b/giu,
  /\b(?:AGENTS|CLAUDE|GEMINI|copilot-instructions)(?:\.\w+)?\.md\b/giu,
];

const bannedPathsIn = (markdown) =>
  [...scratchPaths, ...codingHarnessFiles].flatMap((pattern) => markdown.match(pattern) ?? []);

const sorted = (names) => names.toSorted((a, b) => a.localeCompare(b, "en"));

test("sections and their rules are named, unique and alphabetical", () => {
  const sections = sectionsOf(text);
  const names = [...sections.values()].flat();
  assert.deepEqual([...sections.keys()], sorted([...sections.keys()]));
  for (const [section, rules] of sections) {
    assert.ok(rules.length > 0, `section without a rule: ${section}`);
    assert.deepEqual(rules, sorted(rules));
  }
  assert.equal(new Set(names).size, names.length, "rule names are unique");
});

test("the instructions name no scratch path and no file of one coding harness", () => {
  assert.deepEqual(bannedPathsIn(text), []);
});

for (const planted of [
  "~/.cache/demo/script",
  "~/.cache",
  "$XDG_CACHE_HOME/demo",
  "$" + "{XDG_CACHE_HOME}/demo",
  "$TMPDIR/demo",
  "/tmp/foo",
  "/tmp",
  "/var/tmp/foo",
  "cache/demo-123/script",
  ".claude/CLAUDE.md",
  "~/.claude/settings.json",
  ".codex/AGENTS.md",
  ".gemini/settings.json",
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  "GEMINI.md",
]) {
  test(`a planted ${planted} is found`, () => {
    assert.notDeepEqual(bannedPathsIn(`${text}- **Planted:** Keep it in \`${planted}\`.\n`), []);
  });
}

for (const allowed of [
  "Never put scripts in cache or scratch directories.",
  "Provision the CLI onto `PATH`.",
  "State which agents, such as Claude or Codex, ran the check.",
  "Clear the cache/scratch space.",
]) {
  test(`allowed: ${allowed}`, () => {
    assert.deepEqual(bannedPathsIn(allowed), []);
  });
}
