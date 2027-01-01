#!/usr/bin/env node

import { realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { runLinter } from "./spawn-tool.mjs";
import { refuseRisenFindings } from "./staged-ratchet.mjs";

const DEFAULT_RULES = path.resolve(import.meta.dirname, "../../ast-grep/sgconfig.yaml");

export function runAstGrepStaged(rulesConfig = DEFAULT_RULES) {
  return refuseRisenFindings("ast-grep", (files, cwd) => {
    const { stdout } = runLinter({
      name: "ast-grep",
      cwd,
      args: [
        "scan",
        "--config",
        rulesConfig,
        "--json=compact",
        "--include-metadata",
        "--",
        ...files,
      ],
    });
    return JSON.parse(stdout).map(({ file, ruleId, message, range, metadata }) => ({
      gate: metadata.gate,
      file,
      rule: ruleId,
      line: range.start.line + 1,
      message,
    }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await runAstGrepStaged();
}
