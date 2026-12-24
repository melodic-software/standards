#!/usr/bin/env node

import path from "node:path";

import { runLinter } from "./spawn-tool.mjs";
import { refuseRisenFindings } from "./staged-ratchet.mjs";

const RULES = path.resolve(import.meta.dirname, "../../ast-grep/sgconfig.yaml");

refuseRisenFindings("ast-grep", (files) => {
  const { stdout } = runLinter({
    name: "ast-grep",
    args: ["scan", "--config", RULES, "--json=compact", "--", ...files],
  });
  return JSON.parse(stdout).map(({ file, ruleId, message, range }) => ({
    file,
    rule: ruleId,
    line: range.start.line + 1,
    message,
  }));
});
