import {
  extractHeadings,
  extractRelativeLinks,
  maskIgnoredMarkdown,
  normalizeTermKey,
} from "./markdown.mjs";

function findSectionRange(headings, linesLength, sectionTitle) {
  const targetKey = normalizeTermKey(sectionTitle);
  const startIndex = headings.findIndex((heading) => normalizeTermKey(heading.text) === targetKey);
  if (startIndex === -1) {
    return null;
  }
  const sectionHeading = headings[startIndex];
  let endLine = linesLength;
  for (let idx = startIndex + 1; idx < headings.length; idx += 1) {
    if (headings[idx].level <= sectionHeading.level) {
      endLine = headings[idx].line - 1;
      break;
    }
  }
  return { heading: sectionHeading, startLine: sectionHeading.line + 1, endLine };
}

function sliceSectionText(maskedLines, range) {
  if (!range || range.startLine > range.endLine) {
    return "";
  }
  return maskedLines.slice(range.startLine - 1, range.endLine).join("\n");
}

export function extractMapSections({ content, config }) {
  const rawLines = content.split(/\r?\n/u);
  const headings = extractHeadings(content);
  const sections = [config.mapSections.contexts, config.mapSections.relationships]
    .map((title) => findSectionRange(headings, rawLines.length, title))
    .filter(Boolean)
    .map((range) =>
      rawLines
        .slice(range.heading.line - 1, range.endLine)
        .join("\n")
        .trimEnd(),
    );
  return sections.length === 0 ? null : `${sections.join("\n\n")}\n`;
}

export function parseGlossaryMap({ filePath, content, config }) {
  const maskedLines = maskIgnoredMarkdown(content);
  const headings = extractHeadings(content);
  const contextsRange = findSectionRange(headings, maskedLines.length, config.mapSections.contexts);
  const relationshipsRange = findSectionRange(
    headings,
    maskedLines.length,
    config.mapSections.relationships,
  );

  const contextLinks = contextsRange
    ? extractRelativeLinks(content).filter(
        (link) => link.line >= contextsRange.startLine && link.line <= contextsRange.endLine,
      )
    : [];
  const relationshipsText = sliceSectionText(maskedLines, relationshipsRange);

  return {
    filePath,
    hasContextsSection: contextsRange !== null,
    contextsLine: contextsRange?.heading.line ?? null,
    contextLinks,
    hasRelationshipsSection: relationshipsRange !== null,
    relationshipsLine: relationshipsRange?.heading.line ?? null,
    relationshipsText,
  };
}
