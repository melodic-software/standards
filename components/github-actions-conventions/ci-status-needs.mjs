import { isMap, isScalar, isSeq } from "yaml";

import { extractExpressions, flattenSteps, lineOf } from "./workflow-guardrails.mjs";

const NEEDS_RESULT_WILDCARD = /(?<![.\w])needs\s*\.\s*\*\s*\.\s*result\b/u;
const NEEDS_TO_JSON = /(?<![.\w])toJSON\s*\(\s*needs\s*\)/iu;
const NEEDS_DOT_RESULT = /(?<![.\w])needs\s*\.\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\.\s*result\b/gu;
const NEEDS_BRACKET_RESULT = /((?<![.\w])needs\s*\[\s*)''\s*\]\s*\.\s*result\b/gu;
const VALID_JOB_ID = /^[A-Za-z_][A-Za-z0-9_-]*$/u;
const ALWAYS_CALL = /(?<![.\w])always\s*\(\s*\)/giu;
const CANCELLED_CALL = /(?<![.\w])cancelled\s*\(\s*\)/giu;

function scalarText(node) {
  if (!isScalar(node) || node.value === null || node.value === undefined) {
    return undefined;
  }
  return typeof node.value === "string" ? node.value : String(node.value);
}

function quotedLiteralEnd(expression, start) {
  let end = expression.indexOf("'", start);
  while (end !== -1 && expression[end + 1] === "'") {
    end = expression.indexOf("'", end + 2);
  }
  return end === -1 ? expression.length : end;
}

function maskQuotedLiterals(expression) {
  const literalsByOffset = new Map();
  let unquoted = "";
  let cursor = 0;
  let open = expression.indexOf("'");
  while (open !== -1) {
    const end = quotedLiteralEnd(expression, open + 1);
    unquoted += expression.slice(cursor, open);
    literalsByOffset.set(unquoted.length, expression.slice(open + 1, end));
    unquoted += "''";
    cursor = end + 1;
    open = expression.indexOf("'", cursor);
  }
  return { literalsByOffset, unquoted: unquoted + expression.slice(cursor) };
}

function scanExpression(expression, state) {
  const { literalsByOffset, unquoted } = maskQuotedLiterals(expression);
  for (const match of unquoted.matchAll(NEEDS_BRACKET_RESULT)) {
    const literal = literalsByOffset.get(match.index + match[1].length);
    if (VALID_JOB_ID.test(literal)) {
      state.referencedJobs.add(literal);
    }
  }
  if (NEEDS_RESULT_WILDCARD.test(unquoted) || NEEDS_TO_JSON.test(unquoted)) {
    state.bulkCount += 1;
  }
  for (const match of unquoted.matchAll(NEEDS_DOT_RESULT)) {
    state.referencedJobs.add(match[1]);
  }
}

function scanTextForNeeds(text, state, { allowBareExpression = false } = {}) {
  if (typeof text !== "string" || !text.includes("needs")) {
    return;
  }
  const expressions = extractExpressions(text);
  for (const expr of expressions) {
    scanExpression(expr, state);
  }
  if (allowBareExpression && expressions.length === 0) {
    scanExpression(text, state);
  }
}

function scanMappingValues(node, state) {
  if (!isMap(node)) {
    return;
  }
  for (const pair of node.items) {
    scanTextForNeeds(scalarText(pair.value), state);
  }
}

function collectJobNeedsAggregation(jobNode) {
  const state = { bulkCount: 0, referencedJobs: new Set() };
  scanTextForNeeds(scalarText(jobNode.get("if", true)), state, { allowBareExpression: true });
  scanMappingValues(jobNode.get("env", true), state);
  scanMappingValues(jobNode.get("outputs", true), state);
  scanMappingValues(jobNode.get("with", true), state);
  for (const step of flattenSteps(jobNode.get("steps", true))) {
    scanTextForNeeds(scalarText(step.get("if", true)), state, { allowBareExpression: true });
    scanTextForNeeds(scalarText(step.get("run", true)), state);
    scanMappingValues(step.get("with", true), state);
    scanMappingValues(step.get("env", true), state);
  }
  return { hasBulkAggregation: state.bulkCount > 0, referencedJobs: state.referencedJobs };
}

