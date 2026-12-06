import { isMap, isScalar, isSeq } from "yaml";

const NEEDS_RESULT_PATTERN = /(?<![.\w])needs\s*\.\s*\*\s*\.\s*result\b/u;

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

function stripSingleQuotedLiterals(expression) {
  return expression.replace(/'(?:[^']|'')*'/gu, "''");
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

function textAggregatesNeedsResult(text, { allowBareExpression = false } = {}) {
  if (typeof text !== "string" || !text.includes("needs")) {
    return false;
  }
  const expressions = extractExpressions(text);
  for (const expr of expressions) {
    if (NEEDS_RESULT_PATTERN.test(stripSingleQuotedLiterals(expr))) {
      return true;
    }
  }
  if (allowBareExpression && expressions.length === 0) {
    return NEEDS_RESULT_PATTERN.test(stripSingleQuotedLiterals(text));
  }
  return false;
}

function mappingValuesAggregate(node) {
  if (!isMap(node)) {
    return false;
  }
  for (const pair of node.items) {
    const value = scalarText(pair.value);
    if (value !== undefined && textAggregatesNeedsResult(value)) {
      return true;
    }
  }
  return false;
}

function stepsAggregateNeedsResult(stepsNode) {
  if (!isSeq(stepsNode)) {
    return false;
  }
  for (const step of stepsNode.items) {
    if (!isMap(step)) {
      continue;
    }
    const parallelBlock = step.get("parallel", true);
    if (isSeq(parallelBlock) && stepsAggregateNeedsResult(parallelBlock)) {
      return true;
    }
    const ifText = scalarText(step.get("if", true));
    if (ifText !== undefined && textAggregatesNeedsResult(ifText, { allowBareExpression: true })) {
      return true;
    }
    const runText = scalarText(step.get("run", true));
    if (runText !== undefined && textAggregatesNeedsResult(runText)) {
      return true;
    }
    if (
      mappingValuesAggregate(step.get("with", true)) ||
      mappingValuesAggregate(step.get("env", true))
    ) {
      return true;
    }
  }
  return false;
}

function jobAggregatesNeedsResult(jobNode) {
  if (!isMap(jobNode)) {
    return false;
  }
  const ifText = scalarText(jobNode.get("if", true));
  if (ifText !== undefined && textAggregatesNeedsResult(ifText, { allowBareExpression: true })) {
    return true;
  }
  if (
    mappingValuesAggregate(jobNode.get("env", true)) ||
    mappingValuesAggregate(jobNode.get("outputs", true)) ||
    mappingValuesAggregate(jobNode.get("with", true))
  ) {
    return true;
  }
  return stepsAggregateNeedsResult(jobNode.get("steps", true));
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
  const advisorySet = new Set(advisoryJobs.map((entry) => entry.jobId));
  const siblingIds = [...jobsById.keys()].filter((id) => id !== reservedJobId);
  const needsNode = ciStatusJob.get("needs", true);
  const parsedNeeds = extractNeedsEntries(needsNode, lineCounter);

  const declaredNeeds = new Set();
  if (!parsedNeeds.valid) {
    findings.push({
      level: "error",
      rule: "gate-ci-status-needs-invalid",
      file,
      line: lineOf(lineCounter, needsNode ?? ciStatusPair.key),
      message: `\`${reservedJobId}.needs\` must be a job id string or list of job id strings`,
    });
  } else {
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

  if (requiredSiblings.length > 0 && !jobAggregatesNeedsResult(ciStatusJob)) {
    findings.push({
      level: "error",
      rule: "gate-ci-status-aggregation",
      file,
      line: ciStatusLine,
      message: `\`${reservedJobId}\` must aggregate \`needs.*.result\` (for example \`join(needs.*.result, ' ')\`)`,
    });
  }

  return findings;
}
