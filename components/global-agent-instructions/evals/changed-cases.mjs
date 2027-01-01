import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { fingerprint } from "./cases.mjs";

const CASES = "components/global-agent-instructions/evals/cases";
const CASE_FILE = /^[a-z0-9-]+\/[a-z0-9-]+\.json$/u;
const CASE_ID = /^[A-Za-z0-9-]+$/u;
const TEXTS = ["prompt", "passIf", "failIf", "good", "bad"];
const REGULAR_FILE = "100644";
const MAX_BUFFER = 64 * 1024 * 1024;

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: MAX_BUFFER });

function listChangedFiles(base, head) {
  const fields = git("diff", "--raw", "-z", "--no-abbrev", "--no-renames", base, head, "--", CASES);
  return [...fields.matchAll(/:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\0([^\0]+)\0/gu)].map(
    ([, , mode, before, after, state, file]) => ({
      name: path.posix.relative(CASES, file),
      mode,
      before: state === "A" ? undefined : before,
      after: state === "D" ? undefined : after,
    }),
  );
}

const isText = (value) => typeof value === "string" && value.length > 0;

function isCase(entry) {
  return (
    isText(entry?.id) &&
    CASE_ID.test(entry.id) &&
    TEXTS.every((field) => isText(entry[field])) &&
    Object.values(entry.files ?? {}).every((text) => typeof text === "string")
  );
}

function readCases(blob, name) {
  let entries;
  try {
    entries = JSON.parse(git("cat-file", "blob", blob));
  } catch {
    throw new Error(`${JSON.stringify(name)} is no valid JSON.`);
  }
  if (!Array.isArray(entries) || !entries.every(isCase)) {
    throw new Error(`${JSON.stringify(name)} is no list of complete cases.`);
  }
  return entries;
}

const gradedParts = (entry) => JSON.stringify([fingerprint(entry), entry.good, entry.bad]);

/** The cases that `head` adds or changes since it left the checked out commit, by file. It reads git objects and never checks out a file of `head`, and its errors quote no content. */
export function findChangedCases(head) {
  const base = git("merge-base", "HEAD", head).trim();
  const files = listChangedFiles(base, head);
  const added = files.filter(({ after }) => after);
  for (const { name, mode } of added) {
    if (!CASE_FILE.test(name) || mode !== REGULAR_FILE) {
      throw new Error(`${JSON.stringify(name)} is no file with the name <set>/<topic>.json.`);
    }
  }
  const known = new Set(
    files
      .filter(({ before }) => before)
      .flatMap(({ before, name }) => readCases(before, name))
      .map((entry) => `${entry.id} ${gradedParts(entry)}`),
  );
  return added
    .map(({ after, name }) => ({
      name,
      cases: readCases(after, name).filter(
        (entry) => !known.has(`${entry.id} ${gradedParts(entry)}`),
      ),
    }))
    .filter(({ cases }) => cases.length > 0);
}

function main() {
  const { values } = parseArgs({ options: { head: { type: "string" }, out: { type: "string" } } });
  const changed = findChangedCases(values.head);
  for (const { name, cases } of changed) {
    const file = path.join(values.out, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(cases, null, 2)}\n`);
  }
  const ids = changed.flatMap(({ cases }) => cases.map(({ id }) => id));
  console.warn(`Changed cases: ${ids.join(", ") || "none"}`);
  process.stdout.write(`${ids.length}\n`);
}

if (import.meta.main) main();
