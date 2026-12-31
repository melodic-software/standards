import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import {
  checkOutTree,
  listChanges,
  readBlobs,
  resolveCommit,
} from "../../max-file-lines/git-changes.mjs";
import { openScope } from "./static-analysis-scope.mjs";

const groupKey = ({ file, rule, subject = "" }) => `${rule}\0${file}\0${subject}`;

function listParents() {
  const parents = ["HEAD", "MERGE_HEAD"].filter((ref) => resolveCommit(".", ref) !== null);
  return parents.map((ref) => ({ ref, changes: listChanges(".", ref, { staged: true }) }));
}

const scanAsPosix = async (scan, files, root) =>
  (await scan(files, root)).map((finding) => ({
    ...finding,
    file: finding.file.replaceAll(path.sep, "/"),
  }));

// Why: a rule that names folders finds an old text only below the path that it had.
function writeFilesBefore(folder, { changes }) {
  const contents = readBlobs(
    ".",
    changes.map(({ baseBlob }) => baseBlob),
  );
  for (const { baseFile, baseBlob } of changes) {
    const copy = path.join(folder, baseFile);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, contents.get(baseBlob));
  }
}

const writeTreeBefore = (folder, { ref }) => checkOutTree(".", ref, folder);

async function scanBefore({ scan, readsPackages }, { ref, changes }) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "staged-ratchet-")));
  try {
    const write = readsPackages ? writeTreeBefore : writeFilesBefore;
    write(folder, { ref, changes });
    const fileByBase = new Map(changes.map(({ file, baseFile }) => [baseFile, file]));
    // Why: a file that is new in a package is compared with the package as it was without the file.
    const files = new Set([...fileByBase.keys(), ...(readsPackages ? fileByBase.values() : [])]);
    const findings = await scanAsPosix(scan, [...files], folder);
    return findings.map((finding) => ({
      ...finding,
      file: fileByBase.get(finding.file) ?? finding.file,
    }));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

async function groupBefore(check, { ref, changes }, files) {
  const known = changes.filter(
    ({ file, baseBlob }) => files.has(file) && (check.readsPackages || baseBlob !== null),
  );
  const findings = known.length === 0 ? [] : await scanBefore(check, { ref, changes: known });
  return Map.groupBy(findings, groupKey);
}

// Why: a finding with a measure, such as the complexity of one function, can grow without a second finding.
const sizeOf = (group) =>
  group[0]?.measure === undefined ? group.length : Math.max(...group.map(({ measure }) => measure));

async function findRisenGroups(stagedFiles, { tool, ...check }) {
  const { selectFiles, isKept } = openScope(tool);
  const selected = selectFiles(stagedFiles);
  if (selected.length === 0) return [];
  const parents = listParents();
  const files = selected.filter((file) =>
    parents.every(({ changes }) => changes.some((change) => change.file === file)),
  );
  if (files.length === 0) return [];
  const now = (await scanAsPosix(check.scan, files, ".")).filter(isKept);
  if (now.length === 0) return [];
  // Why: a changed file can cause a finding in another file of its package.
  const compared = new Set(check.readsPackages ? files : now.map(({ file }) => file));
  const groupsByParent = await Promise.all(
    parents.map((parent) => groupBefore(check, parent, compared)),
  );
  return [...Map.groupBy(now, groupKey)]
    .map(([key, group]) => ({
      group,
      size: sizeOf(group),
      allowed: Math.max(0, ...groupsByParent.map((groups) => sizeOf(groups.get(key) ?? []))),
    }))
    .filter(({ size, allowed }) => size > allowed);
}

function explain({ group, size, allowed }) {
  const [{ file, rule, measure }] = group;
  const findings = group.map(
    ({ line, message }) => `${file}:${String(line)}: [${rule}] ${message}`,
  );
  const before = measure !== undefined && allowed === 0 ? "within the limit" : String(allowed);
  const count = `${file}: [${rule}] ${before} before, ${String(size)} now.`;
  return `${[...findings, count].join("\n")}\n`;
}

export async function refuseRisenFindings(tool, scan, { readsPackages = false } = {}) {
  try {
    const risen = await findRisenGroups(process.argv.slice(2), { tool, scan, readsPackages });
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
