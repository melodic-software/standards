import { MARKDOWN_EXT_RE } from "./links.mjs";

const READ_BATCH_SIZE = 8;
const CASE_BOUNDARY = /[\p{Ll}\p{N}](?=\p{Lu})|\p{Lu}(?=\p{Lu}\p{Ll})/gu;

function tokens(text) {
  return (
    text
      .replace(CASE_BOUNDARY, "$& ")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function recordUses(pending, text) {
  if (!text || text.includes("\0")) return;
  const words = tokens(text);
  for (let index = 0; index < words.length && pending.size; index += 1) {
    const first = words[index];
    const candidates = pending.get(first);
    if (!candidates) continue;
    const remaining = candidates.filter(
      ({ parts }) => !parts.every((part, offset) => words[index + offset] === part),
    );
    if (remaining.length) pending.set(first, remaining);
    else pending.delete(first);
  }
}

export async function findUnreferencedTerms({ terms, referencePaths, readFilePort }) {
  if (terms.length === 0) return [];
  const pending = Map.groupBy(
    terms.map((term) => ({ ...term, parts: tokens(term.text) })),
    (term) => term.parts[0],
  );

  // Why: prose often covers the entire glossary before any source files need reading.
  const paths = [
    ...referencePaths.filter((file) => MARKDOWN_EXT_RE.test(file)),
    ...referencePaths.filter((file) => !MARKDOWN_EXT_RE.test(file)),
  ];
  for (let start = 0; start < paths.length && pending.size; start += READ_BATCH_SIZE) {
    const batch = paths.slice(start, start + READ_BATCH_SIZE);
    const texts = await Promise.all(batch.map(readFilePort));
    for (const text of texts) {
      recordUses(pending, text);
      if (pending.size === 0) return [];
    }
  }

  return [...pending.values()].flat().map(({ file, line, text }) => ({
    rule: "unreferenced-term",
    file,
    line,
    message: `Glossary term "${text}" has no use outside the glossaries and map.`,
    remediation: "Remove the unused entry or use its canonical name in the code or documentation.",
  }));
}
