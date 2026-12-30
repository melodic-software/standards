import { readFileSync } from "node:fs";

import {
  compileRules,
  scanFileContent,
  selectRules,
} from "../../literal-ban-policy/check-literal-bans.mjs";
import {
  KNOWN_ACCOUNT_ID_POLICY_PATH,
  MODEL_VERSION_POLICY_PATH,
} from "../../literal-ban-policy/lib/exceptions.mjs";
import { STATEMENT_ANALYZERS } from "../../literal-ban-policy/lib/statement-analyzers.mjs";

const readRule = (policyPath) => compileRules(JSON.parse(readFileSync(policyPath, "utf8")))[0];
const MODEL_VERSION = readRule(MODEL_VERSION_POLICY_PATH);
const MODEL_NAME = new RegExp(`${MODEL_VERSION.pattern}(?:[.-]\\d+)*`, "gi");
const KNOWN_ACCOUNT_ID = readRule(KNOWN_ACCOUNT_ID_POLICY_PATH);
const ACCOUNT_ID = new RegExp(STATEMENT_ANALYZERS[KNOWN_ACCOUNT_ID.analyzer].mention, "gu");

function findNames({ file, content, rule, namePattern }) {
  const lines = content.split(/\r?\n/u);
  return scanFileContent(content, file, [rule]).flatMap((finding) => {
    const text = lines[finding.line - 1];
    const names = text.match(namePattern) ?? [];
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

function evaluateNames({ files, baseFiles, rule, namePattern }) {
  const baseContents = new Map(baseFiles?.map((file) => [file.path, file.content]));
  return files.flatMap(({ path: file, content }) => {
    if (content.search(namePattern) === -1 || selectRules(file, [rule]).length === 0) return [];
    const names = findNames({ file, content, rule, namePattern });
    const baseContent = baseFiles ? (baseContents.get(file) ?? "") : content;
    const added = new Set(
      content === baseContent
        ? []
        : selectAddedNames(names, findNames({ file, content: baseContent, rule, namePattern })),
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

export const evaluateModelVersions = (files, baseFiles) =>
  evaluateNames({ files, baseFiles, rule: MODEL_VERSION, namePattern: MODEL_NAME });

export function evaluateKnownAccountIds(files, baseFiles, ratchets) {
  if (ratchets.bannedLiterals === "off") return [];
  const exceptions = ratchets.bannedLiteralExceptions[KNOWN_ACCOUNT_ID.id] ?? {};
  return evaluateNames({
    files: files.filter(({ path }) => !Object.hasOwn(exceptions, path)),
    baseFiles,
    rule: KNOWN_ACCOUNT_ID,
    namePattern: ACCOUNT_ID,
  });
}
