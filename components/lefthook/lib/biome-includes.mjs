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

function collectIncludes(configPath) {
  const config = parseJsonc(fs.readFileSync(configPath, "utf8"));
  const { resolve } = createRequire(path.resolve(configPath));
  const inherited = [config?.extends ?? []]
    .flat()
    .filter((entry) => entry !== "//")
    .flatMap((entry) => Object.values(collectIncludes(resolve(entry))).flat());
  return { inherited, own: config?.files?.includes ?? [] };
}

function readIncludes(configPath) {
  if (!configPath) return { inherited: [], own: [] };
  try {
    return collectIncludes(configPath);
  } catch {
    return { inherited: [], own: [] };
  }
}

export function readRepoIncludes(configPath) {
  const { inherited, own } = readIncludes(configPath);
  return [...inherited, ...own];
}

function describeLayer(configPath) {
  const { inherited, own } = readIncludes(configPath);
  const scannedPaths = inherited.length + own.length > 0 ? "" : `"${CATCH_ALL}", `;
  const isOnlyCatchAll = own[0] === CATCH_ALL && !inherited.includes(CATCH_ALL);
  const rules = { suspicious: { noBiomeFirstException: "off" } };
  const overrides = isOnlyCatchAll
    ? [{ includes: [path.basename(configPath)], linter: { rules } }]
    : [];
  return `${scannedPaths}\n${JSON.stringify(overrides)}\n`;
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.stdout.write(describeLayer(process.argv[2]));
}
