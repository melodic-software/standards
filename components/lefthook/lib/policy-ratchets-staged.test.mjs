import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  automation,
  commitFiles,
  functionOf,
  GIT_ENV,
  git,
  useRepository,
  writeFiles,
} from "../../policy-ratchets/test-repository.mjs";

const COMMAND = fileURLToPath(import.meta.resolve("./policy-ratchets-staged.mjs"));
const ON = { "automation.json": automation({ maxParams: 2 }) };
const OFF = { "automation.json": automation({ maxParams: 2 }, { policyRatchets: false }) };
const BROKEN = { "automation.json": "{" };
const FINDING = /^\[error\] src\/a\.js:1: \[max-params\]/u;

function runStaged(rootDir, files) {
  writeFiles(rootDir, { "src/a.js": functionOf(3), ...files });
  git(rootDir, "add", "-A");
  return spawnSync(process.execPath, [COMMAND], { cwd: rootDir, encoding: "utf8", env: GIT_ENV });
}

const CASES = {
  "a check that is on": [ON, ON, 1, FINDING],
  "a check that is off": [OFF, OFF, 0, /^$/u],
  "the commit that switches the check off": [ON, OFF, 1, FINDING],
  "the commit that switches the check on": [OFF, ON, 1, FINDING],
  "a broken automation.json": [
    ON,
    BROKEN,
    1,
    /^standards-policy-ratchets: automation\.json is not/u,
  ],
};
for (const [name, [committed, staged, status, message]] of Object.entries(CASES)) {
  test(`${name} ends with status ${String(status)}`, (t) => {
    const { rootDir } = useRepository(t);
    commitFiles(rootDir, committed);
    const run = runStaged(rootDir, staged);
    assert.equal(run.status, status);
    assert.match(run.stderr, message);
  });
}
