import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { runPolicyRatchets } from "./check-policy-ratchets.mjs";

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

function git(cwd, ...args) {
  execFileSync("git", args, { cwd, env: GIT_ENV, stdio: "pipe" });
}

function commitConfig(rootDir, checks) {
  fs.writeFileSync(path.join(rootDir, "automation.json"), JSON.stringify({ checks }));
  git(rootDir, "add", "-A");
  git(rootDir, "commit", "-q", "-m", "configure");
}

function useRepository(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "policy-ratchets-configuration-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const rootDir = path.join(parent, "upstream");
  git(parent, "init", "-q", "-b", "main", rootDir);
  return { parent, rootDir };
}

function configurationErrorOf(options) {
  let message = "";
  assert.throws(
    () => runPolicyRatchets(options),
    (error) => {
      message = error.message;
      return error.name === "ConfigurationError";
    },
  );
  assert.match(message, /\. Fix: \S.*\. Not a fix: \S.*\.$/u);
  return message;
}

const INVALID_MODES = [
  { key: "checks.ratchets.mode", value: "enforce", checks: { ratchets: { mode: "enforce" } } },
  { key: "checks.ratchets.mode", value: true, checks: { ratchets: { mode: true } } },
  { key: "checks.ratchets.mode", value: null, checks: { ratchets: { mode: null } } },
  {
    key: "checks.runChecks.policyRatchetsMode",
    value: "strict",
    checks: { runChecks: { policyRatchetsMode: "strict" }, ratchets: { mode: "enforcing" } },
  },
];

for (const { key, value, checks } of INVALID_MODES) {
  test(`${key} ${JSON.stringify(value)} is an error until the key is deleted`, (t) => {
    const { rootDir } = useRepository(t);
    commitConfig(rootDir, checks);
    const message = configurationErrorOf({ rootDir });
    assert.ok(message.startsWith(`automation.json: ${key} is ${JSON.stringify(value)}.`), message);

    git(rootDir, "checkout", "-q", "-b", "repair");
    commitConfig(rootDir, { ratchets: {} });
    const repaired = runPolicyRatchets({ rootDir, baseRef: "main" });
    assert.equal(repaired.ok, true);
    assert.equal(repaired.mode, "enforcing");
    assert.ok(repaired.configWarning.includes(key), repaired.configWarning);
  });
}

for (const baseRef of ["trunk", "origin/trunk"]) {
  test(`the stated fetch makes ${baseRef} resolve in a single-branch clone`, (t) => {
    const { parent, rootDir } = useRepository(t);
    commitConfig(rootDir, {});
    git(rootDir, "branch", "trunk");
    const clone = path.join(parent, "clone");
    git(parent, "clone", "-q", "--single-branch", "--branch", "main", rootDir, clone);

    const message = configurationErrorOf({ rootDir: clone, baseRef });
    const command = /Fix: run git (fetch \S+ \S+), then run again\./u.exec(message);
    git(clone, ...command[1].split(" "));
    assert.equal(runPolicyRatchets({ rootDir: clone, baseRef }).ok, true);
  });
}
