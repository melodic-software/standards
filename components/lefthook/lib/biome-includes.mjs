#!/usr/bin/env node

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const JSONC_COMMENT_RE = /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu;
const JSONC_TRAILING_COMMA_RE = /"(?:\\.|[^"\\])*"|,(\s*[}\]])/gu;

function parseJsonc(source) {
  const withoutComments = source.replace(JSONC_COMMENT_RE, (match) =>
    match.startsWith('"') ? match : "",
  );
  const cleaned = withoutComments.replace(JSONC_TRAILING_COMMA_RE, (match, closing) =>
    closing ? closing : match,
  );
  return JSON.parse(cleaned);
}

const CATCH_ALL = "**";

const readConfig = (configPath) => parseJsonc(fs.readFileSync(configPath, "utf8"));

function collectIncludes(configPath, config = readConfig(configPath)) {
  const { resolve } = createRequire(path.resolve(configPath));
  const inherited = [config?.extends ?? []]
    .flat()
    .filter((entry) => entry !== "//")
    .flatMap((entry) => Object.values(collectIncludes(resolve(entry))).flat());
  return { inherited, own: config?.files?.includes ?? [] };
}

function readIncludes(configPath, config) {
  if (!configPath) return { inherited: [], own: [] };
  try {
    return collectIncludes(configPath, config);
  } catch {
    return { inherited: [], own: [] };
  }
}

export function readRepoIncludes(configPath) {
  const { inherited, own } = readIncludes(configPath);
  return [...inherited, ...own];
}

const COMPONENTS = path.resolve(import.meta.dirname, "../..");

const withSlashes = (file) => file.replaceAll(path.sep, "/");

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

function describeLayer(configPath, layerDir) {
  const repositoryFile = path.resolve(configPath);
  const liveConfig = extendLiveRules(repositoryFile);
  const repositoryLayer = liveConfig
    ? path.resolve(layerDir, "biome-repository.json")
    : repositoryFile;
  if (liveConfig) fs.writeFileSync(repositoryLayer, JSON.stringify(liveConfig));
  const { inherited, own } = readIncludes(repositoryFile, liveConfig);
  const scannedPaths = inherited.length + own.length > 0 ? "" : `"${CATCH_ALL}", `;
  const isOnlyCatchAll = own[0] === CATCH_ALL && !inherited.includes(CATCH_ALL);
  const rules = { suspicious: { noBiomeFirstException: "off" } };
  const overrides = isOnlyCatchAll
    ? [{ includes: [path.basename(configPath)], linter: { rules } }]
    : [];
  return `${scannedPaths}\n${JSON.stringify(overrides)}\n${withSlashes(repositoryLayer)}\n`;
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.stdout.write(describeLayer(process.argv[2], process.argv[3]));
}
