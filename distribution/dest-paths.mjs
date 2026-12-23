#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, "..");
export const INDEX_RELATIVE_PATH = "distribution/dest-paths.json";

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

export function readDestPathsIndex(sourceRoot = ROOT) {
  const indexPath = path.join(sourceRoot, INDEX_RELATIVE_PATH);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  } catch (error) {
    throw new Error(`failed to read ${indexPath}: ${error.message}`);
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    parsed.schemaVersion !== 1 ||
    parsed.targets === null ||
    typeof parsed.targets !== "object" ||
    Array.isArray(parsed.targets)
  ) {
    throw new Error(`invalid dest-paths index at ${indexPath}`);
  }
  return parsed;
}

export function lookupDestPaths(index, target) {
  const paths = index.targets[target];
  if (paths === undefined) {
    return [];
  }
  if (!Array.isArray(paths) || !paths.every((entry) => typeof entry === "string")) {
    throw new Error(`invalid dest-paths entry for ${target}`);
  }
  return paths;
}

function runSyncManifest(sourceRoot, command) {
  return execFileSync(
    process.execPath,
    [
      path.join(sourceRoot, "distribution", "sync-manifest.mjs"),
      command,
      "--source-root",
      sourceRoot,
    ],
    { encoding: "utf8" },
  );
}

function destinationsFromPlan(plan) {
  const byTarget = new Map();
  let destinations;
  for (const line of plan.split("\n")) {
    if (line.startsWith("## ")) {
      destinations = new Set();
      byTarget.set(line.slice("## ".length), destinations);
      continue;
    }
    const mapping = /^ {4}\d{6} \S+ -> (\S+)$/.exec(line);
    if (mapping) destinations.add(mapping[1]);
  }
  return byTarget;
}

export function buildDestPathsIndex(sourceRoot = ROOT) {
  const matrix = JSON.parse(runSyncManifest(sourceRoot, "matrix"));
  const destinationsByTarget = destinationsFromPlan(runSyncManifest(sourceRoot, "plan"));
  const targets = {};
  for (const entry of matrix.include ?? []) {
    const slug = entry.repo;
    if (typeof slug !== "string" || slug.length === 0) {
      throw new Error(`unexpected matrix entry without repo slug: ${JSON.stringify(entry)}`);
    }
    const destinations = destinationsByTarget.get(slug);
    if (!destinations?.size) throw new Error(`sync-manifest plan lists no files for ${slug}`);
    targets[slug] = [...destinations].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
  return { schemaVersion: 1, targets };
}

export function formatDestPathsIndex(index) {
  const entries = Object.entries(index.targets);
  const formattedTargets = entries.map(([slug, paths], idx) => {
    const comma = idx < entries.length - 1 ? "," : "";
    const singleLine = `    ${JSON.stringify(slug)}: ${JSON.stringify(paths).replaceAll(",", ", ")}`;
    if (`${singleLine}${comma}`.length <= 100) {
      return `${singleLine}${comma}`;
    }
    const items = paths.map((item) => `      ${JSON.stringify(item)}`).join(",\n");
    return `    ${JSON.stringify(slug)}: [\n${items}\n    ]${comma}`;
  });
  return `{\n  "schemaVersion": ${JSON.stringify(index.schemaVersion)},\n  "targets": {\n${formattedTargets.join("\n")}\n  }\n}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const argv = process.argv.slice(2);
    if (argv[0] === "write") {
      const index = buildDestPathsIndex(ROOT);
      fs.writeFileSync(path.join(ROOT, INDEX_RELATIVE_PATH), formatDestPathsIndex(index));
      process.stdout.write(
        `dest-paths: wrote ${Object.keys(index.targets).length} targets to ${INDEX_RELATIVE_PATH}\n`,
      );
    } else if (argv[0] === "check") {
      const expected = formatDestPathsIndex(buildDestPathsIndex(ROOT));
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
