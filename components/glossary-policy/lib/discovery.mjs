import path from "node:path";

export function isIgnoredPath(relPath, ignoreDirSet) {
  const segments = relPath.split("/");
  return segments.slice(0, -1).some((segment) => ignoreDirSet.has(segment));
}

function classifyTrackedPath({
  relPath,
  glossaryLower,
  mapLower,
  config,
  canonicalGlossaries,
  misnamedFiles,
}) {
  const base = path.posix.basename(relPath);
  if (base === config.glossaryFileName) {
    canonicalGlossaries.push(relPath);
    return;
  }
  if (!config.forbidLowercaseGlossaryFile) {
    return;
  }
  const baseLower = base.toLowerCase();
  if (baseLower === glossaryLower) {
    misnamedFiles.push({ relPath, expectedName: config.glossaryFileName });
  } else if (baseLower === mapLower) {
    misnamedFiles.push({ relPath, expectedName: config.glossaryMapFileName });
  }
}

export function discoverGlossaryTargets(allPaths, config) {
  const ignoreDirSet = new Set(config.ignoreDirectories);
  const additionalSet = new Set(config.additionalGlossaryPaths);
  const mapPath = config.glossaryMapPath ?? config.glossaryMapFileName;
  const hasMap = allPaths.has(mapPath);
  if (hasMap) {
    additionalSet.delete(mapPath);
  }
  const glossaryLower = config.glossaryFileName.toLowerCase();
  const mapLower = config.glossaryMapFileName.toLowerCase();
  const canonicalGlossaries = [];
  const misnamedFiles = [];

  for (const relPath of [...allPaths].sort((a, b) => a.localeCompare(b))) {
    if (relPath === mapPath || additionalSet.has(relPath) || isIgnoredPath(relPath, ignoreDirSet)) {
      continue;
    }
    classifyTrackedPath({
      relPath,
      glossaryLower,
      mapLower,
      config,
      canonicalGlossaries,
      misnamedFiles,
    });
  }

  return {
    canonicalGlossaries,
    additionalGlossaries: [...additionalSet].sort((a, b) => a.localeCompare(b)),
    mapPath,
    hasMap,
    misnamedFiles,
  };
}
