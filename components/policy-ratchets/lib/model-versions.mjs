import { readFileSync } from "node:fs";

import {
  compileRules,
  scanFileContent,
  selectRules,
} from "../../literal-ban-policy/check-literal-bans.mjs";
import { MODEL_VERSION_POLICY_PATH } from "../../literal-ban-policy/lib/exceptions.mjs";

const RULES = compileRules(JSON.parse(readFileSync(MODEL_VERSION_POLICY_PATH, "utf8")));
const [RULE] = RULES;
const FULL_NAME = new RegExp(`${RULE.pattern}(?:[.-]\\d+)*`, "gi");

function findNames(file, content) {
  const lines = content.split(/\r?\n/u);
  return scanFileContent(content, file, RULES).flatMap((finding) => {
    const text = lines[finding.line - 1];
    const names = text.match(FULL_NAME) ?? [];
    return names.map((name) => ({ ...finding, text, name: name.toLowerCase() }));
  });
}

function selectAddedNames(names, baseNames) {
  const before = Object.groupBy(baseNames, ({ name }) => name);
  const after = Object.groupBy(names, ({ name }) => name);
  return Object.entries(after).flatMap(([name, found]) => {
    const known = before[name] ?? [];
    const addedCount = Math.max(0, found.length - known.length);
    const knownLines = new Set(known.map(({ text }) => text));
    return found
      .toSorted((a, b) => knownLines.has(a.text) - knownLines.has(b.text))
      .slice(0, addedCount);
  });
}

export function evaluateModelVersions(files, baseFiles) {
  const baseContents = new Map(baseFiles?.map((file) => [file.path, file.content]));
  return files.flatMap(({ path: file, content }) => {
    if (!RULE.regex.test(content) || selectRules(file, RULES).length === 0) return [];
    const names = findNames(file, content);
    const baseContent = baseFiles ? (baseContents.get(file) ?? "") : content;
    const added = new Set(
      content === baseContent ? [] : selectAddedNames(names, findNames(file, baseContent)),
    );
    return names.map((found) => ({
      rule: found.rule,
      file,
      line: found.line,
      severity: added.has(found) ? "error" : "warning",
      message: `${found.name}: ${found.message}`,
    }));
  });
}
