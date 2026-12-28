import {
  escapeRegExp,
  extractHeadings,
  extractRelativeLinks,
  HEADING_STYLE,
  maskIgnoredMarkdown,
  normalizeTermKey,
} from "./markdown.mjs";

const TABLE_SEPARATOR_RE = /^[ ]{0,3}\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/u;
const STANDALONE_BOLD_DEF_RE = /^[ ]{0,3}\*\*([^*\n]+?)(?::\*\*|\*\*\s*:)\s*\S/u;
const BULLET_BOLD_DEF_RE = /^[ ]{0,3}[-*+]\s+\*\*([^*\n]+?)(?::\*\*|\*\*\s*:)\s*\S/u;

function buildEmphasisAvoidRegex(avoidPrefix) {
  const stem = avoidPrefix.replace(/:\s*$/u, "").trim();
  const escaped = escapeRegExp(stem);
  return new RegExp(
    `^[ ]{0,3}(?:[-*+]\\s+|>[ \\t]*)?(?:(\\*\\*|__|\\*|_)${escaped}(?:\\1\\s*:|\\s*:\\1))(?:\\s|$)`,
    "iu",
  );
}

function buildMetadataStemSet(config) {
  const prefixes = [
    config.avoidPrefix,
    config.alsoCalledPrefix,
    ...(config.allowedMetadataPrefixes ?? []),
  ];
  return new Set(
    prefixes.map((prefix) => normalizeTermKey(prefix.replace(/:\s*$/u, ""))).filter(Boolean),
  );
}

function extractMetadataLines(maskedLines, headings, config) {
  const prefixes = [
    ...new Set([
      config.avoidPrefix,
      config.alsoCalledPrefix,
      ...(config.allowedMetadataPrefixes ?? []),
    ]),
  ];
  const headingByLine = new Map(headings.map((heading) => [heading.line, heading]));
  const metadata = [];
  let currentHeading = null;

  for (let idx = 0; idx < maskedLines.length; idx += 1) {
    const lineNum = idx + 1;
    if (headingByLine.has(lineNum)) {
      currentHeading = headingByLine.get(lineNum);
      continue;
    }
    const trimmed = maskedLines[idx].trim();
    if (trimmed.length === 0) {
      continue;
    }
    const matchedPrefix = prefixes.find((prefix) =>
      trimmed.toLowerCase().startsWith(prefix.toLowerCase()),
    );
    if (!matchedPrefix) {
      continue;
    }
    metadata.push({
      prefix: matchedPrefix,
      value: trimmed.slice(matchedPrefix.length).trim(),
      line: lineNum,
      isAvoid: matchedPrefix.toLowerCase() === config.avoidPrefix.toLowerCase(),
      isAlsoCalled: matchedPrefix.toLowerCase() === config.alsoCalledPrefix.toLowerCase(),
      entryTerm: currentHeading?.text ?? null,
    });
  }
  return metadata;
}

function findDuplicateTerms(filePath, entries, config) {
  const seen = new Map();
  const issues = [];
  for (const entry of entries) {
    const key = normalizeTermKey(entry.text);
    const first = seen.get(key);
    if (first) {
      issues.push({
        rule: "duplicate-term-in-file",
        file: filePath,
        line: entry.line,
        message: `Duplicate glossary term "${entry.text}" (already defined at line ${first.line}).`,
        remediation: `Merge the duplicate entries into one heading and list any dropped name under plain "${config.avoidPrefix}".`,
      });
    } else {
      seen.set(key, entry);
    }
  }
  return issues;
}

function findAlsoCalledIssues(filePath, metadataLines, config) {
  return metadataLines
    .filter((item) => item.isAlsoCalled)
    .map((item) => ({
      rule: "also-called-marker",
      file: filePath,
      line: item.line,
      message: `"${config.alsoCalledPrefix}" synonym line is not allowed.`,
      remediation: `Merge the synonym into the term or move it to a plain "${config.avoidPrefix}" line (glossaries.md Rule 7).`,
    }));
}

function findEmphasisAvoidIssues(filePath, maskedLines, config) {
  const regex = buildEmphasisAvoidRegex(config.avoidPrefix);
  const issues = [];
  for (let idx = 0; idx < maskedLines.length; idx += 1) {
    if (!regex.test(maskedLines[idx])) {
      continue;
    }
    issues.push({
      rule: "emphasis-avoid-marker",
      file: filePath,
      line: idx + 1,
      message: `Emphasized "${config.avoidPrefix}" marker is not allowed.`,
      remediation: `Replace the emphasized marker with plain "${config.avoidPrefix}" on its own line.`,
    });
  }
  return issues;
}

