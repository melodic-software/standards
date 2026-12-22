import { readFileSync } from "node:fs";
import path from "node:path";

const DEFAULT_POLICY_PATH = path.resolve(import.meta.dirname, "..", "policy.json");

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

export const DEFAULT_RATCHETS = deepFreeze(JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8")));
