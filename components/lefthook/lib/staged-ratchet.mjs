import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { listChanges, readBlobs, resolveCommit } from "../../max-file-lines/git-changes.mjs";
import { openScope } from "./static-analysis-scope.mjs";

const groupKey = ({ file, rule }) => `${rule}\0${file}`;

function listChangesByParent() {
  const parents = ["HEAD", "MERGE_HEAD"].filter((ref) => resolveCommit(".", ref) !== null);
  return parents.map((ref) => listChanges(".", ref, { staged: true }));
}

const scanAsPosix = (scan, files, root) =>
  scan(files, root).map((finding) => ({
    ...finding,
    file: finding.file.replaceAll(path.sep, "/"),
  }));

// Why: a rule that names folders finds an old text only below the path that it had.
function scanFilesBefore(scan, changes) {
  const contents = readBlobs(
    ".",
    changes.map(({ baseBlob }) => baseBlob),
  );
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "staged-ratchet-"));
  try {
    for (const { baseFile, baseBlob } of changes) {
      const copy = path.join(folder, baseFile);
      fs.mkdirSync(path.dirname(copy), { recursive: true });
      fs.writeFileSync(copy, contents.get(baseBlob));
    }
    const fileByBase = new Map(changes.map(({ file, baseFile }) => [baseFile, file]));
    return scanAsPosix(scan, [...fileByBase.keys()], folder).map((finding) => ({
      ...finding,
      file: fileByBase.get(finding.file),
    }));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

function countBefore(scan, changes, files) {
  const known = changes.filter(({ file, baseBlob }) => baseBlob !== null && files.has(file));
  const findings = known.length === 0 ? [] : scanFilesBefore(scan, known);
  return new Map([...Map.groupBy(findings, groupKey)].map(([key, group]) => [key, group.length]));
}

function findRisenGroups(stagedFiles, { tool, scan }) {
  const { selectFiles, isKept } = openScope(tool);
  const selected = selectFiles(stagedFiles);
  if (selected.length === 0) return [];
  const changesByParent = listChangesByParent();
  const files = selected.filter((file) =>
    changesByParent.every((changes) => changes.some((change) => change.file === file)),
  );
  if (files.length === 0) return [];
  const now = scanAsPosix(scan, files, ".").filter(isKept);
  const filesWithFindings = new Set(now.map(({ file }) => file));
  const countsByParent = changesByParent.map((changes) =>
    countBefore(scan, changes, filesWithFindings),
  );
  return [...Map.groupBy(now, groupKey)]
    .map(([key, group]) => ({
      group,
      allowed: Math.max(0, ...countsByParent.map((counts) => counts.get(key) ?? 0)),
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

export function refuseRisenFindings(tool, scan) {
  try {
    const risen = findRisenGroups(process.argv.slice(2), { tool, scan });
    for (const entry of risen) {
      if (entry.group[0].gate === "report") {
        process.stdout.write(explain(entry));
      } else {
        process.stderr.write(explain(entry));
        process.exitCode = 1;
      }
    }
  } catch (error) {
    process.stderr.write(`standards-${tool}: ${error.message}\n`);
    process.exitCode = 1;
  }
}
