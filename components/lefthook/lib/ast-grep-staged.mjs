#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { listChanges, readBlobs, resolveCommit } from "../../max-file-lines/git-changes.mjs";
import { spawnTool } from "./spawn-tool.mjs";
import { openScope } from "./static-analysis-scope.mjs";

const RULES = path.resolve(import.meta.dirname, "../../ast-grep/sgconfig.yaml");
const FINDINGS_STATUS = 1;

const groupKey = ({ file, rule }) => `${rule}\0${file}`;

function scan(files) {
  if (files.length === 0) return [];
  const run = spawnTool("ast-grep", ["scan", "--config", RULES, "--json=compact", "--", ...files], {
    encoding: "utf8",
    maxBuffer: Number.POSITIVE_INFINITY,
  });
  if (run.error) throw run.error;
  if (run.status !== 0 && run.status !== FINDINGS_STATUS) {
    throw new Error(`ast-grep exited ${String(run.status)}: ${run.stderr.trim()}`);
  }
  return JSON.parse(run.stdout).map(({ file, ruleId, message, range }) => ({
    file: file.replaceAll("\\", "/"),
    rule: ruleId,
    line: range.start.line + 1,
    message,
  }));
}

function countFindingsBefore(changes) {
  const known = changes.filter(({ baseBlob }) => /[^0]/u.test(baseBlob ?? ""));
  const contents = readBlobs(
    ".",
    known.map(({ baseBlob }) => baseBlob),
  );
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ast-grep-staged-"));
  try {
    const fileByCopy = new Map(
      known.map(({ file, baseBlob }, index) => {
        const copy = path.join(folder, `${String(index)}${path.extname(file)}`);
        fs.writeFileSync(copy, contents.get(baseBlob));
        return [path.basename(copy), file];
      }),
    );
    const findings = scan([...fileByCopy.keys()].map((name) => path.join(folder, name)));
    return Map.groupBy(findings, ({ file, rule }) =>
      groupKey({ file: fileByCopy.get(path.basename(file)), rule }),
    );
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

function findRisenGroups(stagedFiles) {
  const { selectFiles, isKept } = openScope("ast-grep");
  const findings = scan(selectFiles(stagedFiles)).filter(isKept);
  if (findings.length === 0) return [];
  const parents = ["HEAD", "MERGE_HEAD"].filter((ref) => resolveCommit(".", ref) !== null);
  const changesByParent = parents.map((ref) => listChanges(".", ref, { staged: true }));
  const differsFromEachParent = ({ file }) =>
    changesByParent.every((changes) => changes.some((change) => change.file === file));
  const groups = Map.groupBy(findings.filter(differsFromEachParent), groupKey);
  if (groups.size === 0) return [];
  const files = new Set([...groups.values()].map(([{ file }]) => file));
  const before = changesByParent.map((changes) =>
    countFindingsBefore(changes.filter(({ file }) => files.has(file))),
  );
  return [...groups]
    .map(([key, group]) => ({
      group,
      allowed: Math.max(0, ...before.map((counts) => counts.get(key)?.length ?? 0)),
    }))
    .filter(({ group, allowed }) => group.length > allowed);
}

function explain({ group, allowed }) {
  const [{ file, rule }] = group;
  const findings = group.map(
    ({ line, message }) => `${file}:${String(line)}: [${rule}] ${message}`,
  );
  const count = `${file}: [${rule}] ${String(allowed)} before, ${String(group.length)} now.`;
  return `${[...findings, count].join("\n")}\n`;
}

try {
  const risen = findRisenGroups(process.argv.slice(2));
  if (risen.length > 0) {
    process.stderr.write(risen.map(explain).join(""));
    process.exitCode = 1;
  }
} catch (error) {
  process.stderr.write(`standards-ast-grep: ${error.message}\n`);
  process.exitCode = 1;
}
