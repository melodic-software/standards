import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { stripYamlCommentsFromLines, unwrapYamlScalarQuotes } from "./if-format-packing.mjs";

const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/u;
const ACTION_FILE_RE = /^\.github\/actions\/.+\/action\.ya?ml$/u;
const IF_LINE_RE = /^([ \t]*(?:-[ \t]+)?)(["']?)if\2[ \t]*:([^\r\n]*)$/u;
const BLOCK_SCALAR_INDICATOR_RE = /^(?:[&!]\S*\s+)*[|>](?:[1-9][-+]?|[-+]?[1-9]?)?\s*(?:#.*)?$/u;
const LOGICAL_OP_RE = /&&|\|\|/gu;
const NOT_CANCELLED_CONJUNCT_RE = /!cancelled\(\)\s*&&|&&\s*!cancelled\(\)/gu;
const NEGATED_CHAIN_RE = /!(?!=)[^&|]+(?:&&|\|\|)\s*!(?!=)/u;

function normalizePath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function isWorkflowOrAction(filePath) {
  return WORKFLOW_FILE_RE.test(filePath) || ACTION_FILE_RE.test(filePath);
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

function stripSingleQuotedStrings(expression) {
  return expression.replace(/'(?:''|[^'])*'/gu, "''");
}

function stripExpressionWrapper(expression) {
  const trimmed = expression.trim();
  if (trimmed.startsWith("${{") && trimmed.endsWith("}}")) {
    return trimmed.slice(3, -2).trim();
  }
  return trimmed;
}

function findMatchingParen(text, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    const ch = text[index];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function hasNegatedGroupWithLogicalOp(cleaned) {
  for (let index = 0; index < cleaned.length; index += 1) {
    if (cleaned[index] !== "!" || cleaned[index + 1] === "=") continue;
    let cursor = index + 1;
    while (cursor < cleaned.length && /\s/u.test(cleaned[cursor])) cursor += 1;
    if (cleaned[cursor] !== "(") continue;
    const closeIndex = findMatchingParen(cleaned, cursor);
    if (closeIndex < 0) continue;
    const inner = cleaned.slice(cursor + 1, closeIndex);
    if (inner.search(LOGICAL_OP_RE) >= 0) return true;
  }
  return false;
}

function bareExpression(value, isBlockScalar) {
  return stripExpressionWrapper(isBlockScalar ? value : unwrapYamlScalarQuotes(value));
}

export function hasNegatedCompoundCondition(expression, { isBlockScalar = false } = {}) {
  const cleaned = stripSingleQuotedStrings(bareExpression(expression, isBlockScalar));
  if (!cleaned.includes("!")) return false;
  if (hasNegatedGroupWithLogicalOp(cleaned)) return true;
  return NEGATED_CHAIN_RE.test(cleaned.replace(NOT_CANCELLED_CONJUNCT_RE, ""));
}

function collectIfValue(lines, index, keyIndent, tail) {
  const isBlockScalar = BLOCK_SCALAR_INDICATOR_RE.test(tail);
  const blockLines = [];
  let cursor = index + 1;
  while (cursor < lines.length) {
    const raw = lines[cursor] ?? "";
    if (raw.trim().length === 0) {
      cursor += 1;
      continue;
    }
    if (indentOf(raw) <= keyIndent) break;
    blockLines.push(raw.trim());
    cursor += 1;
  }
  if (isBlockScalar) {
    return { value: blockLines.join(" "), isBlockScalar: true, nextIndex: cursor };
  }
  const rawLines = tail.length > 0 ? [tail, ...blockLines] : blockLines;
  const nextIndex = blockLines.length > 0 ? cursor : index + 1;
  return {
    value: stripYamlCommentsFromLines(rawLines).join(" ").trim(),
    isBlockScalar: false,
    nextIndex,
  };
}

function blockScalarIndent(line) {
  const indent = indentOf(line);
  let keyIndent = indent;
  let rest = line.slice(indent);
  if (rest.length === 0 || rest.startsWith("#")) return null;
  let hadSeq = false;
  while (true) {
    const seqMatch = /^-\s+/u.exec(rest);
    if (!seqMatch) break;
    hadSeq = true;
    keyIndent += seqMatch[0].length;
    rest = rest.slice(seqMatch[0].length);
  }
  if (hadSeq && BLOCK_SCALAR_INDICATOR_RE.test(rest.trim())) return indent;
  const colonIndex = rest.indexOf(":");
  if (colonIndex <= 0) return null;
  return BLOCK_SCALAR_INDICATOR_RE.test(rest.slice(colonIndex + 1).trim()) ? keyIndent : null;
}

function inspectIfDirective({ normalized, lines, index, ifMatch, severity, findings }) {
  const { value, isBlockScalar, nextIndex } = collectIfValue(
    lines,
    index,
    ifMatch[1]?.length ?? 0,
    (ifMatch[3] ?? "").trim(),
  );
  if (hasNegatedCompoundCondition(value, { isBlockScalar })) {
    const expression = bareExpression(value, isBlockScalar);
    findings.push({
      rule: "ban-negated-compound-if",
      severity,
      file: normalized,
      line: index + 1,
      actual: stripSingleQuotedStrings(expression).match(LOGICAL_OP_RE).length,
      limit: 0,
      expression,
      name: "if",
      message:
        "if: expression negates a compound condition. Fix: compare each value with what must be true (a == 'x' && b == 'y'), or decide in a script step or gate job and read its one affirmative output here. Not a fix: rewriting !(a || b) as !a && !b, double-negating with != 'false' or hiding conditions in format().",
    });
  }
  return nextIndex - 1;
}

function scanFileForNegatedCompoundIf(normalized, lines, severity, findings) {
  let blockIndent = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    if (blockIndent >= 0 && indentOf(line) > blockIndent) continue;
    blockIndent = -1;
    const ifMatch = IF_LINE_RE.exec(line);
    if (ifMatch) {
      index = inspectIfDirective({ normalized, lines, index, ifMatch, severity, findings });
      continue;
    }
    blockIndent = blockScalarIndent(line) ?? -1;
  }
}

export function evaluateNegatedCompoundIf(files, mode = DEFAULT_RATCHETS.banNegatedCompoundIf) {
  if (!mode || mode === "off") return [];
  const severity = mode === "warn" ? "warning" : "error";
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowOrAction(normalized)) continue;
    scanFileForNegatedCompoundIf(normalized, file.content.split(/\r?\n/u), severity, findings);
  }
  return findings;
}
