import { BINARY, countLines, UNLIMITED } from "./file-content.mjs";

export const GENERATED_HEADER = {
  limit: UNLIMITED,
  source: "generated-file header",
};

const MOVE_A_PART =
  "move one cohesive part (a responsibility, test group, document section or data group) into its own new file named for what it holds";

const UNTRACKED_FIX =
  " If you do not mean to commit this untracked file, delete it or add it to .gitignore.";

export const GUIDANCE = [
  "How to split. Code: one responsibility, with its tests, into a module the original imports. Tests: one behavior's group into its own test file. Documents: one section into its own page, linked from the original. Data and configuration: one key or area into its own file, read through an include, import or folder. Generated file: make its generator write several smaller files, for example one for each part of a split source, then run it again; do not edit its output.",
  "Not a fix: joining or shortening lines, deleting blank lines or tests, parts named by number (name-2), moving the file to an excluded path, adding a generated-file header, raising a limit, or adding an exclusion, override or ratchet entry.",
  "No clean split, a generator that can write only one file, or a captured file that nobody edits by hand? Stop and ask the repository owner. Only components/max-file-lines/policy.json in melodic-software/standards may exclude a file.",
];

function describeGrowth(lines, baseLines) {
  if (typeof baseLines === "number") {
    return `grew from ${baseLines} to ${lines} lines`;
  }
  return baseLines === null ? `new file with ${lines} lines` : `${lines} lines`;
}

function exceeded({ file, lines, baseLines, cap, isUntracked }) {
  const wasOver = typeof baseLines === "number" && baseLines > cap.limit;
  const target = wasOver ? `; ${baseLines} lines or fewer passes` : "";
  const isNewUntracked = isUntracked && baseLines === null;
  return {
    rule: wasOver ? "max-file-lines-grew" : "max-file-lines-exceeded",
    file,
    line: cap.limit + 1,
    actual: lines,
    limit: cap.limit,
    source: cap.source,
    message: `${describeGrowth(lines, baseLines)}, cap ${cap.limit} (${cap.source}). Fix: ${MOVE_A_PART}${target}.${isNewUntracked ? UNTRACKED_FIX : ""}`,
  };
}

function describeLoosening({ file, baseFile, cap, configRel }) {
  if (cap === GENERATED_HEADER) {
    return "adds a generated-file header to it";
  }
  return cap.limit === UNLIMITED
    ? `moves it from ${baseFile} to ${file}, which matches ${cap.source}`
    : `raises its cap to ${cap.limit} (${cap.source}) in ${configRel}`;
}

function loosened({ file, lines, baseCap, loosening }) {
  return {
    rule: "max-file-lines-loosened",
    file,
    line: baseCap.limit + 1,
    actual: lines,
    limit: baseCap.limit,
    source: baseCap.source,
    message: `${lines} lines, cap ${baseCap.limit} (${baseCap.source}), and this change ${loosening}. Fix: undo that; if the file then still fails, ${MOVE_A_PART}.`,
  };
}

export function judgeAddedExclusion({ glob, configText, configRel }) {
  const line = configText.split("\n").findIndex((text) => text.includes(JSON.stringify(glob))) + 1;
  return {
    rule: "max-file-lines-exclusion",
    file: configRel,
    line: Math.max(line, 1),
    message: `this change adds the exclusion "${glob}", which has no effect. Fix: remove it; if a file then fails, ${MOVE_A_PART}.`,
  };
}

function judgeBinary({ file, baseFile, baseRules, readBaseContent }) {
  const baseText = readBaseContent();
  if (typeof baseText !== "string") {
    return null;
  }
  const lines = countLines(baseText);
  const baseCap = baseRules.capOf(baseFile, baseText);
  const loosening = "adds a NUL byte near its start, so that it reads as binary";
  return lines > baseCap.limit ? loosened({ file, lines, baseCap, loosening }) : null;
}

export function judgeFile(change) {
  const { file, content, rules, baseRules, readBaseContent, configRel, isUntracked } = change;
  if (content === BINARY) {
    return judgeBinary(change);
  }
  const lines = countLines(content);
  const cap = rules.capOf(file, content);
  const baseFile = cap.limit === UNLIMITED ? change.baseFile : file;
  if (lines <= Math.min(cap.limit, baseRules.capFor(baseFile).limit)) {
    return null;
  }
  const baseContent = readBaseContent();
  const isBaseText = typeof baseContent === "string";
  if (lines <= cap.limit) {
    const baseCap = baseRules.capOf(baseFile, isBaseText ? baseContent : content);
    const loosening = describeLoosening({ file, baseFile, cap, configRel });
    return lines > baseCap.limit ? loosened({ file, lines, baseCap, loosening }) : null;
  }
  const baseLines = isBaseText ? countLines(baseContent) : baseContent;
  const staysOver = isBaseText && baseLines > cap.limit && lines <= baseLines;
  return staysOver ? null : exceeded({ file, lines, baseLines, cap, isUntracked });
}
