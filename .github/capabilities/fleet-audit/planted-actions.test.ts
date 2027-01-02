import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import type { BatchAuditReport } from "./fleet-plan.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join(import.meta.dirname, "audit-fleet.ts");
const ZIZMOR = spawnSync("sh", ["-c", "command -v zizmor"], { encoding: "utf8" }).stdout.trim();
const { PUBLIC_TOKEN = "" } = process.env;
const SHA = "56afc609e74202658d3ffba0e8f6dda462b719fa";
const NESTED_SHA = "ea165f8d65b6e75b540449e92b4886f43607fa02";
const DEPENDABOT = `version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule: { interval: weekly }
    cooldown: { default-days: 7, semver-major-days: 7 }
    groups: { all: { patterns: ["*"] } }
`;

const workflowCalling = (uses: string) => `name: planted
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
const compositeCalling = (uses: string) => `name: called
description: called
runs:
  using: composite
  steps:
    - uses: ${uses}
`;

const CALLED_SCRIPT = `name: called
description: called
runs:
  using: node24
  main: index.js
`;

function auditPlanted(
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

const needsZizmor = { skip: ZIZMOR === "" && "zizmor is not installed" };

test(
  "a called action is reported when its nested action uses a tag, not when it uses a full SHA",
  needsZizmor,
  (t) => {
    const workflow = workflowCalling(`acme/called/sub@${SHA} # v1.0.0`);
    const tagged = auditPlanted(t, workflow, {
      called: { [`${SHA}:sub/action.yml`]: compositeCalling("acme/nested@v4") },
    });
    assert.deepEqual(tagged.result?.failedChecks, ["Check nested actions"], tagged.log);
    const line = `UNPINNED: sample: acme/called@${SHA}/sub/action.yml:6: acme/nested@v4`;
    assert.ok(tagged.log.includes(`::error::${line}`), tagged.log);

    const pinned = auditPlanted(t, workflow, {
      called: {
        [`${SHA}:sub/action.yaml`]: compositeCalling(`acme/nested@${NESTED_SHA} # v4.6.2`),
      },
    });
    assert.equal(pinned.result?.passed, true, pinned.log);
  },
);

test(
  "our own actions and workflows may use the tag v1, and are read one level down",
  needsZizmor,
  (t) => {
    const own = "melodic-software/ci-workflows/.github";
    const action = workflowCalling(`${own}/actions/own@v1`);
    const clean = auditPlanted(t, action, {
      called: { "v1:.github/actions/own/action.yml": compositeCalling(`${own}/actions/other@v1`) },
    });
    assert.equal(clean.result?.passed, true, clean.log);

    const tagged = auditPlanted(t, action, {
      called: { "v1:.github/actions/own/action.yml": compositeCalling("acme/nested@v4") },
    });
    assert.deepEqual(tagged.result?.failedChecks, ["Check nested actions"], tagged.log);

    const reusable = auditPlanted(
      t,
      `on: push\njobs:\n  a:\n    uses: ${own}/workflows/own.yml@v1\n`,
      { called: { "v1:.github/workflows/own.yml": workflowCalling("acme/nested@v4") } },
    );
    assert.deepEqual(reusable.result?.failedChecks, ["Check nested actions"], reusable.log);
  },
);

test(
  "a called action that has no file at its ref fails the run without flagging the repository",
  needsZizmor,
  (t) => {
    const run = auditPlanted(t, workflowCalling(`acme/called@${SHA}`), {});
    assert.equal(run.result?.passed, false);
    assert.deepEqual(run.result?.failedChecks, [], run.log);
    assert.match(run.log, /::error::called action not read, .+acme\/called@56afc609/u);
  },
);

test(
  "a called action with an invalid file fails the run, also beside a valid one",
  needsZizmor,
  (t) => {
    const workflow = `${workflowCalling(`acme/called@${SHA}`)}      - uses: acme/broken@${NESTED_SHA}\n`;
    const run = auditPlanted(t, workflow, {
      called: {
        [`${SHA}:action.yml`]: CALLED_SCRIPT,
        [`${NESTED_SHA}:action.yml`]: "name: broken\n",
      },
    });
    assert.equal(run.result?.passed, false);
    assert.deepEqual(run.result?.failedChecks, [], run.log);
    assert.match(run.log, /failed to load \S+acme\/broken@/u);
    assert.match(run.log, /::error::pin sweep exited 2/u);
  },
);

test("an input named uses is not read as a called action", needsZizmor, (t) => {
  const workflow = `${workflowCalling(`acme/called@${SHA}`)}        with: { uses: plain text }\n`;
  const run = auditPlanted(t, workflow, { called: { [`${SHA}:action.yml`]: CALLED_SCRIPT } });
  assert.equal(run.result?.passed, true, run.log);
});

test("an action version with a published advisory is reported", {
  skip: needsZizmor.skip || (PUBLIC_TOKEN === "" && "PUBLIC_TOKEN is not set"),
}, (t) => {
  const pin = "4edd678ac3f81e2dc578756871e4d00c19191daf";
  const run = auditPlanted(t, workflowCalling(`tj-actions/changed-files@${pin} # v45.0.4`), {
    online: true,
    called: { [`${pin}:action.yml`]: CALLED_SCRIPT },
  });
  assert.deepEqual(run.result?.failedChecks, ["Audit with zizmor"], run.log);
  assert.match(run.log, /::error::zizmor: known-vulnerable-actions: /u);
});
