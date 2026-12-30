#!/usr/bin/env node

import path from "node:path";
import process from "node:process";

import { listFailuresInPackages } from "../../go-analysis/go-packages.mjs";
import { resolveCommit } from "../../max-file-lines/git-changes.mjs";
import { openScope } from "./static-analysis-scope.mjs";

const RULES = path.resolve(import.meta.dirname, "../../go-analysis/golangci-complexity.yml");

// Why: one short run needs no garbage collection, which takes 40 % of the processor time of golangci-lint.
const WITHOUT_GARBAGE_COLLECTION = { GOGC: "off", GOMEMLIMIT: "1GiB" };

try {
  const failures = await listFailuresInPackages({
    root: ".",
    files: openScope("golangci").selectFiles(process.argv.slice(2)),
    env: WITHOUT_GARBAGE_COLLECTION,
    command: [
      "golangci-lint",
      "run",
      "--show-stats=false",
      "--path-mode=abs",
      "--allow-parallel-runners",
      `--config=${RULES}`,
      ...(resolveCommit(".", "HEAD") === null ? [] : ["--new-from-rev=HEAD"]),
    ],
  });
  for (const { output } of failures) process.stderr.write(output);
  if (failures.length > 0) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`standards-go: ${error.message}\n`);
  process.exitCode = 1;
}
