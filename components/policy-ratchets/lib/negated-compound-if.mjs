import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { unwrapYamlScalarQuotes } from "./if-format-packing.mjs";
import { readIfConditions, resolveSeverity, scanWorkflowsAndActions } from "./workflow-yaml.mjs";

const LOGICAL_OP_RE = /&&|\|\|/gu;
const NOT_CANCELLED_CONJUNCT_RE = /!cancelled\(\)\s*&&|&&\s*!cancelled\(\)/gu;
const NEGATED_CHAIN_RE = /!(?!=)[^&|]+(?:&&|\|\|)\s*!(?!=)/u;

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

function scanFileForNegatedCompoundIf(normalized, lines, severity, findings) {
  for (const { value, isBlockScalar, line } of readIfConditions(lines)) {
    if (!hasNegatedCompoundCondition(value, { isBlockScalar })) continue;
    const expression = bareExpression(value, isBlockScalar);
    findings.push({
      rule: "ban-negated-compound-if",
      severity,
      file: normalized,
      line,
      actual: stripSingleQuotedStrings(expression).match(LOGICAL_OP_RE).length,
      limit: 0,
      expression,
      name: "if",
      message:
        "if: expression negates a compound condition. Fix: compare each value with what must be true (a == 'x' && b == 'y'), or decide in a script step or gate job and read its one affirmative output here. Not a fix: rewriting !(a || b) as !a && !b, double-negating with != 'false' or hiding conditions in format().",
    });
  }
}

export function evaluateNegatedCompoundIf(files, mode = DEFAULT_RATCHETS.banNegatedCompoundIf) {
  if (!mode || mode === "off") return [];
  const severity = resolveSeverity(mode);
  return scanWorkflowsAndActions(files, (normalized, lines, findings) =>
    scanFileForNegatedCompoundIf(normalized, lines, severity, findings),
  );
}
