#!/usr/bin/env node

import fs from "node:fs";
import process from "node:process";

const ABSENT = 1;
const MALFORMED = 2;
const UNUSABLE = 4;
const MISPLACED = 5;
const POSITIVE_INTEGER = "get_positive_integer";
const READERS = new Set(["get", "list", "get_line", "list_lines", POSITIVE_INTEGER]);
const BYTE_ORDER_MARK = /^\uFEFF/;
const CONTROL_CHARACTER = /\p{Cc}/u;

const [file, queries] = process.argv.slice(2);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNumberOrBoolean(value) {
  return typeof value === "number" || typeof value === "boolean";
}

function isOneLine(value) {
  return isNumberOrBoolean(value) || (typeof value === "string" && !CONTROL_CHARACTER.test(value));
}

function readRoot() {
  let raw;
  try {
    raw = fs.readFileSync(file === "-" ? 0 : file, "utf8").replace(BYTE_ORDER_MARK, "");
  } catch {
    return { status: ABSENT };
  }
  if (raw.trim() === "") return {};
  try {
    return { value: JSON.parse(raw) };
  } catch {
    return { status: MALFORMED };
  }
}

function findValue(root, { keyPath, isStrict, isNullAbsent }) {
  if (root.status) return root;
  if (!isObject(root.value)) return { status: isStrict ? MALFORMED : ABSENT };
  let { value } = root;
  for (const key of keyPath.split(".")) {
    const isMisplaced = isStrict && !isObject(value) && !(isNullAbsent && value === null);
    if (isMisplaced) return { status: MISPLACED };
    if (!isObject(value) || !Object.hasOwn(value, key)) return { status: ABSENT };
    value = value[key];
  }
  return { value };
}

function readList(value, isStrict) {
  if (isStrict && value !== null && !(Array.isArray(value) && value.every(isOneLine))) {
    return { status: UNUSABLE };
  }
  if (!Array.isArray(value)) return { status: ABSENT };
  const isPlain = value.every((item) => typeof item === "string" || isNumberOrBoolean(item));
  return isPlain
    ? { lines: value.map(String).filter((item) => item !== "") }
    : { status: MALFORMED };
}

function readScalar(value, isStrict) {
  if (isStrict && value !== null && !(isOneLine(value) && value !== "")) {
    return { status: UNUSABLE };
  }
  const isText = typeof value === "string" && value !== "";
  return isText || isNumberOrBoolean(value) ? { lines: [String(value)] } : { status: ABSENT };
}

function readPositiveInteger(value) {
  return Number.isInteger(value) && value > 0 ? { lines: [String(value)] } : { status: UNUSABLE };
}

function answer(root, query) {
  const [reader, keyPath] = query.split(":");
  if (!READERS.has(reader) || !keyPath) return { status: MALFORMED };
  const isStrict = reader.includes("_");
  const isNullAbsent = reader !== POSITIVE_INTEGER;
  const { status, value } = findValue(root, { keyPath, isStrict, isNullAbsent });
  if (status) return { status };
  if (reader === POSITIVE_INTEGER) return readPositiveInteger(value);
  return reader.startsWith("list") ? readList(value, isStrict) : readScalar(value, isStrict);
}

const root = readRoot();
for (const query of queries.split(" ")) {
  const { status = 0, lines = [] } = answer(root, query);
  const printed = lines.flatMap((line) => line.split("\n"));
  process.stdout.write([`${String(status)} ${String(printed.length)}`, ...printed, ""].join("\n"));
}
