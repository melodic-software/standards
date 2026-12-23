import { stripYamlCommentsFromLines } from "./if-format-packing.mjs";
import { removeComments } from "./suppression-scanner.mjs";
import { readScalar } from "./workflow-scanners.mjs";

const ENTRY_RE = /^((?:\s|-\s)*)(["']?)([\w.-]+)\2\s*:(?:\s+((?:\S.*)?))?$/u;
const LIST_ITEM_RE = /^(\s*)-\s+((?:\S.*)?)$/u;
const NESTED_ENTRY_RE = /^(?:-\s+)*(["']?)[\w.-]+\1\s*:(?:\s|$)/u;
const BLOCK_SCALAR_RE = /^(?:[&!]\S*\s+)*[|>]/u;
const FILE_CHOICE_INPUT_RE = /^(?:paths?|filters?|sparse-checkout|.*(?:exclude|ignore).*)$/iu;
const CODE_KEYS = ["run", "uses", "steps"];
const POWERSHELL_RE = /pwsh|powershell/u;

function closeUntil(open, isClosed) {
  while (open.length > 1 && isClosed(open.at(-1))) open.pop();
}

function addNode(open, node) {
  const added = { children: [], lines: [], ...node };
  open.at(-1).children.push(added);
  open.push(added);
  return added;
}

function readValue({ lines, index, column, tail }) {
  const scalar = readScalar({ lines, index, keyIndent: column, tail });
  if (!scalar) return null;
  if (tail === "" && NESTED_ENTRY_RE.test(scalar.valueLines[0])) return null;
  if (BLOCK_SCALAR_RE.test(tail)) return scalar;
  return { ...scalar, valueLines: stripYamlCommentsFromLines(scalar.valueLines) };
}

function openListItem(open, column) {
  closeUntil(open, (node) => node.column > column || (node.column === column && node.isItem));
}

function readEntry({ open, lines, index }, [, lead, , key, tail = ""]) {
  const column = lead.length;
  if (lead.includes("-")) addNode(open, { column: lead.indexOf("-"), isItem: true });
  closeUntil(open, (node) => node.column >= column);
  const node = addNode(open, { column, key });
  const value = readValue({ lines, index, column, tail });
  if (!value) return index + 1;
  node.lines.push(...value.valueLines);
  return value.nextIndex;
}

function readTree(content) {
  const lines = content.split(/\r?\n/u);
  const root = { column: -1, children: [], lines: [] };
  const open = [root];
  let index = 0;
  while (index < lines.length) {
    const entry = ENTRY_RE.exec(lines[index]);
    const item = LIST_ITEM_RE.exec(lines[index]);
    if (item) openListItem(open, item[1].length);
    if (item && !entry) open.at(-1).lines.push(...stripYamlCommentsFromLines([item[2]]));
    index = entry ? readEntry({ open, lines, index }, entry) : index + 1;
  }
  return root;
}

function childOf(node, ...keys) {
  return keys.reduce((parent, key) => parent?.children.find((child) => child.key === key), node);
}

function linesUnder(node, isLeftOut = () => false) {
  if (!node || isLeftOut(node.key ?? "")) return [];
  return [...node.lines, ...node.children.flatMap((child) => linesUnder(child, isLeftOut))];
}

function readCode(node) {
  const code = CODE_KEYS.flatMap((key) => childOf(node, key)?.lines ?? []).join("\n");
  const isPowerShell = POWERSHELL_RE.test(childOf(node, "shell")?.lines[0] ?? "");
  return removeComments(isPowerShell ? "step.ps1" : "step.sh", code);
}

function collectSteps(node, context) {
  const directoryOf = (setting, inherited) => setting?.lines[0] ?? inherited;
  const inner = {
    directory: directoryOf(
      childOf(node, "defaults", "run", "working-directory"),
      context.directory,
    ),
    lines: [
      ...context.lines,
      ...linesUnder(childOf(node, "env")),
      ...linesUnder(childOf(node, "strategy"), (key) => key === "exclude"),
    ],
  };
  const code = readCode(node);
  const inputs = linesUnder(childOf(node, "with"), (key) => FILE_CHOICE_INPUT_RE.test(key));
  const step = {
    code,
    context: [...inner.lines, ...inputs].join("\n"),
    directory: directoryOf(
      childOf(node, "working-directory") ?? childOf(node, "root"),
      inner.directory,
    ),
  };
  const nested = node.children.flatMap((child) => collectSteps(child, inner));
  return code.trim() === "" ? nested : [step, ...nested];
}

export function readSteps(content) {
  return collectSteps(readTree(content), { directory: "", lines: [] });
}

export function readYamlList(content, key) {
  return linesUnder(childOf(readTree(content), key));
}
