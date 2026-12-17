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

test("audit-fleet.ts resolve-zizmor-config falls back to repo base config when target has no overlay", () => {
  const scriptPath = path.join(import.meta.dirname, "audit-fleet.ts");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fleet-test-"));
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
});
