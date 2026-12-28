import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import process from "node:process";

import { compileRules, scanFileContent, selectRules } from "./check-literal-bans.mjs";
import { DEFAULT_POLICY_PATH } from "./lib/exceptions.mjs";

export const SCRIPT = "scripts/sample.sh";
export const WORKFLOW = ".github/workflows/sample.yml";
export const ACTION = ".github/actions/sample/action.yml";
export const RULES = compileRules(JSON.parse(await readFile(DEFAULT_POLICY_PATH, "utf8")));
export const scan = (rel, content) => scanFileContent(content, rel, selectRules(rel, RULES));
export const findRules = (rel, content) => scan(rel, content).map(({ rule }) => rule);
export const linesOf = (ruleId, content, rel = SCRIPT) =>
  scan(rel, content).flatMap(({ rule, line }) => (rule === ruleId ? [line] : []));
export const STEPS = { [WORKFLOW]: "jobs:\n  build:\n    steps:\n", [ACTION]: "runs:\n  steps:\n" };
export const toStep = (command, rel = WORKFLOW) =>
  `${STEPS[rel]}    - run: |\n${command.replaceAll(/^/gmu, "        ")}`;

export function assertJudged(ruleId, { banned, allowed }, rel = SCRIPT) {
  const toFile = (command) => (STEPS[rel] ? toStep(command, rel) : `${command}\n`);
  const isFound = (command) => findRules(rel, toFile(command)).includes(ruleId);
  assert.deepEqual(
    banned.filter((command) => !isFound(command)),
    [],
    "not found",
  );
  assert.deepEqual(allowed.filter(isFound), [], "found by mistake");
}

export const runBash = (program, env = {}) =>
  spawnSync("bash", ["-c", program], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } })
    .stdout;