function findBoldDefinitionIssues({
  filePath,
  maskedLines,
  headings,
  entries,
  nonTermSet,
  config,
}) {
  const metadataStems = buildMetadataStemSet(config);
  const headingByLine = new Map(headings.map((heading) => [heading.line, heading]));
  const issues = [];
  let inNonTermSection = false;

  for (let idx = 0; idx < maskedLines.length; idx += 1) {
    const lineNum = idx + 1;
    if (headingByLine.has(lineNum)) {
      const heading = headingByLine.get(lineNum);
      inNonTermSection = nonTermSet.has(normalizeTermKey(heading.text));
      continue;
    }
    const line = maskedLines[idx];
    const standaloneMatch = STANDALONE_BOLD_DEF_RE.exec(line);
    const bulletMatch =
      !standaloneMatch && (entries.length === 0 || !inNonTermSection)
        ? BULLET_BOLD_DEF_RE.exec(line)
        : null;
    const match = standaloneMatch ?? bulletMatch;
    if (!match) {
      continue;
    }
    const candidateStem = normalizeTermKey(match[1]);
    if (metadataStems.has(candidateStem)) {
      continue;
    }
    const exampleHeading = "#".repeat(config.entryHeadingLevels[0]);
    issues.push({
      rule: "bold-term-definition",
      file: filePath,
      line: lineNum,
      message: `Bold-only term definition "${match[1].trim()}" does not produce a GitHub heading anchor.`,
      remediation: `Define "${match[1].trim()}" as an ATX heading ("${exampleHeading} ${match[1].trim()}") with its definition text on the paragraph below.`,
    });
  }
  return issues;
}

function findTableDefinitionIssues(filePath, maskedLines, config) {
  const issues = [];
  const exampleHeading = "#".repeat(config.entryHeadingLevels[0]);
  let inTable = false;

  for (let idx = 0; idx < maskedLines.length; idx += 1) {
    const line = maskedLines[idx];
    const nextLine = maskedLines[idx + 1] ?? "";
    const startsTable = !inTable && line.includes("|") && TABLE_SEPARATOR_RE.test(nextLine);
    if (startsTable) {
      inTable = true;
      issues.push({
        rule: "table-term-definition",
        file: filePath,
        line: idx + 1,
        message: "Markdown table term definitions do not produce per-term GitHub heading anchors.",
        remediation: `Replace the table with one ATX heading per term ("${exampleHeading} Term") and its definition paragraph below.`,
      });
      continue;
    }
    if (inTable && !line.includes("|")) {
      inTable = false;
    }
  }
  return issues;
}

export function parseGlossary({ filePath, content, config }) {
  const byteLength = Buffer.byteLength(content, "utf8");
  const maskedLines = maskIgnoredMarkdown(content);
  const headings = extractHeadings(content);
  const atxHeadings = headings.filter((heading) => heading.style === HEADING_STYLE.ATX);
  const entryLevelSet = new Set(config.entryHeadingLevels);
  const nonTermSet = new Set(config.nonTermHeadings.map(normalizeTermKey));

  const entries = atxHeadings.filter(
    (heading) =>
      entryLevelSet.has(heading.level) && !nonTermSet.has(normalizeTermKey(heading.text)),
  );
  const metadataLines = extractMetadataLines(maskedLines, atxHeadings, config);
  const links = extractRelativeLinks(content);
  const issues = [];

  if (byteLength > config.maxBytes) {
    issues.push({
      rule: "glossary-max-bytes",
      file: filePath,
      line: 1,
      message: `Glossary size is ${byteLength} bytes, exceeding the ${config.maxBytes}-byte budget.`,
      remediation: `Prune everyday, unused, or implementation-detail terms, or split module-specific terms into a module ${config.glossaryFileName} linked from ${config.glossaryMapFileName}. Not a fix: raising maxBytes without pruning.`,
    });
  }

  if (config.forbidEmptyGlossary && entries.length === 0) {
    const levels = config.entryHeadingLevels.map((lvl) => `H${lvl}`).join("/");
    issues.push({
      rule: "empty-glossary",
      file: filePath,
      line: 1,
      message: `Glossary contains no term entries at heading levels ${levels}.`,
      remediation: `Add at least one term as an ATX heading (e.g. "${"#".repeat(config.entryHeadingLevels[0])} Term") with its definition below, or delete this empty glossary and its entry in ${config.glossaryMapFileName}.`,
    });
  }

  if (config.forbidDuplicateTermsInFile) {
    issues.push(...findDuplicateTerms(filePath, entries, config));
  }

  if (config.forbidAlsoCalledMarkers) {
    issues.push(...findAlsoCalledIssues(filePath, metadataLines, config));
  }

  if (config.forbidEmphasisAvoidMarkers) {
    issues.push(...findEmphasisAvoidIssues(filePath, maskedLines, config));
  }

  if (config.forbidBoldTermDefinitions) {
    issues.push(
      ...findBoldDefinitionIssues({
        filePath,
        maskedLines,
        headings: atxHeadings,
        entries,
        nonTermSet,
        config,
      }),
    );
  }

  if (config.forbidTableTermDefinitions) {
    issues.push(...findTableDefinitionIssues(filePath, maskedLines, config));
  }

  return {
    filePath,
    byteLength,
    headings,
    entries,
    metadataLines,
    links,
    issues,
  };
}
