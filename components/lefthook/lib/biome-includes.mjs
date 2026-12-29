import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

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

export const CATCH_ALL = "**";

export const readConfig = (configPath) => parseJsonc(fs.readFileSync(configPath, "utf8"));

function collectIncludes(configPath, config = readConfig(configPath)) {
  const { resolve } = createRequire(path.resolve(configPath));
  const inherited = [config?.extends ?? []]
    .flat()
    .filter((entry) => entry !== "//")
    .flatMap((entry) => Object.values(collectIncludes(resolve(entry))).flat());
  return { inherited, own: config?.files?.includes ?? [] };
}

export function readIncludes(configPath, config) {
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
