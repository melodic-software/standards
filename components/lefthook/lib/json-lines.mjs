#!/usr/bin/env node

import { readFileSync } from "node:fs";
import process from "node:process";

function findFault(record) {
  if (record.trim() === "") return "a blank line is not a JSON value";
  try {
    JSON.parse(record);
    return undefined;
  } catch ({ message }) {
    return message.replace(/\p{Cc}/gu, " ");
  }
}

for (const file of process.argv.slice(2)) {
  const text = readFileSync(file, "utf8");
  const records = text === "" ? [] : text.replace(/\n$/u, "").split("\n");
  for (const [index, record] of records.entries()) {
    const fault = findFault(record);
    if (fault === undefined) continue;
    console.error(`${file}:${index + 1}: ${fault}`);
    process.exitCode = 1;
  }
}
