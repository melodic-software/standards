import path from "node:path";

import { SUPPRESSION_CATEGORIES } from "../../literal-ban-policy/lib/exceptions.mjs";
import { isWorkflowOrAction } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { scanConfigSuppressions } from "./suppression-configs.mjs";
import { GENERATED_HEADER, REASON_HOMES } from "./suppression-directives.mjs";
import { scanInlineSuppressions } from "./suppression-scanner.mjs";

export const SUPPRESSION_GROWTH_RULE = "no-suppression-growth";
const CATEGORY_LIST = Object.entries(SUPPRESSION_CATEGORIES)
  .map(([name, meaning]) => `${name} (${meaning})`)
  .join(", ");
const GO_GENERATE_RE = /^\/\/go:generate\s+(?<command>.*)$/gmu;
const BIOME_JSON_RE = /(?:^|\/)\.?biome\.json$/u;

function isWrittenByGoGenerate(file, repositoryFiles) {
  return repositoryFiles.some(({ path: other, content }) => {
    if (other === file || !other.endsWith(".go")) return false;
    const folder = path.posix.dirname(other);
    const commands = [...content.matchAll(GO_GENERATE_RE)].map(({ groups }) => groups.command);
    if (path.posix.dirname(file) === folder) return commands.length > 0;
    return commands
      .flatMap((command) => command.split(/[\s=,"'`]+/u))
      .some((word) => path.posix.join(folder, word) === file);
  });
}

function readSuppressions(files, repositoryFiles) {
  const isOnlyStagedKnown = repositoryFiles.length === 0;
  return files.flatMap(({ path: file, basePath = file, content }) => {
    const rawLines = content.split(/\r?\n/u);
    return [...scanInlineSuppressions(file, content), ...scanConfigSuppressions(file, content)]
      .filter(
        ({ tool }) =>
          tool !== GENERATED_HEADER ||
          !(isOnlyStagedKnown || isWrittenByGoGenerate(basePath, repositoryFiles)),
      )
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

function pickGrowth(headItems, baseItems, credit = 0) {
  const allowed = baseItems.length + credit;
  if (headItems.length <= allowed) return [];
  const newItems = findNewItems(headItems, baseItems);
  const headByFile = Map.groupBy(headItems, ({ file }) => file);
  const baseByFile = Map.groupBy(baseItems, ({ file }) => file);
  const hasGrown = ({ file }) => headByFile.get(file).length > (baseByFile.get(file)?.length ?? 0);
  const likelihood = (item) =>
    (item.addedFinding ? 4 : 0) + (newItems.has(item) ? 2 : 0) + (hasGrown(item) ? 1 : 0);
  return headItems
    .toSorted((a, b) => likelihood(b) - likelihood(a))
    .slice(0, headItems.length - allowed)
    .map((item) => ({ ...item, headCount: headItems.length, baseCount: allowed }));
}

function pickGrowthByScope(headItems, baseItems) {
  const headByScope = Map.groupBy(headItems, ({ scope }) => scope);
  const baseByScope = Map.groupBy(baseItems, ({ scope }) => scope);
  const wideScopes = [...new Set([...headByScope.keys(), ...baseByScope.keys()])].filter(Boolean);
  const sidesOf = (scope) => [headByScope.get(scope) ?? [], baseByScope.get(scope) ?? []];
  const droppedWide = wideScopes.map((scope) => {
    const [head, base] = sidesOf(scope);
    return Math.max(base.length - head.length, 0);
  });
  return [
    ...wideScopes.flatMap((scope) => pickGrowth(...sidesOf(scope))),
    ...pickGrowth(
      ...sidesOf(""),
      droppedWide.reduce((sum, count) => sum + count, 0),
    ),
  ];
}

function pickUnexplainedGrowth(headItems, baseItems) {
  const ruleOf = ({ tool, rule }) => `${tool}\0${rule}`;
  const isUnexplained = ({ isExplained }) => !isExplained;
  const baseByRule = Map.groupBy(baseItems.filter(isUnexplained), ruleOf);
  const headByRule = Map.groupBy(headItems.filter(isUnexplained), ruleOf);
  return [...headByRule].flatMap(([key, items]) =>
    pickGrowthByScope(items, baseByRule.get(key) ?? []),
  );
}

function pickBorrowedReasons(headItems, baseItems) {
  const byReason = (items) =>
    Map.groupBy(
      items.filter(({ reason }) => reason),
      ({ tool, reason }) => `${tool}\0${reason.text}`,
    );
  const countReasons = (items) =>
    new Set(items.map(({ file, reason }) => `${file}\0${String(reason.line)}`)).size;
  const targetOf = ({ rule, scope }) => `${rule}\0${scope}`;
  const baseByReason = byReason(baseItems);
  return [...byReason(headItems)].flatMap(([key, items]) => {
    const baseGroup = baseByReason.get(key);
    if (!baseGroup || countReasons(items) > countReasons(baseGroup)) return [];
    const baseByTarget = Map.groupBy(baseGroup, targetOf);
    return [...Map.groupBy(items, targetOf)]
      .flatMap(([target, targetItems]) => pickGrowth(targetItems, baseByTarget.get(target) ?? []))
      .map((item) => ({ ...item, isBorrowed: true }));
  });
}

function pickGrowthUnderReason(headItems, baseItems) {
  const byReasonAndTarget = (items) =>
    Map.groupBy(
      items.filter(({ reason }) => reason),
      ({ tool, rule, scope, reason }) => [tool, rule, scope, reason.text].join("\0"),
    );
  const baseGroups = byReasonAndTarget(baseItems);
  return [...byReasonAndTarget(headItems)].flatMap(([key, items]) =>
    pickGrowth(items, baseGroups.get(key) ?? []),
  );
}

function describeTarget({ rule, scope, mustNameRule }) {
  const everyRule = mustNameRule ? " of every rule" : "";
  return `${rule ? ` of ${rule}` : everyRule}${scope ? ` for ${scope}` : ""}`;
}

function describeProblem(item) {
  const subject = `new ${item.tool} suppression${describeTarget(item)}`;
  if (item.isBorrowed) return `${subject} under a reason that was written for other entries.`;
  return `${subject} without a category and a reason: the changed files hold ${String(item.headCount)}, up from ${String(item.baseCount)} at the merge base.`;
}

function describeException({ file, isConfig, isBorrowed, reasonHome, needsLink }) {
  if (!isConfig && isWorkflowOrAction(file)) {
    return 'put an entry for this one place in the config file of the tool, with "<category>: <why>: <link to the evidence>" in the comment directly above the entry';
  }
  if (!isConfig) {
    const link = needsLink ? ": <link to the evidence>" : "";
    return `write "<category>: <why>${link}" ${REASON_HOMES[reasonHome]}`;
  }
  const own = isBorrowed ? "its own " : "";
  const commentHome = BIOME_JSON_RE.test(file)
    ? " (first rename biome.json to biome.jsonc and update every reference to it: only that file can hold comments)"
    : "";
  return `write ${own}"<category>: <why>: <link to the evidence>" in the comment directly above it${commentHome}`;
}

function describeRemedy(item) {
  if (item.tool === GENERATED_HEADER) {
    return "golangci-lint reports nothing in a file with this header. Fix: delete the header and correct what golangci-lint then reports. If a program writes the file, commit its command as a //go:generate line in another Go file of the same folder, or in one elsewhere if the line holds the relative path of the output. Not a fix: another wording of the header, a //go:generate line that does not write the file, or excluding the file.";
  }
  const nameRule = item.mustNameRule
    ? "name the exact rule, since a suppression of every rule stays blocked, and "
    : "";
  const configMove =
    item.isConfig || isWorkflowOrAction(item.file) ? "" : " an entry in a config file instead,";
  return `Fix: correct the code until the check passes without this suppression, then delete the suppression. Only when a category applies, ${nameRule}${describeException(item)}. The categories are ${CATEGORY_LIST}. Not a fix: a wider ignore or exclude,${configMove} a lower severity, text left in angle brackets, or a reason that is not true.`;
}

function describeFinding(item) {
  return `${describeProblem(item)} ${describeRemedy(item)}`;
}

function identify(item) {
  return { target: `${item.tool}${describeTarget(item)}`, isBorrowed: Boolean(item.isBorrowed) };
}

export function evaluateSuppressionGrowth(
  changes,
  mode = DEFAULT_RATCHETS.noSuppressionGrowth,
  { repositoryFiles = [], baseRepositoryFiles = [] } = {},
) {
  if (!changes || mode === "off") return [];
  const severity = mode === "warn" ? "warning" : "error";
  const baseItems = readSuppressions(changes.baseFiles, baseRepositoryFiles);
  const headItems = readSuppressions(changes.files, repositoryFiles);
  return [
    ...pickUnexplainedGrowth(headItems, baseItems),
    ...pickBorrowedReasons(headItems, baseItems),
  ].map((item) => ({
    rule: SUPPRESSION_GROWTH_RULE,
    severity,
    file: item.file,
    line: item.line,
    suppression: identify(item),
    actual: 1,
    message: describeFinding(item),
  }));
}

export function keepSuppressionsNewTo({ files, baseFiles }, findings) {
  const locate = ({ file, line, suppression }) =>
    [file, line, suppression.target, suppression.isBorrowed].join("\0");
  const findingByPlace = new Map(findings.map((finding) => [locate(finding), finding]));
  const baseItems = readSuppressions(baseFiles, []);
  const headItems = readSuppressions(files, []);
  const attachFindings = (isBorrowed) =>
    headItems.map((item) => {
      const suppression = identify({ ...item, isBorrowed });
      const addedFinding = findingByPlace.get(locate({ ...item, suppression }));
      return { ...item, isBorrowed, addedFinding };
    });
  return [
    ...pickUnexplainedGrowth(attachFindings(false), baseItems),
    ...pickGrowthUnderReason(attachFindings(true), baseItems),
  ]
    .filter(({ addedFinding }) => addedFinding)
    .map((item) => ({ ...item.addedFinding, message: describeFinding(item) }));
}
