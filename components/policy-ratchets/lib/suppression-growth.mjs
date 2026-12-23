import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { scanConfigSuppressions } from "./suppression-configs.mjs";
import { SUPPRESSION_CATEGORIES, scanInlineSuppressions } from "./suppression-scanner.mjs";

const CATEGORY_LIST = Object.entries(SUPPRESSION_CATEGORIES)
  .map(([name, meaning]) => `${name} (${meaning})`)
  .join(", ");
const BIOME_JSON_RE = /(?:^|\/)\.?biome\.json$/u;

function readUnexplained(files) {
  return files.flatMap(({ path: file, content }) => {
    const rawLines = content.split(/\r?\n/u);
    return [...scanInlineSuppressions(file, content), ...scanConfigSuppressions(file, content)]
      .filter(({ isExplained }) => !isExplained)
      .map((suppression) => ({
        ...suppression,
        file,
        text: rawLines[suppression.line - 1].trim(),
      }));
  });
}

function takeUnmatched(items, baseItems, identify) {
  const available = Map.groupBy(baseItems, identify);
  const unmatched = items.filter((item) => !available.get(identify(item))?.pop());
  return { unmatched, remainingBase: [...available.values()].flat() };
}

function findNewItems(headItems, baseItems) {
  const inPlace = takeUnmatched(headItems, baseItems, ({ file, text }) => `${file}\0${text}`);
  const { unmatched } = takeUnmatched(inPlace.unmatched, inPlace.remainingBase, ({ text }) => text);
  return new Set(unmatched);
}

function pickGrowth(headItems, baseItems) {
  const newItems = findNewItems(headItems, baseItems);
  const headByFile = Map.groupBy(headItems, ({ file }) => file);
  const baseByFile = Map.groupBy(baseItems, ({ file }) => file);
  const hasGrown = ({ file }) => headByFile.get(file).length > (baseByFile.get(file)?.length ?? 0);
  const likelihood = (item) => (newItems.has(item) ? 2 : 0) + (hasGrown(item) ? 1 : 0);
  return headItems
    .toSorted((a, b) => likelihood(b) - likelihood(a))
    .slice(0, headItems.length - baseItems.length);
}

function describeTarget({ rule, mustNameRule }) {
  if (rule) return ` of ${rule}`;
  return mustNameRule ? " of every rule" : "";
}

function describeRemedy({ file, mustNameRule }) {
  const nameRule = mustNameRule
    ? "name the exact rule, since a suppression of every rule stays blocked, and "
    : "";
  const commentHome = BIOME_JSON_RE.test(file)
    ? " (rename biome.json to biome.jsonc first: only that file can hold comments)"
    : "";
  return `Fix: correct the code until the check passes without this suppression, then delete the suppression. Only when a category applies, ${nameRule}write "<category>: <why>" on the same line or in the comment directly above it${commentHome}. The categories are ${CATEGORY_LIST}. Not a fix: a wider ignore or exclude, an entry in a config file instead, a lower severity, or a reason that is not true.`;
}

export function evaluateSuppressionGrowth(changes, mode = DEFAULT_RATCHETS.noSuppressionGrowth) {
  if (!changes || mode === "off") return [];
  const severity = mode === "warn" ? "warning" : "error";
  const ruleOf = ({ tool, rule }) => `${tool}\0${rule}`;
  const baseByRule = Map.groupBy(readUnexplained(changes.baseFiles), ruleOf);
  const headByRule = Map.groupBy(readUnexplained(changes.files), ruleOf);
  return [...headByRule].flatMap(([key, headItems]) => {
    const baseItems = baseByRule.get(key) ?? [];
    if (headItems.length <= baseItems.length) return [];
    return pickGrowth(headItems, baseItems).map((item) => ({
      rule: "no-suppression-growth",
      severity,
      file: item.file,
      line: item.line,
      actual: 1,
      message: `new ${item.tool} suppression${describeTarget(item)} without a category and a reason: the changed files hold ${String(headItems.length)}, up from ${String(baseItems.length)} at the merge base. ${describeRemedy(item)}`,
    }));
  });
}
