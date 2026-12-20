import { isMap, isScalar, isSeq } from "yaml";

const NEEDS_RESULT_WILDCARD = /(?<![.\w])needs\s*\.\s*\*\s*\.\s*result\b/u;
const NEEDS_TO_JSON = /(?<![.\w])toJSON\s*\(\s*needs\s*\)/iu;
const NEEDS_DOT_RESULT = /(?<![.\w])needs\s*\.\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\.\s*result\b/gu;
const NEEDS_BRACKET_PREFIX = /(?<![.\w])needs\s*\[\s*$/u;
const NEEDS_BRACKET_SUFFIX = /^\s*\]\s*\.\s*result\b/u;
const VALID_JOB_ID = /^[A-Za-z_][A-Za-z0-9_-]*$/u;
const ALWAYS_CALL = /(?<![.\w])always\s*\(\s*\)/giu;
const CANCELLED_CALL = /(?<![.\w])cancelled\s*\(\s*\)/giu;

function scalarText(node) {
  if (!isScalar(node) || node.value === null || node.value === undefined) {
    return undefined;
  }
  return typeof node.value === "string" ? node.value : String(node.value);
}

function lineOf(lineCounter, node) {
  if (!node?.range) {
    return 1;
  }
  return lineCounter.linePos(node.range[0]).line;
}

function extractExpressions(text) {
  const expressions = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf("${{", cursor);
    if (start === -1) {
      break;
    }
    let index = start + 3;
    let inSingleQuote = false;
    let end = -1;
    while (index < text.length) {
      const ch = text[index];
      if (inSingleQuote) {
        if (ch === "'") {
          if (text[index + 1] === "'") {
            index += 2;
            continue;
          }
          inSingleQuote = false;
        }
        index += 1;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = true;
        index += 1;
        continue;
      }
      if (ch === "}" && text[index + 1] === "}") {
        end = index;
        break;
      }
      index += 1;
    }
    if (end === -1) {
      break;
    }
    expressions.push(text.slice(start + 3, end));
    cursor = end + 2;
  }
  return expressions;
}

function scanExpression(expression, state) {
  let unquoted = "";
  let index = 0;
  while (index < expression.length) {
    const ch = expression[index];
    if (ch !== "'") {
      unquoted += ch;
      index += 1;
      continue;
    }
    const literalStart = index + 1;
    index += 1;
    let literal = "";
    while (index < expression.length) {
      if (expression[index] === "'") {
        if (expression[index + 1] === "'") {
          literal += "'";
          index += 2;
          continue;
        }
        index += 1;
        break;
      }
      literal += expression[index];
      index += 1;
    }
    if (
      literalStart <= expression.length &&
      NEEDS_BRACKET_PREFIX.test(unquoted) &&
      VALID_JOB_ID.test(literal) &&
      NEEDS_BRACKET_SUFFIX.test(expression.slice(index))
    ) {
      state.referencedJobs.add(literal);
    }
    unquoted += "''";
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
    const value = scalarText(pair.value);
    if (value !== undefined) {
      scanTextForNeeds(value, state);
    }
  }
}

function scanStepsForNeeds(stepsNode, state) {
  if (!isSeq(stepsNode)) {
    return;
  }
  for (const step of stepsNode.items) {
    if (!isMap(step)) {
      continue;
    }
    const parallelBlock = step.get("parallel", true);
    if (isSeq(parallelBlock)) {
      scanStepsForNeeds(parallelBlock, state);
    }
    const ifText = scalarText(step.get("if", true));
    if (ifText !== undefined) {
      scanTextForNeeds(ifText, state, { allowBareExpression: true });
    }
    const runText = scalarText(step.get("run", true));
    if (runText !== undefined) {
      scanTextForNeeds(runText, state);
    }
    scanMappingValues(step.get("with", true), state);
    scanMappingValues(step.get("env", true), state);
  }
}

