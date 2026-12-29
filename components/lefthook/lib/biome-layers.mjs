#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { CATCH_ALL, readConfig, readIncludes } from "./biome-includes.mjs";

const COMPONENTS = path.resolve(import.meta.dirname, "../..");
const WITH_COMPLEXITY = "with-complexity";

const withSlashes = (file) => file.replaceAll(path.sep, "/");

const sharedFile = (name) => withSlashes(path.join(COMPONENTS, "biome", name));

export function findRepositoryFile(repositoryRoot) {
  return ["biome.json", "biome.jsonc"]
    .map((name) => path.join(repositoryRoot, name))
    .find((file) => fs.existsSync(file));
}

function resolveExtended(repositoryRoot, entry) {
  const file = path.resolve(repositoryRoot, entry);
  const isFile = entry.startsWith(".") || (/\.jsonc?$/u.test(entry) && fs.existsSync(file));
  return isFile ? file : entry;
}

function readTextExtends(configPath) {
  try {
    const config = readConfig(configPath);
    const entries = Array.isArray(config?.extends) ? config.extends : [];
    return { config, entries: entries.every((entry) => typeof entry === "string") ? entries : [] };
  } catch {
    return { entries: [] };
  }
}

function extendLiveRules(repositoryFile) {
  const repositoryRoot = path.dirname(repositoryFile);
  const synced = path.join(repositoryRoot, ".github", "standards", path.sep);
  const findLive = (file) => {
    const live = path.join(COMPONENTS, path.relative(synced, file));
    return file.startsWith(synced) && fs.existsSync(live) ? live : undefined;
  };
  const { config, entries } = readTextExtends(repositoryFile);
  const extended = entries.map((entry) => resolveExtended(repositoryRoot, entry));
  return extended.some(findLive)
    ? { ...config, extends: extended.map((file) => withSlashes(findLive(file) ?? file)) }
    : undefined;
}

function describeRepositoryLayer(repositoryFile, layerDir) {
  if (!repositoryFile) return { layers: [], includes: [CATCH_ALL], overrides: [] };
  const liveConfig = extendLiveRules(repositoryFile);
  const layer = liveConfig ? path.resolve(layerDir, "biome-repository.json") : repositoryFile;
  if (liveConfig) fs.writeFileSync(layer, JSON.stringify(liveConfig));
  const { inherited, own } = readIncludes(repositoryFile, liveConfig);
  const isOnlyCatchAll = own[0] === CATCH_ALL && !inherited.includes(CATCH_ALL);
  const rules = { suspicious: { noBiomeFirstException: "off" } };
  return {
    layers: [withSlashes(layer)],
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
    path.dirname(configPath),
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
