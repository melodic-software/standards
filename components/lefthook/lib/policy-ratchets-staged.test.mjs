import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  automation,
  commitFiles,
  GIT_ENV,
  git,
  useRepository,
  workflowOf,
  writeFiles,
} from "../../policy-ratchets/test-repository.mjs";

const STANDARDS = path.resolve(import.meta.dirname, "../../..");
const REMOTE = ".git/info/lefthook-remotes/standards-main";
const HOOK = `${REMOTE}/.lefthook/pre-commit/standards-policy-ratchets.sh`;
const ON = { "automation.json": automation({ maxWorkflowLines: 2 }) };
const OFF = { "automation.json": automation({ maxWorkflowLines: 2 }, { policyRatchets: false }) };
const BROKEN = { "automation.json": "{" };
const FINDING = /^\[error\] \.github\/workflows\/a\.yml:1: \[max-workflow-lines\]/u;

function useConsumer(t, files) {
  const { rootDir } = useRepository(t);
  const remote = path.join(rootDir, REMOTE);
  fs.mkdirSync(path.dirname(remote), { recursive: true });
  fs.symlinkSync(STANDARDS, remote);
  commitFiles(rootDir, files);
  return rootDir;
}

const run = (rootDir, ...command) =>
  spawnSync(command[0], command.slice(1), { cwd: rootDir, encoding: "utf8", env: GIT_ENV });

const runHook = (rootDir) => run(rootDir, "sh", path.join(rootDir, HOOK));

function runStaged(rootDir, files) {
  writeFiles(rootDir, { ".github/workflows/a.yml": workflowOf(3), ...files });
  git(rootDir, "add", "-A");
  return runHook(rootDir);
}

const inGithubFolder = (settings) => ({ ".github/automation.json": settings["automation.json"] });

const CASES = {
  "a check that is on": [ON, ON, 1, FINDING],
  "a check that is off": [OFF, OFF, 0, /^$/u],
  "the commit that switches the check off": [ON, OFF, 1, FINDING],
  "the commit that switches the check on": [OFF, ON, 1, FINDING],
  "a check that only .github/automation.json sets": [
    inGithubFolder(ON),
    inGithubFolder(ON),
    1,
    FINDING,
  ],
  "a broken automation.json": [
    ON,
    BROKEN,
    1,
    /^standards-policy-ratchets: automation\.json is not/u,
  ],
};
for (const [name, [committed, staged, status, message]] of Object.entries(CASES)) {
  test(`${name} ends with status ${String(status)}`, (t) => {
    const hook = runStaged(useConsumer(t, committed), staged);
    assert.equal(hook.status, status);
    assert.match(hook.stderr, message);
  });
}

const LITERAL_BAN = fileURLToPath(import.meta.resolve("./literal-ban-staged.mjs"));
const SCRIPT = "scripts/label.sh";
const FIXTURE = "scripts/fixtures/label.sh";
const VENDORED = "scripts/vendor/label.sh";
const REPORTERS = {
  "without an automation.json": [{}, "literal-ban"],
  "with an automation.json": [ON, "policy-ratchets"],
  "with an automation.json, in a fixture": [ON, "policy-ratchets", FIXTURE],
  "with an automation.json, in a vendor folder": [ON, "literal-ban", VENDORED],
  "with only a .github/automation.json": [inGithubFolder(ON), "policy-ratchets"],
  "with the policy ratchets off in .github/automation.json": [inGithubFolder(OFF), "literal-ban"],
  "with the policy ratchets off": [OFF, "literal-ban"],
  "with a broken automation.json": [BROKEN, "literal-ban"],
};
for (const [name, [settings, reporter, script = SCRIPT]] of Object.entries(REPORTERS)) {
  test(`${name}, only the ${reporter} hook reports a banned literal`, (t) => {
    const rootDir = useConsumer(t, settings);
    writeFiles(rootDir, { [script]: 'seal "$SCAN_SEAL_PUBLIC_KEY"\n' });
    git(rootDir, "add", "-A");
    const literalBan = [process.execPath, LITERAL_BAN, "--base", "HEAD", "--files", script];
    const reports = {
      "policy-ratchets": runHook(rootDir).stderr,
      "literal-ban": run(rootDir, ...literalBan).stderr,
    };
    const reporters = Object.keys(reports).filter((hook) =>
      reports[hook].includes("legacy-switch-alias"),
    );
    assert.deepEqual(reporters, [reporter]);
  });
}
