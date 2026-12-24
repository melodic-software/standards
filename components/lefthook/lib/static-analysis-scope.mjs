#!/usr/bin/env node

import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { globToRegExp } from "../../max-file-lines/check-max-file-lines.mjs";
import { isSwitchedOn, readChecks, toCamelCase } from "./check-settings.mjs";

const FOLDERS_SKIPPED_BY_CI =
  /(?:^|\/)(?:node_modules|vendor|fixtures|testdata|__snapshots__|__pycache__|\.venv)\//u;

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isExclusion = (entry) => isText(entry?.glob) && isText(entry?.reason);

const readExclude = (tool, { staticAnalysis }) => staticAnalysis?.tools?.[tool]?.exclude ?? [];

function requireExclusions(tool, checks) {
  const exclude = readExclude(tool, checks);
  const setting = `checks.staticAnalysis.tools.${tool}.exclude`;
  const isList = Array.isArray(exclude);
  if (isList && exclude.every(isExclusion)) return;
  const place = isList
    ? `${setting}[${String(exclude.findIndex((entry) => !isExclusion(entry)))}]`
    : setting;
  const shape = `{ "glob": "...", "reason": "..." }`;
  throw new Error(
    `automation.json: ${place} must be ${isList ? shape : `a list of ${shape}`}. Fix: write one such object for each glob, with the true reason why the tool cannot read the file. Not a fix: a placeholder reason.`,
  );
}

function readScope(tool, checks) {
  const { runChecks = {}, staticAnalysis = {} } = checks;
  const mode =
    runChecks[`${toCamelCase(tool)}Mode`] ??
    staticAnalysis.tools?.[tool]?.mode ??
    staticAnalysis.mode;
  const exclude = readExclude(tool, checks);
  return {
    isOn: isSwitchedOn(checks, tool),
    isAdvisory: mode === "advisory",
    globs: Array.isArray(exclude) ? exclude.filter(isExclusion).map(({ glob }) => glob.trim()) : [],
  };
}

function resolveScope(tool) {
  const { committed, staged } = readChecks();
  requireExclusions(tool, staged);
  const next = readScope(tool, staged);
  const current = committed
    ? readScope(tool, committed)
    : { ...readScope(tool, {}), globs: next.globs };
  if (!current.isOn) return next;
  if (!next.isOn) return current;
  return {
    isOn: true,
    isAdvisory: current.isAdvisory && next.isAdvisory,
    globs: next.globs.filter((glob) => current.globs.includes(glob)),
  };
}

export function selectFilesInScope(tool, files) {
  const { isOn, isAdvisory, globs } = resolveScope(tool);
  if (!isOn || isAdvisory) return [];
  const excluded = globs.map((glob) => globToRegExp(glob.replace(/^\.\//u, "")));
  return files.filter(
    (file) =>
      !FOLDERS_SKIPPED_BY_CI.test(file) &&
      !excluded.some((pattern) => pattern.test(file)) &&
      fs.lstatSync(file, { throwIfNoEntry: false })?.isFile(),
  );
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [tool, ...files] = process.argv.slice(2);
  try {
    process.stdout.write(
      selectFilesInScope(tool, files)
        .map((file) => `${file}\0`)
        .join(""),
    );
  } catch (error) {
    process.stderr.write(`standards-${tool}: ${error.message}\n`);
    process.exitCode = 1;
  }
}
