import path from "node:path";

import { validateRelativeLinks } from "./links.mjs";
import { parseGlossary } from "./parse-glossary.mjs";
import { validateGlossaryMapFile } from "./validate-map.mjs";

export { compareFindings };

export function filterFindingsForChangedFiles(findings, changedFiles, repoWideTriggers) {
  if (!Array.isArray(changedFiles)) {
    return findings;
  }
  if (changedFiles.length === 0) {
    return [];
  }
  const changedSet = new Set(changedFiles);
  if (repoWideTriggers.some((trigger) => changedSet.has(trigger))) {
    return findings;
  }
  return findings.filter(
    (finding) =>
      changedSet.has(finding.file) ||
      (Array.isArray(finding.relatedFiles) &&
        finding.relatedFiles.some((related) => changedSet.has(related))),
  );
}

export function normalizeFilesInput(files, trackedPaths) {
  const fileMap = new Map();
  if (files instanceof Map) {
    for (const [key, value] of files.entries()) {
      fileMap.set(key.replaceAll("\\", "/"), value);
    }
  } else if (Array.isArray(files)) {
    for (const item of files) {
      fileMap.set(item.path.replaceAll("\\", "/"), item.content ?? null);
    }
  } else if (files && typeof files === "object") {
    for (const [key, value] of Object.entries(files)) {
      fileMap.set(key.replaceAll("\\", "/"), value);
    }
  }

  const allPaths = new Set(
    trackedPaths ? [...trackedPaths].map((item) => item.replaceAll("\\", "/")) : fileMap.keys(),
  );
  for (const key of fileMap.keys()) {
    allPaths.add(key);
  }
  return { fileMap, allPaths };
}

function isIgnoredPath(relPath, ignoreDirSet) {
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

function discoverGlossaryTargets(allPaths, config) {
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

function validateStagedBytes({ discovery, mapContent, parsedByPath, config }) {
  const findings = [];
  const mapBytes = Buffer.byteLength(mapContent, "utf8");
  if (mapBytes > config.mapMaxBytes) {
    findings.push({
      rule: "glossary-map-max-bytes",
      file: discovery.mapPath,
      line: 1,
      message: `Glossary map size is ${mapBytes} bytes, exceeding mapMaxBytes (${config.mapMaxBytes} bytes).`,
      remediation: "Shorten context descriptions and link to the glossary entries for details.",
    });
  }

  const contributors = discovery.additionalGlossaries.filter((file) => parsedByPath.has(file));
  const totalBytes = contributors.reduce(
    (sum, file) => sum + parsedByPath.get(file).byteLength,
    mapBytes,
  );
  if (totalBytes > config.maxTotalBytes) {
    findings.push({
      rule: "glossary-max-total-bytes",
      file: discovery.hasMap ? discovery.mapPath : contributors[0],
      line: 1,
      message: `Staged glossary files total ${totalBytes} bytes, exceeding maxTotalBytes (${config.maxTotalBytes} bytes).`,
      remediation:
        "Prune unused terms and link to shared definitions instead of repeating them across files.",
      relatedFiles: contributors,
    });
  }
  return findings;
}

function compareFindings(a, b) {
  return (
    a.file.localeCompare(b.file) ||
    a.line - b.line ||
    a.rule.localeCompare(b.rule) ||
    a.message.localeCompare(b.message)
  );
}

export function validateGlossaries({ files, trackedPaths = null, config }) {
  const { fileMap, allPaths } = normalizeFilesInput(files, trackedPaths);
  const discovery = discoverGlossaryTargets(allPaths, config);
  const findings = [];
  const parsedByPath = new Map();
  const slugCache = new Map();

  for (const misnamed of discovery.misnamedFiles) {
    const dir = path.posix.dirname(misnamed.relPath);
    const expectedPath = dir === "." ? misnamed.expectedName : `${dir}/${misnamed.expectedName}`;
    findings.push({
      rule: "misnamed-glossary-file",
      file: misnamed.relPath,
      line: 1,
      message: `Glossary file "${misnamed.relPath}" uses non-canonical casing.`,
      remediation: `Rename "${misnamed.relPath}" to "${expectedPath}", or list it in additionalGlossaryPaths if it is an intentional cross-repo glossary.`,
    });
  }

  const activeGlossaries = [...discovery.canonicalGlossaries];
  for (const relPath of discovery.additionalGlossaries) {
    if (!allPaths.has(relPath)) {
      findings.push({
        rule: "missing-additional-glossary",
        file: relPath,
        line: 1,
        message: `Configured additionalGlossaryPaths entry "${relPath}" does not exist.`,
        remediation: `Create "${relPath}" or remove the stale entry from additionalGlossaryPaths.`,
      });
      continue;
    }
    if (!activeGlossaries.includes(relPath)) {
      activeGlossaries.push(relPath);
    }
  }

  let totalTerms = 0;
  for (const glossaryPath of activeGlossaries) {
    const parsed = parseGlossary({
      filePath: glossaryPath,
      content: fileMap.get(glossaryPath) ?? "",
      config,
    });
    parsedByPath.set(glossaryPath, parsed);
    slugCache.set(
      glossaryPath,
      new Set(parsed.headings.map((heading) => heading.slug.toLowerCase())),
    );
    totalTerms += parsed.entries.length;
    findings.push(...parsed.issues);
    findings.push(
      ...validateRelativeLinks({
        sourceFile: glossaryPath,
        links: parsed.links,
        fileMap,
        allPaths,
        slugCache,
      }),
    );
  }

  const mapContent = fileMap.get(discovery.mapPath) ?? "";
  findings.push(...validateStagedBytes({ discovery, mapContent, parsedByPath, config }));

  let sharedTermCount = 0;
  if (
    config.requireMapWhenMultipleGlossaries &&
    discovery.canonicalGlossaries.length > 1 &&
    !discovery.hasMap
  ) {
    findings.push({
      rule: "missing-glossary-map",
      file: discovery.mapPath,
      line: 1,
      message: `Found ${discovery.canonicalGlossaries.length} glossaries (${discovery.canonicalGlossaries.join(", ")}) without ${discovery.mapPath}.`,
      remediation: `Create ${discovery.mapPath} at the repository root with "## ${config.mapSections.contexts}" listing every glossary and "## ${config.mapSections.relationships}" noting shared terms.`,
      relatedFiles: discovery.canonicalGlossaries,
    });
  } else if (discovery.hasMap) {
    const mapResult = validateGlossaryMapFile({
      mapPath: discovery.mapPath,
      mapContent,
      canonicalGlossaries: discovery.canonicalGlossaries,
      allGlossarySet: new Set(activeGlossaries),
      parsedByPath,
      fileMap,
      allPaths,
      slugCache,
      config,
    });
    findings.push(...mapResult.findings);
    sharedTermCount = mapResult.sharedTermCount;
  }

  findings.sort(compareFindings);

  return {
    findings,
    stats: {
      glossaryCount: activeGlossaries.length,
      canonicalGlossaryCount: discovery.canonicalGlossaries.length,
      additionalGlossaryCount: discovery.additionalGlossaries.filter((p) => allPaths.has(p)).length,
      termCount: totalTerms,
      hasMap: discovery.hasMap,
      sharedTermCount,
      findingCount: findings.length,
    },
  };
}
