import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { listChanges, readBlobs, resolveCommit } from "../../max-file-lines/git-changes.mjs";
import { lintFiles, lintSnapshot } from "./biome-findings.mjs";

const COMPLEXITY_RULES = new Set([
  "lint/complexity/noExcessiveCognitiveComplexity",
  "lint/complexity/useMaxParams",
]);
const COMPLEXITY_FIX =
  "For noExcessiveCognitiveComplexity, extract named functions or return early. For useMaxParams, group related arguments into one object. Not a fix: biome-ignore, raising the limit, excluding the file, turning the check off, or helpers that only hide the branches.";
const NOT_A_FIX =
  "Not a fix: a biome-ignore comment without a true reason, turning the rule off, or excluding the file.";
const FIX = `Fix the code at the lines above until each count is back to its number before. ${NOT_A_FIX}`;

const FOLDER_CONFIGS = ["biome.json", "biome.jsonc", ".biome.json", ".biome.jsonc"];

const REFUSED_STATUS = 1;
export const NOT_CHECKED_STATUS = 2;

const groupKey = ({ file, rule }) => `${rule}\0${file}`;
const findingKey = ({ file, rule, line, column }) => [rule, file, line, column].join("\0");
const longest = (lists) =>
  lists.reduce((best, list) => (list.length > best.length ? list : best), []);

function toCopy({ file, snapshotPath, content }) {
  const lines = content
    .toString("utf8")
    .split("\n")
    .map((line) => line.trim());
  return { file, snapshotPath, content, lines };
}

function readStagedCopies(files) {
  return files.map((file) => toCopy({ file, snapshotPath: file, content: fs.readFileSync(file) }));
}

function readOldCopies(changes) {
  const known = changes.filter(({ baseBlob }) => baseBlob !== null);
  const contents = readBlobs(
    ".",
    known.map(({ baseBlob }) => baseBlob),
  );
  return known.map(({ file, baseFile, baseBlob }) =>
    toCopy({ file, snapshotPath: baseFile, content: contents.get(baseBlob) }),
  );
}

function listFolders(file) {
  const folder = path.posix.dirname(file);
  return folder === "." ? [] : [folder, ...listFolders(folder)];
}

function readSettings(copies) {
  const folders = new Set(copies.flatMap(({ snapshotPath }) => listFolders(snapshotPath)));
  const candidates = [...folders].flatMap((folder) =>
    ["package.json", ...FOLDER_CONFIGS].map((name) => `${folder}/${name}`),
  );
  return ["package.json", ...candidates]
    .filter((file) => fs.existsSync(file))
    .map((file) => ({ snapshotPath: file, content: fs.readFileSync(file) }));
}

// Invariant: the static analysis of CI counts errors and warnings alike.
const COUNTED_SEVERITIES = new Set(["fatal", "error", "warning"]);
const isCounted = ({ severity }) => COUNTED_SEVERITIES.has(severity);

function groupFindings(findings, copies) {
  const linesByFile = new Map(copies.map(({ file, lines }) => [file, lines]));
  const withCode = findings.map((finding) => ({
    ...finding,
    code: linesByFile.get(finding.file)?.[finding.line - 1],
  }));
  return Map.groupBy(withCode, groupKey);
}

function selectMatching(findings, oldLines) {
  const unmatched = [...oldLines];
  return findings.filter(({ code }) => {
    const match = unmatched.indexOf(code);
    if (match !== -1) unmatched.splice(match, 1);
    return match !== -1;
  });
}

function listChangesByParent() {
  return ["HEAD", "MERGE_HEAD"]
    .filter((ref) => resolveCommit(".", ref) !== null)
    .map(
      (ref) => new Map(listChanges(".", ref, { staged: true }).map((item) => [item.file, item])),
    );
}

