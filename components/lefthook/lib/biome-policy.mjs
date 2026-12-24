import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { isSwitchedOn, readMode, readWorktreeChecks } from "./check-settings.mjs";

const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../../..");
const DEFAULTS_FILE = "components/check-defaults/check-defaults.json";
const POLICY_BY_MODE = { enforcing: "enforced", auto: "new-errors", advisory: "off" };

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

function readPolicy() {
  const checks = readWorktreeChecks();
  if (!isSwitchedOn({ runChecks: checks.runChecks }, "biome")) return "unmanaged";
  if (!isSwitchedOn(checks, "biome")) return "off";
  return POLICY_BY_MODE[readMode(checks, "biome") ?? readSharedMode()] ?? "off";
}

try {
  process.stdout.write(readPolicy());
} catch (error) {
  process.stderr.write(`${process.argv[2]}: ${error.message}\n`);
  process.exitCode = 1;
}
