#!/usr/bin/env node

import process from "node:process";

import { main } from "../../policy-ratchets/check-policy-ratchets.mjs";
import { isCheckOn } from "./check-settings.mjs";

const CHECK = "policy-ratchets";

try {
  if (isCheckOn(CHECK)) main(["--root", ".", "--staged"]);
} catch (error) {
  process.stderr.write(`standards-${CHECK}: ${error.message}\n`);
  process.exitCode = 1;
}
