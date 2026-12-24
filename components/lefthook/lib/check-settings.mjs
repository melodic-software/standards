import { existsSync } from "node:fs";

import { readFileAt } from "../../max-file-lines/git-changes.mjs";

const CONFIG_PATH = "automation.json";
const INDEX = "";

export const toCamelCase = (check) => check.replace(/-(\w)/gu, (_, letter) => letter.toUpperCase());

function parseChecks(text) {
  try {
    return JSON.parse(text)?.checks ?? {};
  } catch (error) {
    throw new Error(
      `${CONFIG_PATH} is not valid JSON (${error.message}). Fix: correct the syntax and stage the file. Not a fix: deleting the file.`,
    );
  }
}

function readCommittedChecks() {
  const text = readFileAt(".", "HEAD", CONFIG_PATH);
  if (text === null) return null;
  try {
    return parseChecks(text);
  } catch {
    return null;
  }
}

export function hasSettings() {
  return existsSync(CONFIG_PATH) || readFileAt(".", "HEAD", CONFIG_PATH) !== null;
}

export function readChecks() {
  return {
    committed: readCommittedChecks(),
    staged: parseChecks(readFileAt(".", INDEX, CONFIG_PATH) ?? "{}"),
  };
}

export function isSwitchedOn({ runChecks = {}, staticAnalysis = {}, tools = {} }, check) {
  const shared = runChecks[toCamelCase(check)];
  return (
    shared?.enabled ?? shared ?? staticAnalysis.tools?.[check]?.enabled ?? tools[check] ?? true
  );
}

export function isCheckOn(check) {
  const { committed, staged } = readChecks();
  return isSwitchedOn(committed ?? {}, check) || isSwitchedOn(staged, check);
}
