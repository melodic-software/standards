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

function addedNames(file, content, baseContent) {
  const before = Object.groupBy(findNames(file, baseContent), ({ name }) => name);
  const after = Object.groupBy(findNames(file, content), ({ name }) => name);
  return Object.entries(after).flatMap(([name, found]) => {
    const known = before[name] ?? [];
    const addedCount = found.length - known.length;
    if (addedCount <= 0) return [];
    const knownLines = new Set(known.map(({ text }) => text));
    return found
      .toSorted((a, b) => knownLines.has(a.text) - knownLines.has(b.text))
      .slice(0, addedCount);
  });
}

export function evaluateAddedModelVersions(files, baseFiles) {
  if (!baseFiles) return [];
  const baseContents = new Map(baseFiles.map((file) => [file.path, file.content]));
  return files.flatMap(({ path: file, content }) => {
    const baseContent = baseContents.get(file) ?? "";
    if (content === baseContent || selectRules(file, RULES).length === 0) return [];
    return addedNames(file, content, baseContent).map(({ rule, line, name, message }) => ({
      rule,
      file,
      line,
      severity: "error",
      message: `${name}: ${message}`,
    }));
  });
}
