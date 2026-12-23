import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { matchPrograms, sizeOf } from "./embedded-program-matching.mjs";
import { readPrograms } from "./embedded-program-reader.mjs";

const keyOf = ({ file }, { start }) => `${file}\0${String(start)}`;
const listParts = (programs) =>
  programs.flatMap((program) => program.parts.map((part) => ({ part, key: keyOf(program, part) })));
const measure = (parts) => parts.reduce((total, part) => total + sizeOf(part), 0);
const listLongestFirst = (texts) => [...texts].sort((a, b) => sizeOf(b) - sizeOf(a));

function measureText(programs) {
  const partByKey = new Map(listParts(programs).map(({ key, part }) => [key, part]));
  return measure([...partByKey.values()]);
}

function groupBySharedText(programs) {
  const groupByPart = new Map();
  for (const program of programs) {
    const linked = program.parts.flatMap((part) => groupByPart.get(keyOf(program, part)) ?? []);
    const group = [...new Set([program, ...linked])];
    for (const { key } of listParts(group)) groupByPart.set(key, group);
  }
  return (program) => groupByPart.get(keyOf(program, program.parts[0]));
}

function findUnsharedParts(programs) {
  const usesByPart = Map.groupBy(listParts(programs), ({ key }) => key);
  return (program) =>
    program.parts.filter((part) => usesByPart.get(keyOf(program, part)).length === 1);
}

function findNewestPart(parts, base) {
  const oldLines = new Set(base?.lines);
  const countNew = ({ lines }) => lines.filter((line) => !oldLines.has(line)).length;
  return listLongestFirst(parts).reduce((a, b) => (countNew(b) > countNew(a) ? b : a));
}

function findGrownPrograms({ headPrograms, basePrograms, maxLines }) {
  const baseByHead = matchPrograms({ headPrograms, basePrograms, maxLines });
  const groupOf = groupBySharedText(headPrograms);
  const unsharedPartsOf = findUnsharedParts(basePrograms);
  const hasNoMoreText = (head) => {
    const group = groupOf(head);
    const bases = new Set(group.map((program) => baseByHead.get(program)).filter(Boolean));
    return measureText(group) <= measureText([...bases]);
  };
  const isOld = (head) => sizeOf(head) <= sizeOf(baseByHead.get(head)) || hasNoMoreText(head);

  const chargedKeys = new Set();
  const takeParts = (program) => {
    const parts = program.parts.filter((part) => !chargedKeys.has(keyOf(program, part)));
    for (const part of parts) chargedKeys.add(keyOf(program, part));
    return parts;
  };
  const heads = listLongestFirst(headPrograms);
  const isMatched = (head) => baseByHead.has(head);
  heads.filter((head) => isMatched(head) && isOld(head)).forEach(takeParts);
  const longHeads = heads.filter((head) => sizeOf(head) > maxLines);
  const grown = longHeads.filter((head) => isMatched(head) && !isOld(head));
  const created = longHeads.filter((head) => !isMatched(head));
  return [...grown, ...created].flatMap((program) => {
    const base = baseByHead.get(program);
    const parts = takeParts(program);
    if (measure(parts) <= (base ? measure(unsharedPartsOf(base)) : maxLines)) return [];
    return [{ program, base, line: findNewestPart(parts, base).line }];
  });
}

function describeProblem({ language, lines }, base, maxLines) {
  const size = `${String(lines.length)} non-empty lines (max ${String(maxLines)})`;
  if (!base) return `this shell script embeds a new ${language.name} program of ${size}.`;
  return `the embedded ${language.name} program grew from ${String(sizeOf(base))} to ${size}.`;
}

function describeRemedy({ run }) {
  return `Fix: move the whole program to its own file beside this script and run it from there (${run}), so that its linter and the comment lint read it. Not a fix: longer lines, the program in several quoted parts or in a variable, a file that the script writes at run time, or a higher maxEmbeddedProgramLines.`;
}

export function evaluateEmbeddedPrograms(
  changes,
  maxLines = DEFAULT_RATCHETS.maxEmbeddedProgramLines,
) {
  if (!changes) return [];
  const headPrograms = changes.files.flatMap(readPrograms);
  if (!headPrograms.some((program) => sizeOf(program) > maxLines)) return [];
  const basePrograms = changes.baseFiles.flatMap(readPrograms);
  const findings = findGrownPrograms({ headPrograms, basePrograms, maxLines });
  return findings.map(({ program, base, line }) => ({
    rule: "max-embedded-program-lines",
    file: program.file,
    line,
    actual: sizeOf(program),
    message: `${describeProblem(program, base, maxLines)} ${describeRemedy(program.language)}`,
  }));
}
