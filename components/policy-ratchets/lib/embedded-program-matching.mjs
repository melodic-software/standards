const WORDLIKE_RE = /[\p{L}\d]/u;
const MIN_SHARED_PART = 0.5;

export const sizeOf = ({ lines }) => lines.length;
const contentOf = ({ language, lines }) => `${language.name}\0${lines.join("\n")}`;
const placeOf = ({ language, file }) => `${language.name}\0${file}`;
const bySizeDescending = (a, b) => sizeOf(b) - sizeOf(a);

function countWordLines({ lines }) {
  const counts = new Map();
  for (const line of lines.filter((text) => WORDLIKE_RE.test(text))) {
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return counts;
}

const sum = (counts) => counts.values().reduce((total, count) => total + count, 0);

function createMatching(headPrograms, basePrograms) {
  const baseByHead = new Map();
  const freeBases = new Set(basePrograms);
  const pair = (head, base) => {
    baseByHead.set(head, base);
    freeBases.delete(base);
  };
  const listUnmatched = () => headPrograms.filter((head) => !baseByHead.has(head));
  return { baseByHead, freeBases, pair, listUnmatched };
}

function pairByKey({ pair, listUnmatched }, bases, keyOf) {
  const basesByKey = Map.groupBy([...bases].sort(bySizeDescending), keyOf);
  for (const head of listUnmatched().sort(bySizeDescending)) {
    const base = basesByKey.get(keyOf(head))?.shift();
    if (base) pair(head, base);
  }
}

function indexLines(bases) {
  const index = new Map();
  for (const base of bases) {
    for (const [line, count] of countWordLines(base)) {
      const key = `${base.language.name}\0${line}`;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push({ base, count });
    }
  }
  return index;
}

function listSimilar(head, index) {
  const counts = countWordLines(head);
  const sharedByBase = new Map();
  for (const [line, count] of counts) {
    for (const { base, count: available } of index.get(`${head.language.name}\0${line}`) ?? []) {
      sharedByBase.set(base, (sharedByBase.get(base) ?? 0) + Math.min(count, available));
    }
  }
  const minShared = Math.max(sum(counts) * MIN_SHARED_PART, 1);
  return [...sharedByBase]
    .filter(([, shared]) => shared >= minShared)
    .map(([base, shared]) => ({ head, base, shared }));
}

function pairBySharedLines({ baseByHead, freeBases, pair, listUnmatched }) {
  const index = indexLines(freeBases);
  const candidates = listUnmatched().flatMap((head) => listSimilar(head, index));
  for (const { head, base } of candidates.sort((a, b) => b.shared - a.shared)) {
    if (!baseByHead.has(head) && freeBases.has(base)) pair(head, base);
  }
}

function takeLines(available, counts) {
  let taken = 0;
  for (const [line, count] of counts) {
    const left = available.get(line) ?? 0;
    taken += Math.min(left, count);
    available.set(line, Math.max(left - count, 0));
  }
  return taken;
}

function pairCutPrograms({ baseByHead, pair, listUnmatched }, maxLines) {
  const heads = listUnmatched().filter((head) => sizeOf(head) > maxLines);
  if (heads.length === 0) return;
  const index = indexLines(new Set(baseByHead.values()));
  const unusedLines = new Map();
  for (const [head, base] of baseByHead) {
    const unused = countWordLines(base);
    takeLines(unused, countWordLines(head));
    unusedLines.set(base, unused);
  }
  for (const head of heads.sort(bySizeDescending)) {
    const counts = countWordLines(head);
    const isPartOf = ({ base }) => {
      const taken = takeLines(new Map(unusedLines.get(base)), counts);
      const added = sum(counts) - taken;
      return sizeOf(head) <= sizeOf(base) && taken >= added && added <= maxLines;
    };
    const cut = listSimilar(head, index)
      .sort((a, b) => b.shared - a.shared)
      .find(isPartOf);
    if (!cut) continue;
    takeLines(unusedLines.get(cut.base), counts);
    pair(head, cut.base);
  }
}

export function matchPrograms({ headPrograms, basePrograms, maxLines }) {
  const matching = createMatching(headPrograms, basePrograms);
  const { freeBases } = matching;
  pairByKey(matching, freeBases, (program) => `${contentOf(program)}\0${program.file}`);
  pairByKey(matching, freeBases, contentOf);
  pairBySharedLines(matching);
  pairCutPrograms(matching, maxLines);
  const longBases = [...freeBases].filter((base) => sizeOf(base) > maxLines);
  pairByKey(matching, longBases, placeOf);
  return matching.baseByHead;
}
