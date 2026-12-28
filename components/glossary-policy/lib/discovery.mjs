import path from "node:path";

function isIgnoredPath(relPath, ignoreDirSet) {
  const segments = relPath.split("/");
  return segments.slice(0, -1).some((segment) => ignoreDirSet.has(segment));
}

export function discoverGlossaryTargets(allPaths, config) {
  const ignoreDirSet = new Set(config.ignoreDirectories);
  const additionalSet = new Set(config.additionalGlossaryPaths);
  const mapPath = config.glossaryMapPath ?? config.glossaryMapFileName;
  const hasMap = allPaths.has(mapPath);
  if (hasMap) {
    additionalSet.delete(mapPath);
  }
  const expectedNames = new Map([
    [config.glossaryMapFileName.toLowerCase(), config.glossaryMapFileName],
    [config.glossaryFileName.toLowerCase(), config.glossaryFileName],
  ]);
  const canonicalGlossaries = [];
  const misnamedFiles = [];
  const referencePaths = [];

  for (const relPath of [...allPaths].sort((a, b) => a.localeCompare(b))) {
    if (relPath === mapPath || additionalSet.has(relPath) || isIgnoredPath(relPath, ignoreDirSet)) {
      continue;
    }
    const base = path.posix.basename(relPath);
    const expectedName = expectedNames.get(base.toLowerCase());
    if (base === config.glossaryFileName) {
      canonicalGlossaries.push(relPath);
    } else if (!expectedName) {
      referencePaths.push(relPath);
    } else if (config.forbidLowercaseGlossaryFile) {
      misnamedFiles.push({ relPath, expectedName });
    }
  }

  const additionalGlossaries = [...additionalSet].sort((a, b) => a.localeCompare(b));
  return {
    canonicalGlossaries,
    additionalGlossaries,
    activeGlossaries: [
      ...canonicalGlossaries,
      ...additionalGlossaries.filter((file) => allPaths.has(file)),
    ],
    mapPath,
    hasMap,
    misnamedFiles,
    referencePaths,
  };
}
