#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { CATCH_ALL, readIncludes } from "./biome-includes.mjs";

const COMPONENTS = path.resolve(import.meta.dirname, "../..");
const WITH_COMPLEXITY = "with-complexity";

const withSlashes = (file) => file.replaceAll(path.sep, "/");

const sharedFile = (name) => withSlashes(path.join(COMPONENTS, "biome", name));

export function findRepositoryFile(repositoryRoot) {
  return ["biome.json", "biome.jsonc"]
    .map((name) => path.join(repositoryRoot, name))
    .find((file) => fs.existsSync(file));
}

function describeRepositoryLayer(repositoryFile) {
  if (!repositoryFile) return { layers: [], includes: [CATCH_ALL], overrides: [] };
  const { inherited, own } = readIncludes(repositoryFile);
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

export function writeLayeredConfig({ repositoryRoot, configPath, withComplexity = false }) {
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
    vcs: { enabled: true, clientKind: "git", useIgnoreFile: true },
    files: {
      includes: [
        ...includes,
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
  writeLayeredConfig({
    repositoryRoot: process.cwd(),
    configPath,
    withComplexity: extraLayer === WITH_COMPLEXITY,
  });
}
