import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { listChanges, readBlobs, resolveCommit } from "../../max-file-lines/git-changes.mjs";
import { openScope } from "./static-analysis-scope.mjs";

const groupKey = ({ file, rule }) => `${rule}\0${file}`;
const parentKey = (parent, key) => `${String(parent)}\0${key}`;

function listChangesByParent() {
  const parents = ["HEAD", "MERGE_HEAD"].filter((ref) => resolveCommit(".", ref) !== null);
  return parents.map((ref) => listChanges(".", ref, { staged: true }));
}

function copyFilesBefore(folder, changesByParent, files) {
  const known = changesByParent.flatMap((changes, parent) =>
    changes
      .filter(({ file, baseBlob }) => baseBlob !== null && files.includes(file))
      .map(({ file, baseBlob }) => ({ parent, file, baseBlob })),
  );
  const contents = readBlobs(
    ".",
    known.map(({ baseBlob }) => baseBlob),
  );
  return new Map(
    known.map(({ parent, file, baseBlob }, index) => {
      const name = `${path.basename(folder)}-${String(index)}${path.extname(file)}`;
      fs.writeFileSync(path.join(folder, name), contents.get(baseBlob));
      return [name, { parent, file }];
    }),
  );
}

function scanWithFilesBefore(scan, files, changesByParent) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "staged-ratchet-"));
  try {
    const originByCopy = copyFilesBefore(folder, changesByParent, files);
    const copies = [...originByCopy.keys()].map((name) => path.join(folder, name));
    const originOf = ({ file }) => originByCopy.get(path.basename(file));
    const findings = scan([...files, ...copies]);
    return {
      now: findings
        .filter((finding) => originOf(finding) === undefined)
        .map((finding) => ({ ...finding, file: finding.file.replaceAll(path.sep, "/") })),
      before: Map.groupBy(
        findings.filter((finding) => originOf(finding) !== undefined),
        (finding) => {
          const { parent, file } = originOf(finding);
          return parentKey(parent, groupKey({ file, rule: finding.rule }));
        },
      ),
    };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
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
  const { now, before } = scanWithFilesBefore(scan, files, changesByParent);
  return [...Map.groupBy(now.filter(isKept), groupKey)]
    .map(([key, group]) => ({
      group,
      allowed: Math.max(
        0,
        ...changesByParent.map((_, parent) => before.get(parentKey(parent, key))?.length ?? 0),
      ),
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
