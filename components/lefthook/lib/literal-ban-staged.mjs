#!/usr/bin/env node

import process from "node:process";

import { main } from "../../literal-ban-policy/check-literal-bans.mjs";
import {
  LITERAL_SKIPPED_PATH_RE,
  normalizePath,
} from "../../literal-ban-policy/lib/repository-paths.mjs";
import { hasRootSettings, isCheckOn } from "./check-settings.mjs";

function runsPolicyRatchets() {
  try {
    return hasRootSettings() && isCheckOn("policy-ratchets");
  } catch {
    return false;
  }
}

const isSkippedByPolicyRatchets = (file) => LITERAL_SKIPPED_PATH_RE.test(normalizePath(file));

await main(
  process.argv.slice(2),
  runsPolicyRatchets() ? { isInScope: isSkippedByPolicyRatchets } : {},
);