function extractNeedsEntries(needsNode, lineCounter) {
  if (needsNode === undefined || needsNode === null) {
    return [];
  }
  if (!isScalar(needsNode) && !isSeq(needsNode)) {
    return undefined;
  }
  const nodes = isSeq(needsNode) ? needsNode.items : [needsNode];
  const entries = nodes.map((node) => ({ id: scalarText(node), line: lineOf(lineCounter, node) }));
  const isValid = entries.every(({ id }) => id !== undefined && id.trim() !== "");
  return isValid ? entries : undefined;
}

function skipSpacesBefore(expression, index) {
  let start = index;
  while (start > 0 && /\s/u.test(expression[start - 1])) {
    start -= 1;
  }
  return start;
}

function skipSpacesAfter(expression, index) {
  let end = index;
  while (end < expression.length && /\s/u.test(expression[end])) {
    end += 1;
  }
  return end;
}

function readNegationsBefore(expression, index) {
  let start = skipSpacesBefore(expression, index);
  let count = 0;
  while (expression[start - 1] === "!") {
    count += 1;
    start = skipSpacesBefore(expression, start - 1);
  }
  return { count, start };
}

function isGroupedBetween(expression, start, end) {
  if (expression[start - 1] !== "(" || expression[end] !== ")") {
    return false;
  }
  const beforeParenthesis = skipSpacesBefore(expression, start - 1);
  const isFunctionCall =
    beforeParenthesis > 0 && /[A-Za-z0-9_.]/u.test(expression[beforeParenthesis - 1]);
  return !isFunctionCall;
}

function enclosingNegationParity(expression, matchStart, matchEnd) {
  let left = matchStart;
  let right = matchEnd;
  let bangs = 0;
  while (true) {
    const negations = readNegationsBefore(expression, left);
    bangs += negations.count;
    left = negations.start;
    right = skipSpacesAfter(expression, right);
    if (!isGroupedBetween(expression, left, right)) {
      return bangs % 2;
    }
    left -= 1;
    right += 1;
  }
}

function expressionHasGateStatusCheck(expression) {
  const { unquoted } = maskQuotedLiterals(expression);
  for (const match of unquoted.matchAll(ALWAYS_CALL)) {
    const matchEnd = match.index + match[0].length;
    if (enclosingNegationParity(unquoted, match.index, matchEnd) === 0) {
      return true;
    }
  }
  for (const match of unquoted.matchAll(CANCELLED_CALL)) {
    const matchEnd = match.index + match[0].length;
    if (enclosingNegationParity(unquoted, match.index, matchEnd) === 1) {
      return true;
    }
  }
  return false;
}

function hasRequiredGateStatusCheck(ifText) {
  if (typeof ifText !== "string" || ifText.trim() === "") {
    return false;
  }
  const expressions = extractExpressions(ifText);
  const candidates = expressions.length > 0 ? expressions : [ifText];
  return candidates.some(expressionHasGateStatusCheck);
}

function findGateJob(jobsNode, reservedJobId) {
  const jobIds = new Set();
  let pair;
  for (const candidate of jobsNode.items) {
    const id = scalarText(candidate.key);
    if (id === undefined) {
      continue;
    }
    jobIds.add(id);
    if (id === reservedJobId) {
      pair = candidate;
    }
  }
  return { jobIds, pair };
}

function declaredNeedsFindings(needsEntries, { jobIds, reservedJobId, report }) {
  const declaredNeeds = new Set();
  const findings = [];
  for (const { id, line } of needsEntries) {
    if (declaredNeeds.has(id)) {
      findings.push(
        report(
          "gate-ci-status-needs-duplicate",
          line,
          `\`${reservedJobId}.needs\` lists \`${id}\` more than once`,
        ),
      );
      continue;
    }
    declaredNeeds.add(id);
    if (id === reservedJobId || !jobIds.has(id)) {
      findings.push(
        report(
          "gate-ci-status-needs-unknown",
          line,
          `\`${reservedJobId}.needs\` references unknown job \`${id}\``,
        ),
      );
    }
  }
  return { declaredNeeds, findings };
}

