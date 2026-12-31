#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

import { listFailuresInPackages } from "../../go-analysis/go-packages.mjs";
import { refuseRisenFindings } from "./staged-ratchet.mjs";

const RULES = path.resolve(import.meta.dirname, "../../go-analysis/golangci-complexity.yml");
const FINDINGS_STATUS = 1;
const COMPLEXITY = /^cognitive complexity (?<value>\d+) of func (?<name>\S+) is high/u;

// Why: one short run needs no garbage collection, which takes 40 % of the processor time of golangci-lint.
const WITHOUT_GARBAGE_COLLECTION = { GOGC: "off", GOMEMLIMIT: "1GiB" };

function readIssues({ status, stdout, output }) {
  if (status !== FINDINGS_STATUS || !stdout.startsWith("{")) throw new Error(output.trim());
  return JSON.parse(stdout.split("\n", 1)[0]).Issues;
}

const describe = (root, { FromLinter, Text, Pos }) => {
  const { name, value } = COMPLEXITY.exec(Text)?.groups ?? {};
  return {
    file: path.relative(root, Pos.Filename),
    line: Pos.Line,
    rule: FromLinter,
    message: Text,
    ...(name === undefined ? {} : { subject: name, measure: Number(value) }),
  };
};

await refuseRisenFindings(
  "golangci",
  async (files, folder) => {
    const root = fs.realpathSync(folder);
    const failures = await listFailuresInPackages({
      root,
      files,
      env: WITHOUT_GARBAGE_COLLECTION,
      command: [
        "golangci-lint",
        "run",
        "--show-stats=false",
        "--path-mode=abs",
        "--allow-parallel-runners",
        "--output.json.path=stdout",
        "--max-issues-per-linter=0",
        "--max-same-issues=0",
        "--uniq-by-line=false",
        `--config=${RULES}`,
      ],
    });
    return failures.flatMap(readIssues).map((issue) => describe(root, issue));
  },
  { packageFiles: "*.go" },
);
