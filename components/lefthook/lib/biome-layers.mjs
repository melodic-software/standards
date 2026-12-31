#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { CATCH_ALL, readIncludes } from "./biome-includes.mjs";

const WHOLE_REPOSITORY = new Set([CATCH_ALL, "**/*"]);

const COMPONENTS = path.resolve(import.meta.dirname, "../..");
const WITH_COMPLEXITY = "with-complexity";
const WITHOUT_LINT_RULES = "without-lint-rules";
export const RULE_GROUPS = [
  "a11y",
  "complexity",
  "correctness",
  "nursery",
  "performance",
  "security",
  "style",
  "suspicious",
];

const withSlashes = (file) => file.replaceAll(path.sep, "/");

const sharedFile = (name) => withSlashes(path.join(COMPONENTS, "biome", name));

export class RepositoryFileError extends Error {}

export function findRepositoryFile(repositoryRoot) {
  const [file, ignored] = ["biome.json", "biome.jsonc"]
    .map((name) => path.join(repositoryRoot, name))
    .filter((candidate) => fs.existsSync(candidate));
  if (ignored) {
    throw new RepositoryFileError(
      "This repository has both biome.json and biome.jsonc in its root. Biome reads only biome.json, so no setting in biome.jsonc applies. Fix: move every setting that must apply into one of them, and delete the other. Not a fix: turning Biome off.",
    );
  }
  return file;
}

function refuseAllowlist(repositoryFile, includes) {
  const chosen = includes
    .filter((pattern) => typeof pattern === "string")
    .filter((pattern) => !pattern.startsWith("!") && !WHOLE_REPOSITORY.has(pattern));
  if (chosen.length === 0) return;
  throw new RepositoryFileError(
    `${path.basename(repositoryFile)}: files.includes lists what to check (${chosen.join(", ")}), so Biome skips a new file anywhere else without a word. Fix: start the list with "${CATCH_ALL}" and add an exclusion such as "!dist" for each path that must stay unchecked, with its reason. An override may still name its files. Not a fix: turning Biome off.`,
  );
}

function describeRepositoryLayer(repositoryFile) {
  if (!repositoryFile) return { layers: [], includes: [CATCH_ALL], overrides: [] };
  const { inherited, own } = readIncludes(repositoryFile);
  refuseAllowlist(repositoryFile, [...inherited, ...own]);
  const isOnlyCatchAll = own[0] === CATCH_ALL && !inherited.includes(CATCH_ALL);
  const rules = { suspicious: { noBiomeFirstException: "off" } };
  return {
    layers: [withSlashes(repositoryFile)],
    includes: inherited.length + own.length > 0 ? [] : [CATCH_ALL],
    overrides: isOnlyCatchAll
      ? [{ includes: [`**/${path.basename(repositoryFile)}`], linter: { rules } }]
      : [],
  };
}

function excludeNeighboringWorktrees(repositoryRoot) {
  const { stdout } = spawnSync("git", ["worktree", "list", "--porcelain", "-z"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  const [mainWorktree, ...linked] = (stdout ?? "")
    .split("\0")
    .filter((field) => field.startsWith("worktree "))
    .map((field) => field.slice("worktree ".length));
  const isInside = (folder, parent) => `${folder}/`.startsWith(`${parent}/`);
  return linked
    .filter((worktree) => isInside(worktree, mainWorktree))
    .filter((worktree) => !isInside(withSlashes(repositoryRoot), worktree))
    .map((worktree) => `!!**/${worktree.slice(mainWorktree.length + 1)}`);
}

// Why: Biome scans the whole project when a rule needs it, even with --linter-enabled=false.
const NO_LINT_RULES = { rules: Object.fromEntries(RULE_GROUPS.map((group) => [group, "off"])) };

export function writeLayeredConfig({
  repositoryRoot,
  configPath,
  withComplexity = false,
  withLintRules = true,
  excludedGlobs = [],
}) {
  const { layers, includes, overrides } = describeRepositoryLayer(
    findRepositoryFile(repositoryRoot),
  );
  const config = {
    root: true,
    extends: [
      sharedFile("biome.json"),
      ...layers,
      ...(withComplexity ? [sharedFile("biome-complexity.json")] : []),
    ],
    ...(withLintRules ? {} : { linter: NO_LINT_RULES }),
    vcs: { enabled: true, clientKind: "git", useIgnoreFile: true },
    files: {
      includes: [
        ...includes,
        "!**/vendor",
        ...excludedGlobs.map((glob) => `!${glob}`),
        "!!.claude/worktrees",
        ...excludeNeighboringWorktrees(repositoryRoot),
      ],
    },
    overrides,
  };
  fs.writeFileSync(configPath, JSON.stringify(config));
  return config;
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [configPath, extraLayer] = process.argv.slice(2);
  try {
    writeLayeredConfig({
      repositoryRoot: process.cwd(),
      configPath,
      withComplexity: extraLayer === WITH_COMPLEXITY,
      withLintRules: extraLayer !== WITHOUT_LINT_RULES,
    });
  } catch (error) {
    if (!(error instanceof RepositoryFileError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
