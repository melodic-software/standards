import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import {
  buildFlaggedEntries,
  computeStandardsAuditHash,
  mergeAuditState,
  partitionBatches,
  selectDeltaRepositories,
  shouldRunFullSweep,
} from "./audit-fleet.ts";

test("audit-fleet.ts rejects unknown subcommands with a diagnostic error", () => {
  const scriptPath = path.join(import.meta.dirname, "audit-fleet.ts");
  const result = spawnSync(process.execPath, [scriptPath, "nonexistent"], {
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown audit-fleet subcommand 'nonexistent'/u);
});

test("audit-fleet.ts resolve-zizmor-config falls back to repo base config when target has no overlay", (t) => {
  const scriptPath = path.join(import.meta.dirname, "audit-fleet.ts");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fleet-test-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const outputFile = path.join(temp, "github-output.txt");
  const result = spawnSync(process.execPath, [scriptPath, "resolve-zizmor-config"], {
    encoding: "utf8",
    env: {
      ...process.env,
      TARGET_DIR: temp,
      GITHUB_OUTPUT: outputFile,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(outputFile, "utf8").trim(), "config=.github/zizmor.yaml");
  assert.doesNotMatch(result.stderr, /MODULE_TYPELESS_PACKAGE_JSON/u);
});

test("audit-fleet.ts resolve-zizmor-config merges .github/zizmor-local.yaml when target holds the base config", (t) => {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const scriptPath = path.join(import.meta.dirname, "audit-fleet.ts");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fleet-local-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const targetDir = path.join(temp, "target");
  fs.mkdirSync(path.join(targetDir, ".github"), { recursive: true });
  fs.copyFileSync(
    path.join(repoRoot, ".github", "zizmor.yaml"),
    path.join(targetDir, ".github", "zizmor.yaml"),
  );
  fs.writeFileSync(
    path.join(targetDir, ".github", "zizmor-local.yaml"),
    [
      "rules:",
      "  dangerous-triggers:",
      "    ignore:",
      "      - on-pull-request-review.yml",
      "  github-app:",
      "    ignore:",
      "      - maintenance-audit-fleet.yml:50",
      "",
    ].join("\n"),
    "utf8",
  );
  const outputFile = path.join(temp, "github-output.txt");
  const result = spawnSync(process.execPath, [scriptPath, "resolve-zizmor-config"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      TARGET_DIR: targetDir,
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: outputFile,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /MODULE_TYPELESS_PACKAGE_JSON/u);
  const outputLine = fs.readFileSync(outputFile, "utf8").trim();
  assert.ok(outputLine.startsWith("config="));
  const mergedPath = outputLine.slice("config=".length);
  const mergedText = fs.readFileSync(mergedPath, "utf8");
  assert.match(mergedText, /unpinned-uses:/u);
  assert.match(mergedText, /on-pull-request-review\.yml/u);
  assert.match(mergedText, /maintenance-audit-fleet\.yml:50/u);
});

test("audit-fleet.ts resolve-zizmor-config merges consumer .github/zizmor.yaml overlay", (t) => {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const scriptPath = path.join(import.meta.dirname, "audit-fleet.ts");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fleet-consumer-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const targetDir = path.join(temp, "target");
  fs.mkdirSync(path.join(targetDir, ".github"), { recursive: true });
  fs.writeFileSync(
    path.join(targetDir, ".github", "zizmor.yaml"),
    ["rules:", "  dangerous-triggers:", "    ignore:", "      - on-pr.yml", ""].join("\n"),
    "utf8",
  );
  const outputFile = path.join(temp, "github-output.txt");
  const result = spawnSync(process.execPath, [scriptPath, "resolve-zizmor-config"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      TARGET_DIR: targetDir,
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: outputFile,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const mergedPath = fs.readFileSync(outputFile, "utf8").trim().slice("config=".length);
  const mergedText = fs.readFileSync(mergedPath, "utf8");
  assert.match(mergedText, /unpinned-uses:/u);
  assert.match(mergedText, /on-pr\.yml/u);
});

test("audit-fleet.ts resolve-zizmor-config joins an overlay that repeats the shared ignores without duplicates", (t) => {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const scriptPath = path.join(import.meta.dirname, "audit-fleet.ts");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fleet-shared-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const sharedConfig = parseYaml(
    fs.readFileSync(path.join(repoRoot, ".github", "zizmor.yaml"), "utf8"),
  );
  const sharedIgnores: string[] = sharedConfig.rules["dangerous-triggers"].ignore;
  const targetDir = path.join(temp, "target");
  fs.mkdirSync(path.join(targetDir, ".github"), { recursive: true });
  fs.writeFileSync(
    path.join(targetDir, ".github", "zizmor.yaml"),
    [
      "rules:",
      "  dangerous-triggers:",
      "    ignore:",
      ...[...sharedIgnores, "on-command-label.yml"].map((entry) => `      - ${entry}`),
      "",
    ].join("\n"),
    "utf8",
  );
  const outputFile = path.join(temp, "github-output.txt");
  const result = spawnSync(process.execPath, [scriptPath, "resolve-zizmor-config"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      TARGET_DIR: targetDir,
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: outputFile,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const mergedPath = fs.readFileSync(outputFile, "utf8").trim().slice("config=".length);
  const merged = parseYaml(fs.readFileSync(mergedPath, "utf8"));
  assert.deepEqual(merged.rules, {
    ...sharedConfig.rules,
    "dangerous-triggers": { ignore: [...sharedIgnores, "on-command-label.yml"] },
  });
});

test("computeStandardsAuditHash follows the ci-workflows merge script and stops when it is missing", (t) => {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fleet-ci-workflows-"));
  const previousCheckout = process.env.CI_WORKFLOWS_DIR;
  t.after(() => {
    if (previousCheckout === undefined) delete process.env.CI_WORKFLOWS_DIR;
    else process.env.CI_WORKFLOWS_DIR = previousCheckout;
    fs.rmSync(checkout, { recursive: true, force: true });
  });
  process.env.CI_WORKFLOWS_DIR = checkout;
  assert.throws(
    () => computeStandardsAuditHash(repoRoot),
    /merge-config\.mjs: the zizmor config merge script is missing\. Fix: .*CI_WORKFLOWS_DIR/u,
  );

  const script = path.join(
    checkout,
    ".github",
    "actions",
    "resolve-zizmor-config",
    "merge-config.mjs",
  );
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, "export const version = 1;\n", "utf8");
  const before = computeStandardsAuditHash(repoRoot);
  assert.equal(computeStandardsAuditHash(repoRoot), before);
  fs.writeFileSync(script, "export const version = 2;\n", "utf8");
  assert.notEqual(computeStandardsAuditHash(repoRoot), before);
});

test("shouldRunFullSweep forces full sweep on workflow_dispatch, Sundays, or standards config change", () => {
  const prior = { schemaVersion: 1 as const, standardsConfigHash: "hash-a", passed: {} };
  const wednesday = new Date("2026-12-16T08:53:00Z");
  const sunday = new Date("2026-12-20T08:53:00Z");

  assert.equal(
    shouldRunFullSweep({
      eventName: "schedule",
      now: wednesday,
      priorState: prior,
      standardsConfigHash: "hash-a",
    }),
    false,
  );
  assert.equal(
    shouldRunFullSweep({
      eventName: "workflow_dispatch",
      now: wednesday,
      priorState: prior,
      standardsConfigHash: "hash-a",
    }),
    true,
  );
  assert.equal(
    shouldRunFullSweep({
      eventName: "schedule",
      now: sunday,
      priorState: prior,
      standardsConfigHash: "hash-a",
    }),
    true,
  );
  assert.equal(
    shouldRunFullSweep({
      eventName: "schedule",
      now: wednesday,
      priorState: prior,
      standardsConfigHash: "hash-b",
    }),
    true,
  );
});

test("selectDeltaRepositories skips unchanged passing repos and partitionBatches bounds VMs to 1-4", () => {
  const repos = Array.from({ length: 18 }, (_, index) => ({
    repository: `repo-${String(index + 1).padStart(2, "0")}`,
    private: index >= 9,
    sandbox: false,
    installed: true,
    headSha: `sha-${String(index + 1)}`,
  }));
  const fullBatches = partitionBatches(repos);
  assert.ok(fullBatches.length >= 1 && fullBatches.length <= 4);
  assert.equal(
    fullBatches.reduce((sum, batch) => sum + batch.repositories.length, 0),
    18,
  );
  for (const batch of fullBatches) {
    assert.ok(batch.repositories.every((repo) => repo.private === batch.private));
  }

  const priorState = {
    schemaVersion: 1 as const,
    standardsConfigHash: "hash-a",
    passed: Object.fromEntries(repos.slice(0, 16).map((repo) => [repo.repository, repo.headSha])),
  };
  const delta = selectDeltaRepositories(repos, priorState, false);
  assert.deepEqual(
    delta.map((repo) => repo.repository),
    ["repo-17", "repo-18"],
  );
  const deltaBatches = partitionBatches(delta);
  assert.equal(deltaBatches.length, 1);
  assert.equal(deltaBatches[0]?.repositories_csv, "repo-17,repo-18");
});

test("mergeAuditState and buildFlaggedEntries preserve skipped passing repos and exclude failing ones", () => {
  const allRepos = [
    { repository: "unchanged", private: false, sandbox: false, installed: true, headSha: "sha-1" },
    { repository: "fixed", private: true, sandbox: false, installed: true, headSha: "sha-2" },
    { repository: "broken", private: false, sandbox: false, installed: true, headSha: "sha-3" },
    { repository: "external", private: false, sandbox: false, installed: false, headSha: "sha-4" },
  ];
  const batchReports = [
    {
      batchId: "public-1",
      results: [
        {
          repository: "broken",
          private: false,
          sandbox: false,
          installed: true,
          headSha: "sha-3",
          passed: false,
          failedChecks: ["Audit with zizmor"],
        },
        {
          repository: "external",
          private: false,
          sandbox: false,
          installed: false,
          headSha: "sha-4",
          passed: false,
          failedChecks: ["Check action pins"],
        },
      ],
    },
    {
      batchId: "private-1",
      results: [
        {
          repository: "fixed",
          private: true,
          sandbox: false,
          installed: true,
          headSha: "sha-2",
          passed: true,
          failedChecks: [],
        },
      ],
    },
  ];
  const merged = mergeAuditState({
    allRepos,
    priorState: {
      schemaVersion: 1,
      standardsConfigHash: "hash-a",
      passed: { unchanged: "sha-1", broken: "sha-old" },
    },
    batchReports,
    standardsConfigHash: "hash-a",
  });
  assert.deepEqual(merged.passed, { unchanged: "sha-1", fixed: "sha-2" });

  const { flagged, uninstalled } = buildFlaggedEntries(
    batchReports,
    new Map([["public-1", "https://example.invalid/jobs/1"]]),
    "https://example.invalid/runs/1",
  );
  assert.deepEqual(flagged, [
    {
      repository: "broken",
      installed: true,
      private: false,
      sandbox: false,
      url: "https://example.invalid/jobs/1",
      failed: ["Audit with zizmor"],
    },
  ]);
  assert.deepEqual(uninstalled, [
    { repository: "external", url: "https://example.invalid/jobs/1" },
  ]);
});
