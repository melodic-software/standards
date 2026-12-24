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

const LITERAL_BAN = fileURLToPath(import.meta.resolve("./literal-ban-staged.mjs"));
const SCRIPT = "scripts/label.sh";
const FIXTURE = "scripts/fixtures/label.sh";
const VENDORED = "scripts/vendor/label.sh";
const REPORTERS = {
  "without an automation.json": [{}, "literal-ban"],
  "with an automation.json": [ON, "policy-ratchets"],
  "with an automation.json, in a fixture": [ON, "policy-ratchets", FIXTURE],
  "with an automation.json, in a vendor folder": [ON, "literal-ban", VENDORED],
  "with only a .github/automation.json": [
    { ".github/automation.json": ON["automation.json"] },
    "literal-ban",
  ],
  "with the policy ratchets off": [OFF, "literal-ban"],
  "with a broken automation.json": [BROKEN, "literal-ban"],
};
for (const [name, [settings, reporter, script = SCRIPT]] of Object.entries(REPORTERS)) {
  test(`${name}, only the ${reporter} hook reports a banned literal`, (t) => {
    const { rootDir } = useRepository(t);
    commitFiles(rootDir, settings);
    writeFiles(rootDir, { [script]: "gh label create a\n" });
    git(rootDir, "add", "-A");
    const run = (program, ...args) =>
      spawnSync(process.execPath, [program, ...args], {
        cwd: rootDir,
        encoding: "utf8",
        env: GIT_ENV,
      });
    const reports = {
      "policy-ratchets": Object.hasOwn(settings, "automation.json") ? run(COMMAND).stderr : "",
      "literal-ban": run(LITERAL_BAN, "--base", "HEAD", "--files", script).stderr,
    };
    const reporters = Object.keys(reports).filter((hook) =>
      reports[hook].includes("adhoc-gh-label-create"),
    );
    assert.deepEqual(reporters, [reporter]);
  });
}
