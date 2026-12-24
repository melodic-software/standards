#!/usr/bin/env node

import process from "node:process";

import { main } from "../../literal-ban-policy/check-literal-bans.mjs";
import { hasSettings, isCheckOn } from "./check-settings.mjs";

function isJudgedByPolicyRatchets() {
  try {
    return hasSettings() && isCheckOn("policy-ratchets");
  } catch {
    return false;
  }
}

if (!isJudgedByPolicyRatchets()) await main(process.argv.slice(2));
