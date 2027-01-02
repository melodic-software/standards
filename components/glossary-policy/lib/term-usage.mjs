import { MARKDOWN_EXT_RE } from "./links.mjs";

const READ_BATCH_SIZE = 8;
const WORD_RE = /[\p{L}\p{N}]+/gu;
const CASE_BOUNDARY = /[\p{Ll}\p{N}](?=\p{Lu})|\p{Lu}(?=\p{Lu}\p{Ll})/gu;
const SEGMENT_BREAK_RE = /[^\p{L}\p{N} \t_.'’/-]+/gu;
const HAS_SEGMENT_BREAK_RE = /[^\p{L}\p{N} \t_.'’/-]/u;
const MARKDOWN_BLOCK_START_RE = /^(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>|\||```|~~~)/u;
const COMMENT_CONTINUATION_RE = /^(?:\/\/|#|\*)[ \t]+/u;
const REGEX_META_RE = /[.*+?^${}()|[\]\\]/gu;
const WORD_CHAR_START_RE = /^[\p{L}\p{N}]/u;
const WORD_CHAR_END_RE = /[\p{L}\p{N}]$/u;

function flatTokens(text) {
  return text.toLowerCase().match(WORD_RE) ?? [];
}

function splitTokens(text) {
  return text.replace(CASE_BOUNDARY, "$& ").toLowerCase().match(WORD_RE) ?? [];
}

function termPatterns(text) {
  const split = splitTokens(text);
  const flat = flatTokens(text);
  const same = split.length === flat.length && split.every((part, i) => part === flat[i]);
  return same ? [split] : [split, flat];
}

function buildLiteralRegex(text) {
  const trimmed = text.trim();
  const escaped = trimmed
    .split(/\s+/u)
    .map((part) => part.replace(REGEX_META_RE, "\\$&"))
    .join("\\s+");
  const prefix = WORD_CHAR_START_RE.test(trimmed) ? "(?<![\\p{L}\\p{N}])" : "";
  const suffix = WORD_CHAR_END_RE.test(trimmed) ? "(?![\\p{L}\\p{N}])" : "";
  return new RegExp(`${prefix}${escaped}${suffix}`, "iu");
}

function buildPatternIndex(remaining) {
  const patternsByFirst = new Map();
  const literalMatchers = [];
  for (const [id, term] of remaining) {
    if (HAS_SEGMENT_BREAK_RE.test(term.text)) {
      literalMatchers.push({ id, regex: buildLiteralRegex(term.text) });
      continue;
    }
    for (const parts of termPatterns(term.text)) {
      if (parts.length === 0) continue;
      const bucket = patternsByFirst.get(parts[0]) ?? [];
      bucket.push({ id, parts });
      patternsByFirst.set(parts[0], bucket);
    }
  }
  return { patternsByFirst, literalMatchers };
}

function matchStream(words, patternsByFirst, remaining) {
  for (let index = 0; index < words.length && remaining.size; index += 1) {
    const first = words[index];
    const candidates = patternsByFirst.get(first);
    if (!candidates) continue;
    const active = candidates.filter((candidate) => {
      if (!remaining.has(candidate.id)) return false;
      const matched = candidate.parts.every((part, offset) => words[index + offset] === part);
      if (matched) remaining.delete(candidate.id);
      return !matched;
    });
    if (active.length) patternsByFirst.set(first, active);
    else patternsByFirst.delete(first);
  }
}

function normalizeSoftWraps(text, isMarkdown) {
  const lines = text.split(/\r?\n/u);
  if (lines.length <= 1) return text;
  const out = [lines[0]];
  let prevBlank = lines[0].trim().length === 0;
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trimStart();
    if (!trimmed) {
      out.push("\n", lines[i]);
      prevBlank = true;
      continue;
    }
    if (isMarkdown && !prevBlank && !MARKDOWN_BLOCK_START_RE.test(trimmed)) {
      out.push(" ", trimmed);
    } else if (!isMarkdown && !prevBlank && COMMENT_CONTINUATION_RE.test(trimmed)) {
      out.push(" ", trimmed.replace(COMMENT_CONTINUATION_RE, ""));
    } else {
      out.push("\n", lines[i]);
    }
    prevBlank = false;
  }
  return out.join("");
}

function matchLiterals(normalized, literalMatchers, remaining) {
  for (const matcher of literalMatchers) {
    if (remaining.has(matcher.id) && matcher.regex.test(normalized)) {
      remaining.delete(matcher.id);
    }
  }
}

function matchSegments(normalized, patternsByFirst, remaining) {
  for (const segment of normalized.split(SEGMENT_BREAK_RE)) {
    if (!segment) continue;
    matchStream(splitTokens(segment), patternsByFirst, remaining);
    if (!remaining.size) return;
    matchStream(flatTokens(segment), patternsByFirst, remaining);
    if (!remaining.size) return;
  }
}

function scanText(text, isMarkdown, { patternsByFirst, literalMatchers }, remaining) {
  if (!text || text.includes("\0")) return;
  const normalized = normalizeSoftWraps(text, isMarkdown);
  matchLiterals(normalized, literalMatchers, remaining);
  if (remaining.size && patternsByFirst.size > 0) {
    matchSegments(normalized, patternsByFirst, remaining);
  }
}

export async function findUnreferencedTerms({ terms, referencePaths, readFilePort }) {
  if (terms.length === 0) return [];
  const remaining = new Map(terms.map((term, id) => [id, term]));
  const index = buildPatternIndex(remaining);

  const paths = [
    ...referencePaths.filter((file) => MARKDOWN_EXT_RE.test(file)),
    ...referencePaths.filter((file) => !MARKDOWN_EXT_RE.test(file)),
  ];
  for (let start = 0; start < paths.length && remaining.size; start += READ_BATCH_SIZE) {
    const batch = paths.slice(start, start + READ_BATCH_SIZE);
    const texts = await Promise.all(batch.map(readFilePort));
    for (let i = 0; i < texts.length; i += 1) {
      scanText(texts[i], MARKDOWN_EXT_RE.test(batch[i]), index, remaining);
      if (remaining.size === 0) return [];
    }
  }

  return [...remaining.values()].map(({ file, line, text }) => ({
    rule: "unreferenced-term",
    file,
    line,
    message: `Glossary term "${text}" has no use outside the glossaries and map.`,
    remediation: "Remove the unused entry or use its canonical name in the code or documentation.",
  }));
}
