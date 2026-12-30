import fs from "node:fs";
import path from "node:path";

export const ROOT = path.join(import.meta.dirname, "..");
export const INDEX_RELATIVE_PATH = "distribution/dest-paths.json";
export const BLOB_SHA = /^[0-9a-f]{40}$/u;

export function readDestPathsIndex(sourceRoot = ROOT) {
  const indexPath = path.join(sourceRoot, INDEX_RELATIVE_PATH);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  } catch (error) {
    throw new Error(
      `failed to read ${indexPath}: ${error.message}. After a merge conflict, take the file from main and run \`node distribution/dest-paths.mjs write\`.`,
    );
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

export function lookupRetiredCopies(index, target) {
  return Object.entries(index.retired?.[target] ?? {}).map(([destination, source]) => {
    const versions = index.retiredVersions?.[source];
    const isListOfBlobs =
      Array.isArray(versions) && versions.length > 0 && versions.every((v) => BLOB_SHA.test(v));
    if (!isListOfBlobs) throw new Error(`invalid retiredVersions of ${source}`);
    return { destination, versions };
  });
}

export function lookupSourcePath(index, target, destination) {
  const source = index.sources?.[target]?.[destination];
  return typeof source === "string" ? source : null;
}
