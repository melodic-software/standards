import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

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
