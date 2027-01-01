#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { runLinter } from "./spawn-tool.mjs";
import { refuseRisenFindings } from "./staged-ratchet.mjs";

const RUN_CUSTOM_RULES = path.join(import.meta.dirname, "Invoke-CustomRule.ps1");
const RULE_FOLDER = path.resolve(import.meta.dirname, "../../psscriptanalyzer/rules");
const SETTINGS_FILENAME = "PSScriptAnalyzerSettings.psd1";
const FORMAT_MAX_FILES = 8;
const ANALYZER_MISSING_STATUS = 3;

function findSettingsUpward(startDir) {
  let dir = startDir;
  while (true) {
    const candidate = path.join(dir, SETTINGS_FILENAME);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return "";
    dir = parent;
  }
}

const DEFAULT_SETTINGS_PATH = findSettingsUpward(import.meta.dirname);

function resolveFormatSettings(files, root) {
  if (root !== ".") return "";
  if (files.length > FORMAT_MAX_FILES) {
    process.stdout.write(
      `standards-psscriptanalyzer: skipping pre-commit formatting for ${String(files.length)} staged files (limit ${String(FORMAT_MAX_FILES)}); pre-push and CI still check formatting.\n`,
    );
    return "";
  }
  const repositorySettings = path.resolve(root, SETTINGS_FILENAME);
  return fs.existsSync(repositorySettings) ? repositorySettings : DEFAULT_SETTINGS_PATH;
}

await refuseRisenFindings("psscriptanalyzer", (files, root) => {
  const fileByPath = new Map(files.map((file) => [path.resolve(root, file), file]));
  const formatSettings = resolveFormatSettings(files, root);
  const { status, stdout } = runLinter({
    name: "pwsh",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-File",
      RUN_CUSTOM_RULES,
      RULE_FOLDER,
      formatSettings,
      ...fileByPath.keys(),
    ],
    acceptedStatuses: [0, ANALYZER_MISSING_STATUS],
  });
  if (status === ANALYZER_MISSING_STATUS) {
    process.exitCode = status;
    return [];
  }
  return JSON.parse(stdout).map((finding) => ({ ...finding, file: fileByPath.get(finding.file) }));
});
