import path from "node:path";

import {
  extractHeadings,
  extractRelativeLinks,
  HEADING_STYLE,
  normalizeTermKey,
  stripInlineMarkdown,
} from "../../glossary-policy/lib/markdown.mjs";
import { analyzeMarkdownLines } from "../../glossary-policy/lib/markdown-mask.mjs";

const NUMBER_PREFIX_RE = /^(\d{4})-/u;
const NUMBERED_TITLE_RE = /^(?:\d{4}|ADR(?:-|\s+)\d+)\b/iu;
const RAW_DATE_RE = /(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/u;
const LEADING_BLOCK_PREFIX_RE = /^\s*(?:(?:[-+*]|\d+[.)]|>)\s+)*/u;
const WORD_RE = /[\p{L}\p{N}]\S*/gu;
const TITLE_LEVEL = 1;
const SUBHEADING_LEVEL = 2;

export function adrFileMatcher(config) {
  const pattern = new RegExp(config.fileNamePattern, "u");
  return (file) =>
    path.posix.dirname(file) === config.adrDirectory && pattern.test(path.posix.basename(file));
}

export function adrNumber(file) {
  return NUMBER_PREFIX_RE.exec(path.posix.basename(file))?.[1];
}

function findMetadata(text, prefixes) {
  const trimmed = text.replace(LEADING_BLOCK_PREFIX_RE, "");
  const candidates = [trimmed.toLowerCase(), stripInlineMarkdown(trimmed).toLowerCase()];
  return prefixes.find((prefix) => {
    const key = prefix.toLowerCase();
    return candidates.some((candidate) => candidate.startsWith(key));
  });
}

function rawDate(text, patterns) {
  if (!RAW_DATE_RE.test(text)) return null;
  let remaining = text;
  for (const pattern of patterns) {
    remaining = remaining.replace(pattern, " ");
  }
  return RAW_DATE_RE.exec(remaining)?.[0];
}

export function parseAdr({ content, config }) {
  const { rawLines, maskedLines, fencedLines } = analyzeMarkdownLines(content);
  const headings = extractHeadings(content);
  const title = headings.find((heading) => heading.level === TITLE_LEVEL);
  const allowed = new Set(config.allowedSubheadings.map(normalizeTermKey));
  const extraSubheadings = headings.filter(
    (heading) =>
      heading.style === HEADING_STYLE.ATX &&
      heading.level === SUBHEADING_LEVEL &&
      !allowed.has(normalizeTermKey(heading.text)),
  );
  const patterns = config.allowedDatePatterns.map((pattern) => new RegExp(pattern, "gu"));
  const metadata = [];
  const dates = [];
  let wordCount = 0;
  for (const [index, text] of rawLines.entries()) {
    if (fencedLines.has(index)) continue;
    const line = index + 1;
    const prefix = findMetadata(text, config.forbiddenMetadataPrefixes);
    if (prefix) metadata.push({ line, prefix });
    const date = config.forbidRawDates && rawDate(text, patterns);
    if (date) dates.push({ line, date });
    wordCount += Array.from(stripInlineMarkdown(maskedLines[index]).matchAll(WORD_RE)).length;
  }
  return {
    numberedTitle: title && NUMBERED_TITLE_RE.test(title.text) ? title : null,
    extraSubheadings,
    metadata,
    dates,
    wordCount,
    links: config.checkRelativeLinks ? extractRelativeLinks(content) : [],
  };
}
