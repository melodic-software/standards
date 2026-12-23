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

function collectIncludes(configPath) {
  const config = parseJsonc(fs.readFileSync(configPath, "utf8"));
  const { resolve } = createRequire(path.resolve(configPath));
  const inherited = [config?.extends ?? []]
    .flat()
    .filter((entry) => entry !== "//")
    .flatMap((entry) => collectIncludes(resolve(entry)));
  return [...inherited, ...(config?.files?.includes ?? [])];
}

export function readRepoIncludes(configPath) {
  if (!configPath) return [];
  try {
    return collectIncludes(configPath);
  } catch {
    return [];
  }
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.stdout.write(readRepoIncludes(process.argv[2]).length > 0 ? "" : '"**", ');
}
