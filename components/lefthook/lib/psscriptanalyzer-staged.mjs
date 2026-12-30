#!/usr/bin/env node

import path from "node:path";
import process from "node:process";

import { runLinter } from "./spawn-tool.mjs";
import { refuseRisenFindings } from "./staged-ratchet.mjs";

const RUN_CUSTOM_RULES = path.join(import.meta.dirname, "Invoke-CustomRule.ps1");
const RULE_FOLDER = path.resolve(import.meta.dirname, "../../psscriptanalyzer/rules");
const ANALYZER_MISSING_STATUS = 3;

refuseRisenFindings("psscriptanalyzer", (files, root) => {
  const fileByPath = new Map(files.map((file) => [path.resolve(root, file), file]));
  const { status, stdout } = runLinter({
    name: "pwsh",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-File",
      RUN_CUSTOM_RULES,
      RULE_FOLDER,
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
