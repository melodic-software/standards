import {
  isWorkflowOrAction,
  normalizePath,
} from "../../literal-ban-policy/lib/repository-paths.mjs";
import { stripYamlCommentsFromLines } from "./if-format-packing.mjs";

const MAPPING_ENTRY_RE = /^(["']?)[\w.-]+\1\s*:(?:\s|$)/u;
const NODE_PROPERTIES_RE = /^(?:[&!]\S*(?:\s+|$))+/u;
export const BLOCK_SCALAR_INDICATOR = String.raw`(?:[&!]\S*\s+)*[|>](?:[1-9][-+]?|[-+]?[1-9]?)?\s*(?:#.*)?`;
export const BLOCK_SCALAR_INDICATOR_RE = new RegExp(`^${BLOCK_SCALAR_INDICATOR}$`, "u");
const NO_VALUE = String.raw`(?:&\S+(?:\s+(?:#.*)?)?|&\S[^\s#]*#.*|#.*)?`;

export const IF_LINE_RE = /^([ \t]*(?:-[ \t]+)?)(["']?)if\2[ \t]*:([^\r\n]*)$/u;

export function parentKeyPattern(name, flags = "u") {
  return new RegExp(String.raw`^(?:-\s+)?(["']?)${name}\1\s*:\s*${NO_VALUE}$`, flags);
}

export function indentOf(line) {
  return line.length - line.trimStart().length;
}

export function resolveSeverity(mode) {
  return mode === "warn" ? "warning" : "error";
}

export function scanWorkflowsAndActions(files, scanLines) {
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowOrAction(normalized)) continue;
    scanLines(normalized, file.content.split(/\r?\n/u), findings);
  }
  return findings;
}

export function readScalar({ lines, index, keyIndent, tail }) {
  const { blockLines, nextIndex } = collectBlockScalar(lines, index + 1, keyIndent);
  const body = blockLines.filter((line) => line !== "");
  if (BLOCK_SCALAR_INDICATOR_RE.test(tail)) return { valueLines: body, nextIndex };
  const value = tail.replace(NODE_PROPERTIES_RE, "");
  if (isNonCommentLine(value)) return { valueLines: [value, ...body], nextIndex };
  const isMapping = body.length === 0 || MAPPING_ENTRY_RE.test(body[0]);
  return isMapping ? null : { valueLines: body, nextIndex };
}

export function collectBlockScalar(lines, startIndex, parentIndent) {
  const blockLines = [];
  let index = startIndex;
  while (index < lines.length) {
    const raw = lines[index] ?? "";
    if (raw.trim().length === 0) {
      blockLines.push("");
      index += 1;
      continue;
    }
    if (indentOf(raw) <= parentIndent) break;
    blockLines.push(raw.trim());
    index += 1;
  }
  return { blockLines, nextIndex: index };
}

export function isNonCommentLine(trimmed) {
  return trimmed.length > 0 && !trimmed.startsWith("#");
}

export function blockScalarIndent(line) {
  const indent = indentOf(line);
  let keyIndent = indent;
  let rest = line.slice(indent);
  if (rest.length === 0 || rest.startsWith("#")) return null;
  let hadSequenceItem = false;
  while (true) {
    const seqMatch = /^-\s+/u.exec(rest);
    if (!seqMatch) break;
    hadSequenceItem = true;
    keyIndent += seqMatch[0].length;
    rest = rest.slice(seqMatch[0].length);
  }
  if (hadSequenceItem && BLOCK_SCALAR_INDICATOR_RE.test(rest.trim())) return indent;
  const colonIndex = rest.indexOf(":");
  if (colonIndex <= 0) return null;
  const afterColon = rest.slice(colonIndex + 1).trim();
  return BLOCK_SCALAR_INDICATOR_RE.test(afterColon) ? keyIndent : null;
}

export function advanceNestedBlock(subLine, subIndent, nestedBlockIndent) {
  if (nestedBlockIndent >= 0 && subIndent > nestedBlockIndent) {
    return { skip: true, nestedBlockIndent };
  }
  const nextBlock = blockScalarIndent(subLine);
  return { skip: false, nestedBlockIndent: nextBlock === null ? -1 : nextBlock };
}

function readIfCondition(lines, index, [, lead, , rest]) {
  const tail = rest.trim();
  const isBlockScalar = BLOCK_SCALAR_INDICATOR_RE.test(tail);
  const { blockLines, nextIndex } = collectBlockScalar(lines, index + 1, lead.length);
  const valueLines = isBlockScalar
    ? blockLines.filter((line) => line !== "")
    : stripYamlCommentsFromLines([tail, ...blockLines]);
  return { value: valueLines.join(" ").trim(), isBlockScalar, nextIndex };
}

export function readIfConditions(lines) {
  const conditions = [];
  let blockIndent = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!isNonCommentLine(line.trim())) continue;
    const blockState = advanceNestedBlock(line, indentOf(line), blockIndent);
    blockIndent = blockState.nestedBlockIndent;
    if (blockState.skip) continue;
    const match = IF_LINE_RE.exec(line);
    if (!match) continue;
    const { nextIndex, ...condition } = readIfCondition(lines, index, match);
    conditions.push({ ...condition, line: index + 1 });
    index = nextIndex - 1;
  }
  return conditions;
}
