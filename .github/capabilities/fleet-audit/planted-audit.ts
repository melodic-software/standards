import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

import type { BatchAuditReport } from "./fleet-plan.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join(import.meta.dirname, "audit-fleet.ts");
const ZIZMOR = spawnSync("sh", ["-c", "command -v zizmor"], { encoding: "utf8" }).stdout.trim();
const DEPENDABOT = `version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule: { interval: weekly }
    cooldown: { default-days: 7, semver-major-days: 7 }
    groups: { all: { patterns: ["*"] } }
`;

export const workflowCalling = (uses: string) => `name: planted
on: push
permissions: {}
concurrency: { group: planted, cancel-in-progress: true }
jobs:
  planted:
    name: Planted
    runs-on: ubuntu-24.04
    steps:
      - uses: ${uses}
`;
export const compositeCalling = (uses: string) => `name: called
description: called
runs:
  using: composite
  steps:
    - uses: ${uses}
`;

export const CALLED_SCRIPT = `name: called
description: called
runs:
  using: node24
  main: index.js
`;

export function auditPlanted(
  t: TestContext,
  workflow: string,
  { called = {}, online = false }: { called?: Record<string, string>; online?: boolean },
) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "planted-actions-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const bin = path.join(temp, "bin");
  const answers = path.join(temp, "answers.json");
  fs.mkdirSync(bin);
  fs.writeFileSync(answers, JSON.stringify(called));
  fs.writeFileSync(path.join(temp, "ci.yml"), workflow);
  fs.writeFileSync(path.join(temp, "dependabot.yml"), DEPENDABOT);
  const writeStub = (name: string, lines: readonly string[]) =>
    fs.writeFileSync(path.join(bin, name), ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 });
  writeStub("gh", [
    'if [ "$1" = repo ]; then',
    '  mkdir -p "$4/.github/workflows"',
    `  cp "${temp}/ci.yml" "$4/.github/workflows/"; cp "${temp}/dependabot.yml" "$4/.github/"; exit`,
    "fi",
    'for last in "$@"; do :; done',
    `jq --arg file "\${last#expression=}" '{data: {repository: {object: (if .[$file] then {text: .[$file]} else null end)}}}' "${answers}"`,
  ]);
  writeStub("zizmor", [
    ...(online ? [] : ['case " $* " in *" --offline "*) ;; *) echo "[]"; exit 0 ;; esac']),
    `exec "${ZIZMOR}" "$@"`,
  ]);
  const { stdout, stderr } = spawnSync(process.execPath, [SCRIPT, "run-batch"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      RUNNER_TEMP: temp,
      BATCH_ID: "1",
      BATCH_REPOSITORIES: JSON.stringify([{ repository: "sample", installed: true }]),
      GITHUB_OUTPUT: "",
      GITHUB_STEP_SUMMARY: "",
      ZIZMOR: path.join(bin, "zizmor"),
    },
  });
  const report = JSON.parse(
    fs.readFileSync(path.join(temp, "fleet-audit-reports", "batch-1.json"), "utf8"),
  ) as BatchAuditReport;
  return { log: stdout + stderr, result: report.results[0] };
}

export const needsZizmor = { skip: ZIZMOR === "" && "zizmor is not installed" };
