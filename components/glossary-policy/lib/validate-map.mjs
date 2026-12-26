import { resolveRelativeTarget, validateRelativeLinks } from "./links.mjs";
import { escapeRegExp, normalizeTermKey, stripInlineMarkdown } from "./markdown.mjs";
import { parseGlossaryMap } from "./parse-map.mjs";

function termAppearsInRelationships(termText, relationshipsText) {
  const plain = stripInlineMarkdown(relationshipsText).toLowerCase().replace(/\s+/gu, " ");
  const normalized = normalizeTermKey(termText);
  if (normalized.length === 0) {
    return false;
  }
  const pattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}_])${escapeRegExp(normalized)}(?:$|[^\\p{L}\\p{N}_])`,
    "u",
  );
  return pattern.test(plain);
}

function validateSharedTerms({ mapPath, parsedMap, mappedGlossaries, parsedByPath, config }) {
  if (!config.requireRelationshipsForSharedTerms) {
    return { findings: [], sharedTermCount: 0 };
  }
  const termOwners = new Map();
  for (const glossaryPath of mappedGlossaries) {
    const parsed = parsedByPath.get(glossaryPath);
    if (!parsed) {
      continue;
    }
    for (const entry of parsed.entries) {
      const key = normalizeTermKey(entry.text);
      const list = termOwners.get(key) ?? [];
      list.push({ term: entry.text, filePath: glossaryPath, line: entry.line });
      termOwners.set(key, list);
    }
  }

  const sharedEntries = [...termOwners.values()].filter(
    (owners) => new Set(owners.map((item) => item.filePath)).size > 1,
  );
  if (sharedEntries.length === 0) {
    return { findings: [], sharedTermCount: 0 };
  }

  const findings = [];
  if (!parsedMap.hasRelationshipsSection) {
    findings.push({
      rule: "missing-relationships-section",
      file: mapPath,
      line: 1,
      message: `${mapPath} is missing a "## ${config.mapSections.relationships}" section for ${sharedEntries.length} shared term(s).`,
      remediation: `Add a "## ${config.mapSections.relationships}" section to ${mapPath} documenting every term defined in more than one glossary.`,
    });
  }

  for (const owners of sharedEntries) {
    const termName = owners[0].term;
    const files = [...new Set(owners.map((item) => item.filePath))].sort((a, b) =>
      a.localeCompare(b),
    );
    if (
      parsedMap.hasRelationshipsSection &&
      termAppearsInRelationships(termName, parsedMap.relationshipsText)
    ) {
      continue;
    }
    findings.push({
      rule: "undocumented-shared-term",
      file: mapPath,
      line: parsedMap.relationshipsLine ?? 1,
      message: `Shared term "${termName}" is defined in multiple glossaries (${files.join(", ")}) but is not named under "## ${config.mapSections.relationships}".`,
      remediation: `Document how "${termName}" differs across ${files.join(", ")} under "## ${config.mapSections.relationships}" in ${mapPath}, or merge duplicate definitions into one glossary.`,
      relatedFiles: files,
    });
  }

  return { findings, sharedTermCount: sharedEntries.length };
}

export function validateGlossaryMapFile({
  mapPath,
  mapContent,
  canonicalGlossaries,
  allGlossarySet,
  parsedByPath,
  fileMap,
  allPaths,
  slugCache,
  config,
}) {
  const findings = [];
  const parsedMap = parseGlossaryMap({ filePath: mapPath, content: mapContent, config });
  const mappedSet = new Set();

  if (!parsedMap.hasContextsSection) {
    findings.push({
      rule: "map-missing-contexts-section",
      file: mapPath,
      line: 1,
      message: `${mapPath} is missing a "## ${config.mapSections.contexts}" section.`,
      remediation: `Add a "## ${config.mapSections.contexts}" section to ${mapPath} linking every ${config.glossaryFileName} in the repository.`,
    });
  }

  for (const link of parsedMap.contextLinks) {
    const resolved = resolveRelativeTarget(mapPath, link.filePart);
    if (resolved !== null && allGlossarySet.has(resolved)) {
      mappedSet.add(resolved);
    } else if (resolved !== null && allPaths.has(resolved)) {
      findings.push({
        rule: "map-non-glossary-link",
        file: mapPath,
        line: link.line,
        message: `Context link "${link.target}" in ${mapPath} points to "${resolved}", which is not a recognized glossary.`,
        remediation: `Link only ${config.glossaryFileName} files (or paths listed in additionalGlossaryPaths) under "## ${config.mapSections.contexts}".`,
        relatedFiles: [resolved],
      });
    }
  }

  findings.push(
    ...validateRelativeLinks({
      sourceFile: mapPath,
      links: parsedMap.allLinks,
      fileMap,
      allPaths,
      slugCache,
    }),
  );

  for (const glossaryPath of canonicalGlossaries) {
    if (mappedSet.has(glossaryPath)) {
      continue;
    }
    findings.push({
      rule: "unmapped-glossary",
      file: glossaryPath,
      line: 1,
      message: `Glossary "${glossaryPath}" is not linked under "## ${config.mapSections.contexts}" in ${mapPath}.`,
      remediation: `Add a relative Markdown link to "${glossaryPath}" under "## ${config.mapSections.contexts}" in ${mapPath}.`,
      relatedFiles: [mapPath],
    });
  }

  const sharedResult = validateSharedTerms({
    mapPath,
    parsedMap,
    mappedGlossaries: [...mappedSet].sort((a, b) => a.localeCompare(b)),
    parsedByPath,
    config,
  });
  findings.push(...sharedResult.findings);

  return { findings, sharedTermCount: sharedResult.sharedTermCount };
}
