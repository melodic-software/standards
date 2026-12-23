#!/usr/bin/env node

import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { globToRegExp } from "../../max-file-lines/check-max-file-lines.mjs";

const CONFIG_PATH = "automation.json";
const FOLDERS_SKIPPED_BY_CI =
  /(?:^|\/)(?:node_modules|vendor|fixtures|testdata|__snapshots__|__pycache__|\.venv)\//u;

const toCamelCase = (tool) => tool.replace(/-(\w)/gu, (_, letter) => letter.toUpperCase());

function readChecks() {
  if (!fs.existsSync(CONFIG_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")).checks ?? {};
  } catch (error) {
    throw new Error(
      `${CONFIG_PATH} is not valid JSON (${error.message}). Fix: correct the syntax. Not a fix: deleting the file.`,
    );
  }
}

export function selectFilesInScope(tool, files) {
  const { staticAnalysis = {}, runChecks = {} } = readChecks();
  const { enabled = true, mode, exclude = [] } = staticAnalysis.tools?.[tool] ?? {};
  const key = toCamelCase(tool);
  const isOn = enabled && (runChecks[key] ?? true);
  const effectiveMode = mode ?? runChecks[`${key}Mode`] ?? staticAnalysis.mode;
  if (!isOn || effectiveMode === "advisory") return [];
  const excluded = exclude.map(({ glob }) => globToRegExp(glob.replace(/^\.\//u, "")));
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
