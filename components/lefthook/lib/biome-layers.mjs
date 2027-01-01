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

const CROSS_FILE_RULES = {
  complexity: ["useArrayFind"],
  correctness: ["noPrivateImports"],
  nursery: [
    "noFloatingPromises",
    "noMisusedPromises",
    "useAwaitThenable",
    "useExhaustiveSwitchCases",
    "useRegexpExec",
  ],
  suspicious: ["noImportCycles", "useArraySortCompare"],
};

const withSlashes = (file) => file.replaceAll(path.sep, "/");

const sharedFile = (name) => withSlashes(path.join(COMPONENTS, "biome", name));

export class RepositoryFileError extends Error {}

export const BIOME_FILE_NAMES = ["biome.json", "biome.jsonc", ".biome.json", ".biome.jsonc"];

export function findRepositoryFile(repositoryRoot) {
  const [name, ...ignored] = BIOME_FILE_NAMES.filter((candidate) =>
    fs.existsSync(path.join(repositoryRoot, candidate)),
  );
  if (ignored.length > 0) {
    throw new RepositoryFileError(
      `This repository has more than one Biome file in its root. Biome reads only ${name}, so no setting in ${ignored.join(", ")} applies. Fix: move every setting that must apply into one file, and delete the others. Not a fix: turning Biome off.`,
    );
  }
  return name && path.join(repositoryRoot, name);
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

const turnOff = (names) => Object.fromEntries(names.map((name) => [name, "off"]));
const NO_LINT_RULES = { rules: turnOff(RULE_GROUPS) };
const NO_CROSS_FILE_RULES = {
  rules: Object.fromEntries(
    Object.entries(CROSS_FILE_RULES).map(([group, names]) => [group, turnOff(names)]),
  ),
};

export function writeLayeredConfig({
  repositoryRoot,
  configPath,
  withComplexity = false,
  withLintRules = true,
  withCrossFileRules = true,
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
    ...(withCrossFileRules ? {} : { linter: NO_CROSS_FILE_RULES }),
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
