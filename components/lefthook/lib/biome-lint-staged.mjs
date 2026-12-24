#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { listChanges, readBlobs, resolveCommit } from "../../max-file-lines/git-changes.mjs";
import { COMPLEXITY_FIX, COMPLEXITY_RULES } from "./biome-complexity-staged.mjs";
import { lintFiles, lintSnapshot, resolveBiome } from "./biome-findings.mjs";

const FIX =
  "Fix the code at the lines above until each count is back to its number before. Not a fix: a biome-ignore comment without a true reason, turning the rule off, or excluding the file.";

const REFUSED_STATUS = 1;
const NOT_CHECKED_STATUS = 2;

const groupKey = ({ file, rule }) => `${rule}\0${file}`;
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
  const known = changes.filter(({ baseBlob }) => /[^0]/u.test(baseBlob ?? ""));
  const contents = readBlobs(
    ".",
    known.map(({ baseBlob }) => baseBlob),
  );
  return known.map(({ file, baseFile, baseBlob }) =>
    toCopy({ file, snapshotPath: baseFile, content: contents.get(baseBlob) }),
  );
}

const isError = ({ severity }) => severity === "error" || severity === "fatal";

function groupErrors(errors, copies) {
  const linesByFile = new Map(copies.map(({ file, lines }) => [file, lines]));
  const withCode = errors.map((error) => ({
    ...error,
    code: linesByFile.get(error.file)?.[error.line - 1],
  }));
  return Map.groupBy(withCode, groupKey);
}

function selectMatching(errors, oldLines) {
  const unmatched = [...oldLines];
  return errors.filter(({ code }) => {
    const match = unmatched.indexOf(code);
    if (match !== -1) unmatched.splice(match, 1);
    return match !== -1;
  });
}

function writeConfig({ layeredConfig, complexityConfig }) {
  const config = JSON.parse(fs.readFileSync(layeredConfig, "utf8"));
  if (complexityConfig) config.extends.push(complexityConfig);
  fs.writeFileSync(layeredConfig, JSON.stringify(config));
  return { ...config, vcs: { enabled: false } };
}

function listChangesByParent() {
  return ["HEAD", "MERGE_HEAD"]
    .filter((ref) => resolveCommit(".", ref) !== null)
    .map(
      (ref) => new Map(listChanges(".", ref, { staged: true }).map((item) => [item.file, item])),
    );
}

function findRisenGroups(errors, changedFiles, { changesByParent, lintCopies }) {
  const parents = changesByParent.map((changes) => {
    const copies = readOldCopies(changedFiles.flatMap((file) => changes.get(file) ?? []));
    return { copies, groups: groupErrors(lintCopies(copies), copies) };
  });
  const stagedCopies = readStagedCopies(changedFiles);
  const risen = [...groupErrors(errors, stagedCopies)]
    .map(([key, group]) => ({
      key,
      group,
      old: longest(parents.map(({ groups }) => groups.get(key) ?? [])),
    }))
    .filter(({ group, old }) => group.length > old.length);
  if (risen.length === 0) return [];

  const risenFiles = new Set(risen.map(({ group: [{ file }] }) => file));
  const copies = stagedCopies.filter(({ file }) => risenFiles.has(file));
  const seenAlone = groupErrors(lintCopies(copies), copies);
  const findOldLines = (file) =>
    parents.map((parent) => parent.copies.find((copy) => copy.file === file)?.lines ?? []);
  return risen
    .map(({ key, group, old }) => {
      const needsOtherFiles = seenAlone.get(key)?.length !== group.length;
      const kept = needsOtherFiles
        ? longest(findOldLines(group[0].file).map((lines) => selectMatching(group, lines)))
        : selectMatching(
            group,
            old.map(({ code }) => code),
          );
      return {
        group,
        before: needsOtherFiles ? kept.length : old.length,
        added: group.filter((error) => !kept.includes(error)),
      };
    })
    .filter(({ added }) => added.length > 0);
}

function findNewErrors({ files, layeredConfig, complexityConfig, biomeCmd }) {
  const config = writeConfig({ layeredConfig, complexityConfig });
  const errors = lintFiles({ rootDir: ".", configPath: layeredConfig, files, biomeCmd }).filter(
    isError,
  );
  if (errors.length === 0) return { risen: [], total: 0 };
  const changesByParent = listChangesByParent();
  const changedFiles = files.filter((file) =>
    changesByParent.every((changes) => changes.has(file)),
  );
  const unchangedFiles = new Set(files).difference(new Set(changedFiles));
  const filesWithErrors = new Set(errors.map(({ file }) => file));
  const risen = findRisenGroups(
    errors.filter(({ file }) => !unchangedFiles.has(file)),
    changedFiles.filter((file) => filesWithErrors.has(file)),
    {
      changesByParent,
      lintCopies: (copies) =>
        lintSnapshot({
          parentDir: path.dirname(layeredConfig),
          config,
          copies,
          biomeCmd,
        }).filter(isError),
    },
  );
  return { risen, total: errors.length };
}

function explain({ group, before, added }) {
  const [{ file, rule }] = group;
  const places = added.map(
    ({ line, message }) => `${file}:${String(line)}: [${rule}] ${message}\n`,
  );
  return `${places.join("")}${file}: [${rule}] ${String(before)} before, ${String(group.length)} now.\n`;
}

function report({ risen, total }) {
  const isComplexity = ({ group: [{ rule }] }) => COMPLEXITY_RULES.has(rule);
  const leftOut = total - risen.flatMap(({ added }) => added).length;
  const lines = risen.map(explain);
  if (!risen.every(isComplexity)) lines.push(`standards-lint-js: ${FIX}\n`);
  if (risen.some(isComplexity)) lines.push(`standards-lint-js: ${COMPLEXITY_FIX}\n`);
  if (leftOut > 0) {
    lines.push(
      `standards-lint-js: left out ${String(leftOut)} error(s) that these files already had before this commit. Biome runs in auto mode (automation.json), so only new errors stop a commit.\n`,
    );
  }
  process.stderr.write(lines.join(""));
}

try {
  const { BIOME_BIN = "biome", BIOME_CONFIG, BIOME_COMPLEXITY_CONFIG } = process.env;
  const result = findNewErrors({
    files: process.argv.slice(2),
    layeredConfig: BIOME_CONFIG,
    complexityConfig: BIOME_COMPLEXITY_CONFIG,
    biomeCmd: resolveBiome(".", BIOME_BIN),
  });
  report(result);
  process.exitCode = result.risen.length > 0 ? REFUSED_STATUS : 0;
} catch (error) {
  process.stderr.write(`standards-lint-js: ${error.message}\n`);
  process.exitCode = NOT_CHECKED_STATUS;
}
