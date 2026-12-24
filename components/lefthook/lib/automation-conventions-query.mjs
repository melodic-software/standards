#!/usr/bin/env node

import fs from "node:fs";
import process from "node:process";

const ABSENT = 4;
const MALFORMED = 5;
const UNUSABLE = 6;
const CONTROL_CHARACTER = /\p{Cc}/u;

const [file, keyPath, mode] = process.argv.slice(2);
if (!file || !keyPath || !["get", "list", "line", "lines"].includes(mode)) {
  process.exit(MALFORMED);
}
const strict = mode === "line" || mode === "lines";
const wantsList = mode === "list" || mode === "lines";

function isOneLine(value) {
  return (
    typeof value === "number" ||
    typeof value === "boolean" ||
    (typeof value === "string" && !CONTROL_CHARACTER.test(value))
  );
}

let raw;
try {
  raw = fs.readFileSync(file === "-" ? 0 : file, "utf8");
} catch {
  process.exit(ABSENT);
}

if (raw.trim() === "") {
  process.exit(strict ? MALFORMED : ABSENT);
}

let cur;
try {
  cur = JSON.parse(raw);
} catch {
  process.exit(MALFORMED);
}

if (cur === null || typeof cur !== "object" || Array.isArray(cur)) {
  process.exit(strict ? MALFORMED : ABSENT);
}

for (const seg of keyPath.split(".")) {
  if (cur === null || typeof cur !== "object" || Array.isArray(cur) || !Object.hasOwn(cur, seg)) {
    process.exit(ABSENT);
  }
  cur = cur[seg];
}

if (strict && cur !== null) {
  const usable = wantsList
    ? Array.isArray(cur) && cur.every(isOneLine)
    : isOneLine(cur) && cur !== "";
  if (!usable) {
    process.exit(UNUSABLE);
  }
}

if (!wantsList) {
  if (typeof cur === "string" && cur.length > 0) {
    process.stdout.write(`${cur}\n`);
    process.exit(0);
  }
  if (typeof cur === "number" || typeof cur === "boolean") {
    process.stdout.write(`${String(cur)}\n`);
    process.exit(0);
  }
  process.exit(ABSENT);
}

if (!Array.isArray(cur)) {
  process.exit(ABSENT);
}

const out = [];
for (const item of cur) {
  if (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") {
    process.exit(MALFORMED);
  }
  const s = String(item);
  if (s.length > 0) {
    out.push(s);
  }
}

if (out.length > 0) {
  process.stdout.write(`${out.join("\n")}\n`);
}
