import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const SHARED = "instructions.md";
const PLACES = ["cloud", "local"];

export const RENDERED = path.join(import.meta.dirname, "rendered");

const byName = (a, b) => a.localeCompare(b, "en");

/** Gives a map from section to a map from rule name to its line. */
export function parse(markdown) {
  const sections = new Map();
  const names = new Set();
  let rules;
  for (const line of markdown.split("\n").filter(Boolean)) {
    const section = /^## (\S.*)$/u.exec(line)?.[1];
    const rule = /^- \*\*([^*]+):\*\* \S/u.exec(line)?.[1];
    if (section && !sections.has(section)) {
      rules = new Map();
      sections.set(section, rules);
    } else if (rule && rules && !names.has(rule)) {
      names.add(rule);
      rules.set(rule, line);
    } else {
      throw new Error(`Not a new section or a new rule (- **Name:** text) in a section: ${line}`);
    }
  }
  return sections;
}

/** Puts the rules of both texts under their sections, in alphabetical order. */
export function merge(shared, own) {
  const sections = parse(shared);
  const taken = new Set([...sections.values()].flatMap((rules) => [...rules.keys()]));
  for (const [section, rules] of parse(own)) {
    const all = sections.get(section) ?? new Map();
    sections.set(section, all);
    for (const [name, line] of rules) {
      if (taken.has(name)) throw new Error(`The shared rules already have a rule ${name}.`);
      all.set(name, line);
    }
  }
  return `${[...sections.keys()]
    .toSorted(byName)
    .map((section) => {
      const rules = sections.get(section);
      const lines = [...rules.keys()].toSorted(byName).map((name) => rules.get(name));
      return `## ${section}\n\n${lines.join("\n")}\n`;
    })
    .join("\n")}`;
}

export function renderAll(directory = import.meta.dirname) {
  const read = (name) => readFileSync(path.join(directory, name), "utf8");
  return Object.fromEntries(
    PLACES.map((place) => `${place}.md`).map((name) => [
      name,
      merge(read(SHARED), existsSync(path.join(directory, name)) ? read(name) : ""),
    ]),
  );
}

if (import.meta.main) {
  mkdirSync(RENDERED, { recursive: true });
  for (const [name, content] of Object.entries(renderAll())) {
    writeFileSync(path.join(RENDERED, name), content);
  }
}
