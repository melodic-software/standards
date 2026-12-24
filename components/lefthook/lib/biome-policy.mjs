import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { isSwitchedOn, readChecks, readMode, readWorktreeChecks } from "./check-settings.mjs";

const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../../..");
const DEFAULTS_FILE = "components/check-defaults/check-defaults.json";
const POLICY_BY_MODE = { enforcing: "enforced", auto: "new-errors", advisory: "off" };
const STRICTEST_FIRST = ["enforced", "new-errors", "unmanaged", "off"];

function readSharedMode() {
  try {
    const mode = readMode(
      JSON.parse(readFileSync(path.join(STANDARDS_ROOT, DEFAULTS_FILE))),
      "biome",
    );
    if (Object.hasOwn(POLICY_BY_MODE, mode)) return mode;
  } catch {}
  throw new Error(
    `${STANDARDS_ROOT}/${DEFAULTS_FILE} is missing, invalid JSON or without a static analysis mode, so Biome was not run. Fix: git -C '${STANDARDS_ROOT}' checkout HEAD -- ${DEFAULTS_FILE}. If that does not help, correct the file in melodic-software/standards. Not a fix: editing automation.json or bypassing the hook.`,
  );
}

function policyOf(checks) {
  if (!isSwitchedOn({ runChecks: checks.runChecks }, "biome")) return "unmanaged";
  if (!isSwitchedOn(checks, "biome")) return "off";
  return POLICY_BY_MODE[readMode(checks, "biome") ?? readSharedMode()] ?? "off";
}

function readWorktreePolicy() {
  const checks = readWorktreeChecks();
  return checks === null ? "unmanaged" : policyOf(checks);
}

function readCommitPolicy() {
  const { committed, staged } = readChecks();
  const policies = [policyOf(committed ?? {}), policyOf(staged)];
  return STRICTEST_FIRST.find((policy) => policies.includes(policy));
}

const [caller, settingsSource] = process.argv.slice(2);
try {
  process.stdout.write(settingsSource === "worktree" ? readWorktreePolicy() : readCommitPolicy());
} catch (error) {
  process.stderr.write(`${caller}: ${error.message}\n`);
  process.exitCode = 1;
}
