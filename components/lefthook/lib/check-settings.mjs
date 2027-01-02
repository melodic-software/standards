import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  CONFIG_PROBE_ORDER,
  DEFAULT_CONFIG_PATH,
} from "../../literal-ban-policy/lib/repository-paths.mjs";
import { readFilesAt } from "../../max-file-lines/git-changes.mjs";

const INDEX = "";
const COMMIT = "HEAD";
const EMPTY_CONFIG = { file: DEFAULT_CONFIG_PATH, text: "{}" };

const toCamelCase = (check) => check.replace(/-(\w)/gu, (_, letter) => letter.toUpperCase());

function findConfig(readText) {
  for (const file of CONFIG_PROBE_ORDER) {
    const text = readText(file);
    if (text !== null) return { file, text };
  }
  return null;
}

function loadConfigs() {
  const versions = [INDEX, COMMIT].flatMap((ref) =>
    CONFIG_PROBE_ORDER.map((file) => ({ ref, file })),
  );
  const texts = readFilesAt(".", versions);
  const findAt = (ref) =>
    findConfig((file) => texts[versions.findIndex((it) => it.ref === ref && it.file === file)]);
  return { staged: findAt(INDEX), committed: findAt(COMMIT) };
}

let configs;
const readConfigs = () => (configs ??= loadConfigs());

function parseChecks({ file, text }) {
  try {
    return JSON.parse(text)?.checks ?? {};
  } catch (error) {
    throw new Error(
      `${file} is not valid JSON (${error.message}). Fix: correct the syntax and stage the file. Not a fix: deleting the file.`,
    );
  }
}

function readCommittedChecks() {
  const { committed } = readConfigs();
  if (committed === null) return null;
  try {
    return parseChecks(committed);
  } catch {
    return null;
  }
}

export function hasSettings() {
  return CONFIG_PROBE_ORDER.some((file) => existsSync(file)) || readConfigs().committed !== null;
}

export function readChecks() {
  const stagedConfig = readConfigs().staged ?? EMPTY_CONFIG;
  return {
    committed: readCommittedChecks(),
    staged: parseChecks(stagedConfig),
    stagedFile: stagedConfig.file,
  };
}

export function readWorktreeSettings(root = ".") {
  const readText = (file) => {
    const target = path.join(root, file);
    return existsSync(target) ? readFileSync(target, "utf8") : null;
  };
  const config = findConfig(readText);
  return config && { file: config.file, checks: parseChecks(config) };
}

export function readWorktreeChecks(root) {
  return readWorktreeSettings(root)?.checks ?? null;
}

export function isSwitchedOn({ runChecks, staticAnalysis, tools }, check) {
  const shared = runChecks?.[toCamelCase(check)];
  return (
    shared?.enabled ?? shared ?? staticAnalysis?.tools?.[check]?.enabled ?? tools?.[check] ?? true
  );
}

export function readMode({ runChecks, staticAnalysis }, check) {
  return (
    runChecks?.[`${toCamelCase(check)}Mode`] ??
    staticAnalysis?.tools?.[check]?.mode ??
    staticAnalysis?.mode
  );
}

export function isCheckOn(check) {
  const { committed, staged } = readChecks();
  return isSwitchedOn(committed ?? {}, check) || isSwitchedOn(staged, check);
}
