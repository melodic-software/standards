import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { automation, functionOf, usePullRequest } from "./test-repository.mjs";

const COMMAND = path.join(import.meta.dirname, "check-policy-ratchets.mjs");
const CONFIG = "ci/settings.json";
const MUTATION_REPORT = "reports/mutation.json";
const SAMPLE = "src/a.js";
const PARAMETER_LIMIT = 2;

function runCommand(t, { base = {}, head = {}, options = {} }) {
  const rootDir = usePullRequest(t, {
    base: { [CONFIG]: automation({ maxParams: PARAMETER_LIMIT }), ...base },
    head,
  });
  const args = Object.entries({
    "--root": rootDir,
    "--config": CONFIG,
    "--base-ref": "main",
    "--mutation-report": MUTATION_REPORT,
    ...options,
  }).flat();
  const run = spawnSync(process.execPath, [COMMAND, "--json", ...args], { encoding: "utf8" });
  return { ...run, report: run.stdout && JSON.parse(run.stdout) };
}

function rulesAndFiles(findings) {
  return findings.map(({ rule, file, line }) => [rule, file, line]);
}

const TOO_MANY_PARAMETERS = { [SAMPLE]: functionOf(PARAMETER_LIMIT + 1) };
const FINDING = [["max-params", SAMPLE, 1]];

test("a clean change exits 0 with a report that is ok", (t) => {
  const { status, stderr, report } = runCommand(t, {
    head: { [SAMPLE]: functionOf(PARAMETER_LIMIT) },
  });
  assert.equal(status, 0, stderr);
  assert.deepEqual(report, {
    ok: true,
    mode: "enforcing",
    blockingFindings: [],
    advisoryFindings: [],
    mutationReport: report.mutationReport,
    configSource: `refs/remotes/origin/main:${CONFIG}`,
    filesScanned: 2,
  });
  assert.equal(report.mutationReport.status, "skip");
});

test("a violation exits 1 with a report that is not ok", (t) => {
  const { status, stderr, report } = runCommand(t, { head: TOO_MANY_PARAMETERS });
  assert.equal(status, 1, stderr);
  assert.equal(report.ok, false);
  assert.deepEqual(rulesAndFiles(report.blockingFindings), FINDING);
  assert.match(report.blockingFindings[0].message, /\S/u);
  assert.deepEqual(report.advisoryFindings, []);
});

test("--mode advisory exits 0 and moves the violation to the advisory findings", (t) => {
  const { status, stderr, report } = runCommand(t, {
    head: TOO_MANY_PARAMETERS,
    options: { "--mode": "advisory" },
  });
  assert.equal(status, 0, stderr);
  assert.equal(report.ok, true);
  assert.equal(report.mode, "advisory");
  assert.deepEqual(report.blockingFindings, []);
  assert.deepEqual(rulesAndFiles(report.advisoryFindings), FINDING);
});

test("--mutation-report adds its surviving mutants to the report", (t) => {
  const mutants = [{ file: SAMPLE, line: 1, status: "Survived" }];
  const { status, stderr, report } = runCommand(t, {
    head: { [SAMPLE]: functionOf(1), [MUTATION_REPORT]: JSON.stringify({ mutants }) },
  });
  assert.equal(status, 0, stderr);
  assert.equal(report.mutationReport.status, "reported");
  assert.equal(report.mutationReport.survived, 1);
  assert.deepEqual(rulesAndFiles(report.advisoryFindings), [["diff-surviving-mutants", SAMPLE, 1]]);
});

test("settings that are invalid only at the base give configWarning and the shipped defaults", (t) => {
  const { status, stderr, report } = runCommand(t, {
    base: { [CONFIG]: "{ not json" },
    head: { [CONFIG]: automation({ maxParams: PARAMETER_LIMIT }), ...TOO_MANY_PARAMETERS },
  });
  assert.equal(status, 1, stderr);
  assert.match(report.configWarning, /not valid JSON/u);
  assert.equal(
    report.configSource,
    `refs/remotes/origin/main:${CONFIG} (invalid; shipped defaults)`,
  );
});

test("settings that are invalid in the working tree exit 2 with an explanation and no report", (t) => {
  const { status, stdout, stderr } = runCommand(t, { head: { [CONFIG]: "{ not json" } });
  assert.equal(status, 2);
  assert.equal(stdout, "");
  assert.match(stderr, /^policy-ratchets: ci\/settings\.json is not valid JSON /u);
});
