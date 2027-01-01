#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import {
  BLOB_SHA,
  INDEX_RELATIVE_PATH,
  lookupDestPaths,
  ROOT,
  readDestPathsIndex,
} from "./dest-paths-index.mjs";

export function parseDestPathsArgs(argv) {
  let sourceRoot = ROOT;
  let target = "";
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--source-root") {
      if (index + 1 >= argv.length) {
        throw new Error("--source-root requires a value");
      }
      sourceRoot = argv[index + 1];
      index += 1;
    } else if (arg === "--target") {
      if (index + 1 >= argv.length) {
        throw new Error("--target requires a value");
      }
      target = argv[index + 1];
      index += 1;
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }
  if (!target) {
    throw new Error("--target OWNER/REPO is required");
  }
  return { sourceRoot, target };
}

function everyVersion(sourceRoot, source) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: sourceRoot,
      encoding: "utf8",
      maxBuffer: Number.POSITIVE_INFINITY,
    });
  const isShallow = git("rev-parse", "--is-shallow-repository").trim() === "true";
  const history = git("log", "--format=", "--raw", "--no-abbrev", "--no-renames", "--", source);
  const versions = history
    .split("\n")
    .flatMap((line) => line.split(" ").slice(2, 4))
    .filter((blob) => BLOB_SHA.test(blob) && !/^0+$/u.test(blob));
  if (isShallow || versions.length === 0) {
    throw new Error(
      `This clone lacks the full history of ${source}, so older copies of it cannot be recognized. Fix: run \`node distribution/dest-paths.mjs write\` in a full clone.`,
    );
  }
  return [...new Set(versions)];
}

function sortedByKey(entries) {
  return Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function isWorkflowRunCaller(sourceRoot, destination, versions, parseYaml) {
  if (path.posix.dirname(destination) !== ".github/workflows") return false;
  return versions.some((blob) => {
    const text = execFileSync("git", ["cat-file", "blob", blob], {
      cwd: sourceRoot,
      encoding: "utf8",
    });
    const on = parseYaml(text)?.on;
    return [on].flat().includes("workflow_run") || Object.hasOwn(Object(on), "workflow_run");
  });
}

function buildRetired(sourceRoot, validated, targets, previous, parseYaml) {
  const retired = {};
  const versions = new Map();
  const callers = new Set(previous.retiredWorkflowRunCallers);
  for (const target of validated.targetNames) {
    const owned = validated.localByTarget
      .get(target)
      .flatMap((component) => validated.filesByComponent.get(component));
    const kept = new Set([...targets[target], ...owned.map(([, destination]) => destination)]);
    const ownedSources = new Set(owned.map(([source]) => source));
    const left = Object.entries({
      ...previous.retired?.[target],
      ...previous.sources?.[target],
    }).filter(([destination, source]) => !kept.has(destination) && !ownedSources.has(source));
    if (left.length === 0) continue;
    retired[target] = sortedByKey(left);
    for (const [destination, source] of left) {
      const isRecorded = previous.retired?.[target]?.[destination] === source;
      if (isRecorded) {
        if (!versions.has(source)) versions.set(source, previous.retiredVersions[source]);
        continue;
      }
      versions.set(source, everyVersion(sourceRoot, source));
      if (isWorkflowRunCaller(sourceRoot, destination, versions.get(source), parseYaml)) {
        callers.add(path.posix.basename(destination));
      }
    }
  }
  const delivered = new Set(Object.values(targets).flat());
  const retiredWorkflowRunCallers = Object.values(retired)
    .flatMap((left) => Object.keys(left))
    .filter((destination) => !delivered.has(destination))
    .map((destination) => path.posix.basename(destination))
    .filter((name, index, names) => callers.has(name) && names.indexOf(name) === index)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { retired, retiredVersions: sortedByKey(versions), retiredWorkflowRunCallers };
}

export async function buildDestPathsIndex(
  sourceRoot = ROOT,
  previous = readDestPathsIndex(sourceRoot),
) {
  const { loadValidatedManifest, managedDestPaths, resolveManagedFiles } = await import(
    "./sync-manifest.mjs"
  );
  const { parse: parseYaml } = await import("yaml");
  const validated = loadValidatedManifest({ sourceRoot });
  const targets = {};
  const sources = {};
  for (const slug of validated.targetNames) {
    const destinations = managedDestPaths(validated, slug);
    if (destinations.length === 0) {
      throw new Error(`sync-manifest lists no files for ${slug}`);
    }
    targets[slug] = destinations;
    const mappings = validated.managedByTarget
      .get(slug)
      .flatMap((component) => resolveManagedFiles(validated, slug, component));
    sources[slug] = Object.fromEntries(mappings.map(([source, dest]) => [dest, source]));
  }
  const sourceModes = Object.fromEntries(validated.sourceModes);
  const retired = buildRetired(sourceRoot, validated, targets, previous, parseYaml);
  return { schemaVersion: 1, targets, sources, sourceModes, ...retired };
}

async function buildAllowedIndex() {
  const { copiedFilesProblems } = await import("./copied-files.mjs");
  const index = await buildDestPathsIndex(ROOT);
  const problems = copiedFilesProblems(index);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return index;
}

const LINE_WIDTH = 100;

function joinShortLists(json) {
  return json.replaceAll(/^(.*)\[\n([^[\]{}]*)\n\s*\](,?)$/gm, (block, start, items, end) => {
    const line = `${start}[${items.trim().replaceAll(/\n\s*/g, " ")}]${end}`;
    return line.length <= LINE_WIDTH ? line : block;
  });
}

export function formatDestPathsIndex(index) {
  return `${joinShortLists(JSON.stringify(index, null, 2))}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const argv = process.argv.slice(2);
    if (argv[0] === "write") {
      const index = await buildAllowedIndex();
      fs.writeFileSync(path.join(ROOT, INDEX_RELATIVE_PATH), formatDestPathsIndex(index));
      process.stdout.write(
        `dest-paths: wrote ${Object.keys(index.targets).length} targets to ${INDEX_RELATIVE_PATH}\n`,
      );
    } else if (argv[0] === "check") {
      const expected = formatDestPathsIndex(await buildAllowedIndex());
      const actual = fs.readFileSync(path.join(ROOT, INDEX_RELATIVE_PATH), "utf8");
      if (actual !== expected) {
        process.stderr.write(
          `drift: ${INDEX_RELATIVE_PATH} differs from distribution/sync-manifest.yml\n` +
            "Run `node distribution/dest-paths.mjs write` and commit the result.\n",
        );
        process.exit(1);
      }
      process.stdout.write(`dest-paths: ${INDEX_RELATIVE_PATH} matches sync-manifest.yml\n`);
    } else {
      const { sourceRoot, target } = parseDestPathsArgs(argv);
      const paths = lookupDestPaths(readDestPathsIndex(sourceRoot), target);
      if (paths.length > 0) {
        process.stdout.write(`${paths.join("\n")}\n`);
      }
    }
  } catch (error) {
    process.stderr.write(`error: ${error.message}\n`);
    process.exit(1);
  }
}