function compareGroups(findings, changedFiles, { changesByParent, lintCopies }) {
  const parents = changesByParent.map((changes) => {
    const copies = readOldCopies(changedFiles.flatMap((file) => changes.get(file) ?? []));
    return { copies, groups: groupFindings(lintCopies(copies), copies) };
  });
  const stagedCopies = readStagedCopies(changedFiles);
  const risen = [...groupFindings(findings, stagedCopies)]
    .map(([key, group]) => ({
      group,
      old: longest(parents.map(({ groups }) => groups.get(key) ?? [])),
    }))
    .filter(({ group, old }) => group.length > old.length);
  if (risen.length === 0) return [];

  const risenFiles = new Set(risen.map(({ group: [{ file }] }) => file));
  const copies = stagedCopies.filter(({ file }) => risenFiles.has(file));
  const seenAlone = new Set(lintCopies(copies).map(findingKey));
  const filesWithOldCopy = new Set(
    parents.flatMap((parent) => parent.copies.map(({ file }) => file)),
  );
  return risen.map(({ group, old }) => {
    const isComparable = (finding) =>
      !filesWithOldCopy.has(finding.file) || seenAlone.has(findingKey(finding));
    const comparable = group.filter(isComparable);
    const kept = selectMatching(
      comparable,
      old.map(({ code }) => code),
    );
    return {
      before: old.length,
      now: comparable.length,
      added:
        comparable.length > old.length
          ? comparable.filter((finding) => !kept.includes(finding))
          : [],
      notCompared: group.filter((finding) => !isComparable(finding)),
    };
  });
}

function collectNewFindings({ files, layeredConfig, biomeCmd }) {
  const findings = lintFiles({ rootDir: ".", configPath: layeredConfig, files, biomeCmd }).filter(
    isCounted,
  );
  if (findings.length === 0) return { risen: [], notCompared: [], total: 0 };
  const config = { ...JSON.parse(fs.readFileSync(layeredConfig, "utf8")), vcs: { enabled: false } };
  const changesByParent = listChangesByParent();
  const changedFiles = files.filter((file) =>
    changesByParent.every((changes) => changes.has(file)),
  );
  const unchangedFiles = new Set(files).difference(new Set(changedFiles));
  const filesWithFindings = new Set(findings.map(({ file }) => file));
  const groups = compareGroups(
    findings.filter(({ file }) => !unchangedFiles.has(file)),
    changedFiles.filter((file) => filesWithFindings.has(file)),
    {
      changesByParent,
      lintCopies: (copies) =>
        lintSnapshot({
          parentDir: path.dirname(layeredConfig),
          config,
          copies,
          settings: readSettings(copies),
          biomeCmd,
        }).filter(isCounted),
    },
  );
  return {
    risen: groups.filter(({ added }) => added.length > 0),
    notCompared: groups.flatMap(({ notCompared }) => notCompared),
    total: findings.length,
  };
}

const locate = ({ file, line, rule, message }) => `${file}:${String(line)}: [${rule}] ${message}\n`;

function explain({ before, now, added }) {
  const [{ file, rule }] = added;
  const counts = `${file}: [${rule}] ${String(before)} before, ${String(now)} now.\n`;
  return [...added.map(locate), counts].join("");
}

function report({ risen, notCompared, total }) {
  const isComplexity = ({ added: [{ rule }] }) => COMPLEXITY_RULES.has(rule);
  const leftOut = total - notCompared.length - risen.flatMap(({ added }) => added).length;
  const lines = risen.map(explain);
  if (!risen.every(isComplexity)) lines.push(`standards-lint-js: ${FIX}\n`);
  if (risen.some(isComplexity)) lines.push(`standards-lint-js: ${COMPLEXITY_FIX}\n`);
  if (leftOut > 0) {
    lines.push(
      `standards-lint-js: left out ${String(leftOut)} finding(s) that these files already had before this commit. Biome runs in auto mode, so only new findings stop a commit.\n`,
    );
  }
  if (notCompared.length > 0) {
    lines.push(
      `standards-lint-js: did not compare ${String(notCompared.length)} finding(s) with the last commit, because Biome finds them only together with other files. They do not stop this commit. CI compares them and refuses the new ones, so fix each one below that your change adds. ${NOT_A_FIX}\n`,
      ...notCompared.map(locate),
    );
  }
  process.stderr.write(lines.join(""));
}

export function refuseNewFindings({ files, layeredConfig, biomeCmd }) {
  try {
    const result = collectNewFindings({ files, layeredConfig, biomeCmd });
    report(result);
    return result.risen.length > 0 ? REFUSED_STATUS : 0;
  } catch (error) {
    process.stderr.write(`standards-lint-js: ${error.message}\n`);
    return NOT_CHECKED_STATUS;
  }
}
