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