function collectJobNeedsAggregation(jobNode) {
  const state = { bulkCount: 0, referencedJobs: new Set() };
  if (!isMap(jobNode)) {
    return { hasBulkAggregation: false, referencedJobs: state.referencedJobs };
  }
  const ifText = scalarText(jobNode.get("if", true));
  if (ifText !== undefined) {
    scanTextForNeeds(ifText, state, { allowBareExpression: true });
  }
  scanMappingValues(jobNode.get("env", true), state);
  scanMappingValues(jobNode.get("outputs", true), state);
  scanMappingValues(jobNode.get("with", true), state);
  scanStepsForNeeds(jobNode.get("steps", true), state);
  return { hasBulkAggregation: state.bulkCount > 0, referencedJobs: state.referencedJobs };
}

function extractNeedsEntries(needsNode, lineCounter) {
  if (needsNode === undefined || needsNode === null) {
    return { valid: true, entries: [] };
  }
  if (isScalar(needsNode)) {
    const text = scalarText(needsNode);
    if (text === undefined || text.trim() === "") {
      return { valid: false, entries: [] };
    }
    return { valid: true, entries: [{ id: text, line: lineOf(lineCounter, needsNode) }] };
  }
  if (isSeq(needsNode)) {
    const entries = [];
    for (const item of needsNode.items) {
      const text = scalarText(item);
      if (text === undefined || text.trim() === "") {
        return { valid: false, entries: [] };
      }
      entries.push({ id: text, line: lineOf(lineCounter, item) });
    }
    return { valid: true, entries };
  }
  return { valid: false, entries: [] };
}

function stripSingleQuotedLiterals(expression) {
  let unquoted = "";
  let index = 0;
  while (index < expression.length) {
    const ch = expression[index];
    if (ch !== "'") {
      unquoted += ch;
      index += 1;
      continue;
    }
    index += 1;
    while (index < expression.length) {
      if (expression[index] === "'") {
        if (expression[index + 1] === "'") {
          index += 2;
          continue;
        }
        index += 1;
        break;
      }
      index += 1;
    }
    unquoted += "''";
  }
  return unquoted;
}

function enclosingNegationParity(expression, matchStart, matchEnd) {
  let left = matchStart;
  let right = matchEnd;
  let bangs = 0;

  while (true) {
    while (left > 0 && /\s/u.test(expression[left - 1])) {
      left -= 1;
    }
    while (left > 0 && expression[left - 1] === "!") {
      bangs += 1;
      left -= 1;
      while (left > 0 && /\s/u.test(expression[left - 1])) {
        left -= 1;
      }
    }
    while (right < expression.length && /\s/u.test(expression[right])) {
      right += 1;
    }
    if (
      left > 0 &&
      expression[left - 1] === "(" &&
      right < expression.length &&
      expression[right] === ")"
    ) {
      let beforeParen = left - 2;
      while (beforeParen >= 0 && /\s/u.test(expression[beforeParen])) {
        beforeParen -= 1;
      }
      if (beforeParen >= 0 && /[A-Za-z0-9_.]/u.test(expression[beforeParen])) {
        break;
      }
      left -= 1;
      right += 1;
      continue;
    }
    break;
  }

  return bangs % 2;
}