function checkNeeds({ needsEntries, needsLine, requiredSiblings, ...gate }) {
  const { reservedJobId, report } = gate;
  if (needsEntries === undefined) {
    const finding = report(
      "gate-ci-status-needs-invalid",
      needsLine,
      `\`${reservedJobId}.needs\` must be a job id string or list of job id strings`,
    );
    return { declaredNeeds: new Set(), findings: [finding] };
  }
  const { declaredNeeds, findings } = declaredNeedsFindings(needsEntries, gate);
  const missing = requiredSiblings
    .filter((id) => !declaredNeeds.has(id))
    .map((id) =>
      report(
        "gate-ci-status-needs-missing",
        needsLine,
        `\`${reservedJobId}.needs\` omits job \`${id}\`. Fix: add it to \`needs\`. Not a fix: declaring it advisory in \`.github/naming-lint.json\` to get green.`,
      ),
    );
  return { declaredNeeds, findings: [...findings, ...missing] };
}

function advisoryFindings(advisoryJobs, declaredNeeds, { file, gateLine, ...gate }) {
  const drift = (message) => gate.report("gate-ci-status-advisory-drift", gateLine, message);
  return advisoryJobs.flatMap(({ jobId }) => {
    if (!gate.jobIds.has(jobId)) {
      return [drift(`advisory job exemption \`${jobId}\` does not exist in \`${file}\``)];
    }
    return declaredNeeds.has(jobId)
      ? [
          drift(
            `advisory job exemption \`${jobId}\` is already listed in \`${gate.reservedJobId}.needs\``,
          ),
        ]
      : [];
  });
}

function aggregationFindings(gateJob, requiredSiblings, { gateLine, reservedJobId, report }) {
  const { hasBulkAggregation, referencedJobs } = collectJobNeedsAggregation(gateJob);
  const missingResults = requiredSiblings.filter((id) => !referencedJobs.has(id));
  if (hasBulkAggregation || missingResults.length === 0) {
    return [];
  }
  const detail =
    referencedJobs.size > 0
      ? ` (missing explicit result aggregation for: ${missingResults.map((id) => `\`${id}\``).join(", ")})`
      : "";
  return [
    report(
      "gate-ci-status-aggregation",
      gateLine,
      `\`${reservedJobId}\` must aggregate \`needs.*.result\`, \`toJSON(needs)\`, or every needed job's \`needs.<id>.result\`${detail}`,
    ),
  ];
}

export function checkCiStatusNeeds({
  file,
  jobsNode,
  lineCounter,
  reservedJobId = "ci-status",
  advisoryJobs = [],
}) {
  if (!isMap(jobsNode)) {
    return [];
  }
  const { jobIds, pair } = findGateJob(jobsNode, reservedJobId);
  if (!isMap(pair?.value)) {
    return [];
  }

  const gateJob = pair.value;
  const report = (rule, line, message) => ({ level: "error", rule, file, line, message });
  const gate = { file, gateLine: lineOf(lineCounter, pair.key), jobIds, report, reservedJobId };
  const findings = [];
  const ifNode = gateJob.get("if", true);
  if (!hasRequiredGateStatusCheck(scalarText(ifNode))) {
    findings.push(
      report(
        "gate-ci-status-if",
        lineOf(lineCounter, ifNode ?? pair.key),
        `\`${reservedJobId}\` must declare \`if:\` with \`always()\` or \`!cancelled()\` so failed or skipped upstream jobs cannot skip the required gate`,
      ),
    );
  }
  const advisorySet = new Set(advisoryJobs.map((entry) => entry.jobId));
  const requiredSiblings = [...jobIds].filter((id) => id !== reservedJobId && !advisorySet.has(id));
  const needsNode = gateJob.get("needs", true);
  const needs = checkNeeds({
    ...gate,
    needsEntries: extractNeedsEntries(needsNode, lineCounter),
    needsLine: lineOf(lineCounter, needsNode ?? pair.key),
    requiredSiblings,
  });
  findings.push(
    ...needs.findings,
    ...advisoryFindings(advisoryJobs, needs.declaredNeeds, gate),
    ...aggregationFindings(gateJob, requiredSiblings, gate),
  );
  return findings;
}
