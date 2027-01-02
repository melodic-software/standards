import path from "node:path";

import { SUPPRESSION_CATEGORIES } from "../../literal-ban-policy/lib/exceptions.mjs";
import { isWorkflowOrAction } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { scanConfigSuppressions } from "./suppression-configs.mjs";
import { GENERATED_HEADER, REASON_HOMES } from "./suppression-directives.mjs";
import { findUnmatched } from "./suppression-matching.mjs";
import { LITERAL_BAN_MARKER, scanInlineSuppressions } from "./suppression-scanner.mjs";
import { resolveSeverity } from "./workflow-yaml.mjs";

export const SUPPRESSION_GROWTH_RULE = "no-suppression-growth";
const CATEGORY_LIST = Object.entries(SUPPRESSION_CATEGORIES)
  .map(([name, meaning]) => `${name} (${meaning})`)
  .join(", ");
const GO_GENERATE_RE = /^\/\/go:generate\s+(?<command>.*)$/gmu;
const TOOLS_WITHOUT_PLACE_ENTRIES = new Set(["biome"]);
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

const lineOf = ({ scope, text, guardedLine }) =>
  scope || !guardedLine ? text : `${text}\0${guardedLine}`;
const targetOf = ({ rule, scope }) => `${rule}\0${scope}`;

const placeOf = (item) => `${item.file}\0${lineOf(item)}`;

function pickGrowth(headItems, baseItems, identifyMoved = lineOf) {
  const lines = new Set(baseItems.map(lineOf));
  const linesInPlace = new Set(baseItems.map(placeOf));
  const novelty = (item) =>
    (item.addedFinding ? 4 : 0) +
    (lines.has(lineOf(item)) ? 0 : 2) +
    (linesInPlace.has(placeOf(item)) ? 0 : 1);
  const oldestFirst = headItems.toSorted((a, b) => novelty(a) - novelty(b));
  return findUnmatched(oldestFirst, baseItems, [({ file }) => file, identifyMoved]);
}

function pickUnexplainedGrowth(headItems, baseItems) {
  const ruleOf = ({ tool, rule }) => `${tool}\0${rule}`;
  const isUnexplained = ({ isExplained }) => !isExplained;
  const baseByRule = Map.groupBy(baseItems.filter(isUnexplained), ruleOf);
  const headByRule = Map.groupBy(headItems.filter(isUnexplained), ruleOf);
  return [...headByRule].flatMap(([key, items]) => pickGrowth(items, baseByRule.get(key) ?? []));
}

function pickBorrowedReasons(headItems, baseItems) {
  const byReason = (items) =>
    Map.groupBy(
      items.filter(({ reason }) => reason),
      ({ tool, reason }) => `${tool}\0${reason.text}`,
    );
  const countReasons = (items) =>
    new Set(items.map(({ file, reason }) => `${file}\0${String(reason.line)}`)).size;
  const baseByReason = byReason(baseItems);
  return [...byReason(headItems)].flatMap(([key, items]) => {
    const baseGroup = baseByReason.get(key);
    if (!baseGroup || countReasons(items) > countReasons(baseGroup)) return [];
    const baseByTarget = Map.groupBy(baseGroup, targetOf);
    return [...Map.groupBy(items, targetOf)]
      .flatMap(([target, targetItems]) =>
        pickGrowth(targetItems, baseByTarget.get(target) ?? [], targetOf),
      )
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
    pickGrowth(items, baseGroups.get(key) ?? [], targetOf),
  );
}

function describeTarget({ rule, scope, mustNameRule }) {
  const everyRule = mustNameRule ? " of every rule" : "";
  return `${rule ? ` of ${rule}` : everyRule}${scope ? ` for ${scope}` : ""}`;
}

function describeProblem(item) {
  const subject = `new ${item.tool} suppression${describeTarget(item)}`;
  if (item.isBorrowed) return `${subject} under a reason that was written for other entries.`;
  return `${subject} without a category and a reason. A removed suppression offsets it only in this file, or in another file where this line and the code line it guards are the same.`;
}

const needsConfigEntry = ({ file, tool, isConfig }) =>
  !isConfig && !TOOLS_WITHOUT_PLACE_ENTRIES.has(tool) && isWorkflowOrAction(file);

function describeException(item) {
  const { file, isConfig, isBorrowed, reasonHome, needsLink } = item;
  if (needsConfigEntry(item)) {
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
    item.isConfig || needsConfigEntry(item) ? "" : " an entry in a config file instead,";
  return `Fix: correct the code until the check passes without this suppression, then delete the suppression. Only when a category applies, ${nameRule}${describeException(item)}. The categories are ${CATEGORY_LIST}. Not a fix: a wider ignore or exclude,${configMove} a lower severity, text left in angle brackets, or a reason that is not true.`;
}

function describeFinding(item) {
  return `${describeProblem(item)} ${describeRemedy(item)}`;
}

function identify(item) {
  return { target: `${item.tool}${describeTarget(item)}`, isBorrowed: Boolean(item.isBorrowed) };
}

function readCounted(files, fixtureFiles = [], repositoryFiles = []) {
  const isMarker = ({ tool }) => tool === LITERAL_BAN_MARKER;
  return [
    ...readSuppressions(files, repositoryFiles),
    ...readSuppressions(fixtureFiles, []).filter(isMarker),
  ];
}

export function evaluateSuppressionGrowth(
  changes,
  mode = DEFAULT_RATCHETS.noSuppressionGrowth,
  { repositoryFiles = [], baseRepositoryFiles = [] } = {},
) {
  if (!changes || mode === "off") return [];
  const severity = resolveSeverity(mode);
  const { files, baseFiles, fixtureFiles, baseFixtureFiles } = changes;
  const baseItems = readCounted(baseFiles, baseFixtureFiles, baseRepositoryFiles);
  const headItems = readCounted(files, fixtureFiles, repositoryFiles);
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

export function keepSuppressionsNewTo(
  { files, baseFiles, fixtureFiles, baseFixtureFiles },
  findings,
) {
  const locate = ({ file, line, suppression }) =>
    [file, line, suppression.target, suppression.isBorrowed].join("\0");
  const findingByPlace = new Map(findings.map((finding) => [locate(finding), finding]));
  const baseItems = readCounted(baseFiles, baseFixtureFiles);
  const headItems = readCounted(files, fixtureFiles);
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