function expressionHasGateStatusCheck(expression) {
  const unquoted = stripSingleQuotedLiterals(expression);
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
  const jobsById = new Map();
  let ciStatusPair;
  for (const pair of jobsNode.items) {
    const id = scalarText(pair.key);
    if (id === undefined) {
      continue;
    }
    jobsById.set(id, { keyNode: pair.key, jobNode: pair.value });
    if (id === reservedJobId) {
      ciStatusPair = pair;
    }
  }
  if (ciStatusPair === undefined || !isMap(ciStatusPair.value)) {
    return [];
  }

  const findings = [];
  const ciStatusJob = ciStatusPair.value;
  const ciStatusLine = lineOf(lineCounter, ciStatusPair.key);
  const ifNode = ciStatusJob.get("if", true);
  if (!hasRequiredGateStatusCheck(scalarText(ifNode))) {
    findings.push({
      level: "error",
      rule: "gate-ci-status-if",
      file,
      line: lineOf(lineCounter, ifNode ?? ciStatusPair.key),
      message: `\`${reservedJobId}\` must declare \`if:\` with \`always()\` or \`!cancelled()\` so failed or skipped upstream jobs cannot skip the required gate`,
    });
  }
  const advisorySet = new Set(advisoryJobs.map((entry) => entry.jobId));
  const siblingIds = [...jobsById.keys()].filter((id) => id !== reservedJobId);
  const needsNode = ciStatusJob.get("needs", true);
  const parsedNeeds = extractNeedsEntries(needsNode, lineCounter);

  const declaredNeeds = new Set();
  if (parsedNeeds.valid) {
    for (const entry of parsedNeeds.entries) {
      if (declaredNeeds.has(entry.id)) {
        findings.push({
          level: "error",
          rule: "gate-ci-status-needs-duplicate",
          file,
          line: entry.line,
          message: `\`${reservedJobId}.needs\` lists \`${entry.id}\` more than once`,
        });
        continue;
      }
      declaredNeeds.add(entry.id);
      if (entry.id === reservedJobId || !jobsById.has(entry.id)) {
        findings.push({
          level: "error",
          rule: "gate-ci-status-needs-unknown",
          file,
          line: entry.line,
          message: `\`${reservedJobId}.needs\` references unknown job \`${entry.id}\``,
        });
      }
    }
  } else {
    findings.push({
      level: "error",
      rule: "gate-ci-status-needs-invalid",
      file,
      line: lineOf(lineCounter, needsNode ?? ciStatusPair.key),
      message: `\`${reservedJobId}.needs\` must be a job id string or list of job id strings`,
    });
  }

  const requiredSiblings = siblingIds.filter((id) => !advisorySet.has(id));
  if (parsedNeeds.valid) {
    for (const id of requiredSiblings) {
      if (!declaredNeeds.has(id)) {
        findings.push({
          level: "error",
          rule: "gate-ci-status-needs-missing",
          file,
          line: lineOf(lineCounter, needsNode ?? ciStatusPair.key),
          message: `\`${reservedJobId}.needs\` omits non-advisory job \`${id}\`; add it to \`needs\` or declare it advisory in \`.github/naming-lint.json\``,
        });
      }
    }
  }

  for (const entry of advisoryJobs) {
    if (!jobsById.has(entry.jobId)) {
      findings.push({
        level: "error",
        rule: "gate-ci-status-advisory-drift",
        file,
        line: ciStatusLine,
        message: `advisory job exemption \`${entry.jobId}\` does not exist in \`${file}\``,
      });
    } else if (declaredNeeds.has(entry.jobId)) {
      findings.push({
        level: "error",
        rule: "gate-ci-status-advisory-drift",
        file,
        line: ciStatusLine,
        message: `advisory job exemption \`${entry.jobId}\` is already listed in \`${reservedJobId}.needs\``,
      });
    }
  }

  if (requiredSiblings.length > 0) {
    const aggregation = collectJobNeedsAggregation(ciStatusJob);
    if (!aggregation.hasBulkAggregation) {
      const missingResults = requiredSiblings.filter((id) => !aggregation.referencedJobs.has(id));
      if (missingResults.length > 0) {
        const detail =
          aggregation.referencedJobs.size > 0
            ? ` (missing explicit result aggregation for: ${missingResults.map((id) => `\`${id}\``).join(", ")})`
            : "";
        findings.push({
          level: "error",
          rule: "gate-ci-status-aggregation",
          file,
          line: ciStatusLine,
          message: `\`${reservedJobId}\` must aggregate \`needs.*.result\`, \`toJSON(needs)\`, or every needed job's \`needs.<id>.result\`${detail}`,
        });
      }
    }
  }

  return findings;
}
