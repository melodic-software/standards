import { MARKDOWN_EXT_RE } from "./links.mjs";

const READ_BATCH_SIZE = 8;
const WORD_RE = /[\p{L}\p{N}]+/gu;
const CASE_BOUNDARY = /[\p{Ll}\p{N}](?=\p{Lu})|\p{Lu}(?=\p{Lu}\p{Ll})/gu;
const SEGMENT_BREAK_RE = /[^\p{L}\p{N} \t_.'’/-]+/gu;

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

function buildPatternIndex(remaining) {
  const patternsByFirst = new Map();
  for (const [id, term] of remaining) {
    for (const parts of termPatterns(term.text)) {
      if (parts.length === 0) continue;
      const bucket = patternsByFirst.get(parts[0]) ?? [];
      bucket.push({ id, parts });
      patternsByFirst.set(parts[0], bucket);
    }
  }
  return patternsByFirst;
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

function scanText(text, patternsByFirst, remaining) {
  if (!text || text.includes("\0")) return;
  for (const segment of text.split(SEGMENT_BREAK_RE)) {
    if (!segment) continue;
    matchStream(splitTokens(segment), patternsByFirst, remaining);
    if (!remaining.size) return;
    matchStream(flatTokens(segment), patternsByFirst, remaining);
    if (!remaining.size) return;
  }
}

export async function findUnreferencedTerms({ terms, referencePaths, readFilePort }) {
  if (terms.length === 0) return [];
  const remaining = new Map(terms.map((term, id) => [id, term]));
  const patternsByFirst = buildPatternIndex(remaining);

  const paths = [
    ...referencePaths.filter((file) => MARKDOWN_EXT_RE.test(file)),
    ...referencePaths.filter((file) => !MARKDOWN_EXT_RE.test(file)),
  ];
  for (let start = 0; start < paths.length && remaining.size; start += READ_BATCH_SIZE) {
    const texts = await Promise.all(paths.slice(start, start + READ_BATCH_SIZE).map(readFilePort));
    for (const text of texts) {
      scanText(text, patternsByFirst, remaining);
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
