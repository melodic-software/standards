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
  const records = readFileSync(file, "utf8").replace(/\n$/u, "").split("\n");
  const isEmpty = records.length === 1 && records[0] === "";
  for (const [index, record] of isEmpty ? [] : records.entries()) {
    const fault = findFault(record);
    if (fault === undefined) continue;
    console.error(`${file}:${index + 1}: ${fault}`);
    process.exitCode = 1;
  }
}
