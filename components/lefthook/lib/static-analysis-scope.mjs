#!/usr/bin/env node

import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { DEFAULT_CONFIG_PATH } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { globToRegExp } from "../../max-file-lines/check-max-file-lines.mjs";
import { isSwitchedOn, readChecks, readMode, readWorktreeChecks } from "./check-settings.mjs";
import skippedFolders from "./static-analysis-skipped-folders.json" with { type: "json" };

export const isInSkippedFolder = (file) =>
  file
    .split("/")
    .slice(0, -1)
    .some((folder) => skippedFolders.includes(folder));

const TOOLS_WITH_THEIR_OWN_ACTION = new Set(["psscriptanalyzer"]);
const runsWithSharedScope = (tool) => !TOOLS_WITH_THEIR_OWN_ACTION.has(tool);

const EXCLUSION_KEYS = new Set(["glob", "rule", "reason"]);
const RULE_REASON_FORM =
  "https://github.com/melodic-software/ci-workflows/blob/main/schemas/v1/automation.schema.json";
const TOOLS_THAT_IGNORE_RULE_ENTRIES = new Set([
  "biome",
  "complexipy",
  "gdscript",
  "hadolint",
  "jq",
  "sqruff",
  "tombi",
  "yamllint",
]);
const RULE_LIMIT =
  ' This hook ignores an entry with "rule" and applies every rule to its files; only CI leaves the rule out.';

const TOOLS_THAT_TAKE_NO_EXCLUSIONS = new Set(["golangci"]);

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isExclusion = (entry) =>
  isText(entry?.glob) &&
  isText(entry?.reason) &&
  (entry.rule === undefined || isText(entry.rule)) &&
  Object.keys(entry).every((key) => EXCLUSION_KEYS.has(key));
const isWholeFile = ({ rule }) => rule === undefined;

const readExclude = (tool, { staticAnalysis }) => staticAnalysis?.tools?.[tool]?.exclude ?? [];

function requireExclusions(tool, { staged: checks, stagedFile }) {
  const exclude = readExclude(tool, checks);
  const setting = `checks.staticAnalysis.tools.${tool}.exclude`;
  const isList = Array.isArray(exclude);
  if (TOOLS_THAT_TAKE_NO_EXCLUSIONS.has(tool)) {
    if (isList && exclude.length === 0) return;
    throw new Error(
      `${stagedFile}: ${setting} is not allowed, here as in CI, because ${tool} judges whole packages. Fix: remove it and correct what ${tool} reports. Not a fix: turning ${tool} off.`,
    );
  }
  if (isList && exclude.every(isExclusion)) return;
  const place = isList
    ? `${setting}[${String(exclude.findIndex((entry) => !isExclusion(entry)))}]`
    : setting;
  const shape = `{ "glob": "...", "reason": "..." }, with "rule": "..." to leave out one rule only, and no other key`;
  throw new Error(
    `${stagedFile}: ${place} must be ${isList ? shape : `a list of ${shape}`}. Fix: write one such object for each glob, with the true reason why the tool cannot read the file. An entry with "rule" takes a reason in the form of "checkOffReason" in ${RULE_REASON_FORM}. Not a fix: a placeholder reason.${TOOLS_THAT_IGNORE_RULE_ENTRIES.has(tool) ? RULE_LIMIT : ""}`,
  );
}

function readScope(tool, checks) {
  const exclude = readExclude(tool, checks);
  return {
    isOn: isSwitchedOn(checks, tool),
    isAdvisory: runsWithSharedScope(tool) && readMode(checks, tool) === "advisory",
    exclusions: Array.isArray(exclude)
      ? exclude
          .filter(isExclusion)
          .map(({ glob, rule, reason }) => ({ glob: glob.trim(), rule: rule?.trim(), reason }))
      : [],
  };
}

function resolveScope(tool) {
  const settings = readChecks();
  const { committed, staged } = settings;
  requireExclusions(tool, settings);
  const next = readScope(tool, staged);
  const current = committed
    ? readScope(tool, committed)
    : {
        ...readScope(tool, {}),
        exclusions: runsWithSharedScope(tool) ? next.exclusions.filter(isWholeFile) : [],
      };
  if (!current.isOn) return next;
  if (!next.isOn) return current;
  return {
    isOn: true,
    isAdvisory: current.isAdvisory && next.isAdvisory,
    exclusions: next.exclusions.filter(({ glob, rule }) =>
      current.exclusions.some(
        (entry) => entry.glob === glob && (isWholeFile(entry) || entry.rule === rule),
      ),
    ),
  };
}

const withoutDotSlash = (glob) => glob.replace(/^\.\//u, "");

const matcherOf = ({ glob, rule }) => {
  const pattern = globToRegExp(withoutDotSlash(glob));
  return (finding) => (rule === undefined || rule === finding.rule) && pattern.test(finding.file);
};

export function listWholeFileExclusions(tool, checks) {
  requireExclusions(tool, { staged: checks, stagedFile: DEFAULT_CONFIG_PATH });
  return readScope(tool, checks)
    .exclusions.filter(isWholeFile)
    .map((entry) => ({ ...entry, matches: matcherOf(entry) }));
}

const listGlobs = (exclusions) => exclusions.map(({ glob }) => withoutDotSlash(glob));

export const listCommitExclusions = (tool) =>
  listGlobs(resolveScope(tool).exclusions.filter(isWholeFile));

export const listWorktreeExclusions = (tool) =>
  listGlobs(listWholeFileExclusions(tool, readWorktreeChecks() ?? {}));

export function openScope(tool) {
  const { isOn, isAdvisory, exclusions } = resolveScope(tool);
  const matchers = exclusions.map(matcherOf);
  const isKept = (finding) => !matchers.some((matches) => matches(finding));
  const isInScope = (file) =>
    !(runsWithSharedScope(tool) && isInSkippedFolder(file)) &&
    isKept({ file }) &&
    fs.lstatSync(file, { throwIfNoEntry: false })?.isFile();
  return { selectFiles: (files) => (isOn && !isAdvisory ? files.filter(isInScope) : []), isKept };
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [tool, ...files] = process.argv.slice(2);
  try {
    process.stdout.write(
      openScope(tool)
        .selectFiles(files)
        .map((file) => `${file}\0`)
        .join(""),
    );
  } catch (error) {
    process.stderr.write(`standards-${tool}: ${error.message}\n`);
    process.exitCode = 1;
  }
}
