export const GENERATED_HEADER = {
  limit: Number.POSITIVE_INFINITY,
  source: "generated-file header",
};

const MOVE_A_PART =
  "move one cohesive part (a responsibility, test group, document section or data group) into its own new file named for what it holds";

export const GUIDANCE = [
  "How to split. Code: one responsibility, with its tests, into a module the original imports. Tests: one behavior's group into its own test file. Documents: one section into its own page, linked from the original. Data and configuration: one key or area into its own file, read through an include, import or folder.",
  "Not a fix: joining or shortening lines, deleting blank lines or tests, parts named by number (name-2), moving text to an excluded path, adding a generated-file header, raising a limit, or adding an exclusion, override or ratchet entry.",
  "No clean split? Stop and ask the repository owner.",
];

export function countLines(text) {
  if (text.length === 0) {
    return 0;
  }
  const normalized = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
  return normalized.length === 0 ? 0 : normalized.split("\n").length;
}

function describeGrowth(lines, baseLines) {
  if (baseLines === undefined) {
    return `${lines} lines`;
  }
  return baseLines === null
    ? `new file with ${lines} lines`
    : `grew from ${baseLines} to ${lines} lines`;
}

function exceeded({ file, lines, baseLines, cap }) {
  const wasOver = typeof baseLines === "number" && baseLines > cap.limit;
  const target = wasOver ? `; ${baseLines} lines or fewer passes` : "";
  return {
    rule: wasOver ? "max-file-lines-grew" : "max-file-lines-exceeded",
    file,
    line: cap.limit + 1,
    actual: lines,
    limit: cap.limit,
    source: cap.source,
    message: `${describeGrowth(lines, baseLines)}, cap ${cap.limit} (${cap.source}). Fix: ${MOVE_A_PART}${target}.`,
  };
}

function describeLoosening(cap, configRel) {
  if (cap === GENERATED_HEADER) {
    return "adds a generated-file header to it";
  }
  return cap.limit === Number.POSITIVE_INFINITY
    ? `excludes it with ${cap.source}`
    : `raises its cap to ${cap.limit} (${cap.source}) in ${configRel}`;
}

function loosened({ file, lines, cap, baseCap, configRel }) {
  return {
    rule: "max-file-lines-loosened",
    file,
    line: baseCap.limit + 1,
    actual: lines,
    limit: baseCap.limit,
    source: baseCap.source,
    message: `${lines} lines, cap ${baseCap.limit} (${baseCap.source}), and this change ${describeLoosening(cap, configRel)}. Fix: undo that; if the file then still fails, ${MOVE_A_PART}.`,
  };
}

export function judgeFile({ file, text, rules, baseRules, readBaseText, configRel }) {
  const lines = countLines(text);
  const cap = rules.capOf(file, text);
  if (lines <= Math.min(cap.limit, baseRules.capFor(file).limit)) {
    return null;
  }
  const baseText = readBaseText();
  if (lines <= cap.limit) {
    const baseCap = typeof baseText === "string" ? baseRules.capOf(file, baseText) : cap;
    return lines > baseCap.limit ? loosened({ file, lines, cap, baseCap, configRel }) : null;
  }
  const baseLines = typeof baseText === "string" ? countLines(baseText) : baseText;
  const staysOver = typeof baseLines === "number" && baseLines > cap.limit && lines <= baseLines;
  return staysOver ? null : exceeded({ file, lines, baseLines, cap });
}
