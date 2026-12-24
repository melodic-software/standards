import { isWorkflowFile, normalizePath } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import {
  advanceNestedBlock,
  indentOf,
  isNonCommentLine,
  parentKeyPattern,
  readScalar,
  resolveSeverity,
} from "./workflow-yaml.mjs";

const JOB_KEY_RE = /^(["']?)([A-Za-z0-9_-]+)\1\s*:\s*(?:&\S+\s*)?(?:#.*)?$/su;
const FLOW_JOB_RE = /^(["']?)([A-Za-z0-9_-]+)\1\s*:\s*(?:&\S+\s*)?\{(?!\s*\})/u;
const TIMEOUT_KEY_RE = /^(\s*)(["']?)timeout-minutes\2\s*:\s*((?:\S.*)?)$/u;
const POSITIVE_TIMEOUT_RE =
  /^(?!.*[\n\r\u2028\u2029])(["']?)(?:(?=[\d.]*[1-9])\d+(?:\.\d+)?|\$\{\{.+\}\})\1(?:\s+#.*)?$/su;
const JOBS_KEY_RE = parentKeyPattern("jobs", "su");

function findBlockEnd(lines, startIndex, parentIndent) {
  let index = startIndex;
  while (index < lines.length) {
    const raw = lines[index] ?? "";
    if (raw.trim().length > 0 && indentOf(raw) <= parentIndent) break;
    index += 1;
  }
  return index;
}

function isPositiveTimeout(lines, index) {
  const match = TIMEOUT_KEY_RE.exec(lines[index] ?? "");
  if (!match) return false;
  const scalar = readScalar({ lines, index, keyIndent: match[1].length, tail: match[3] });
  return POSITIVE_TIMEOUT_RE.test(scalar?.valueLines.join(" ") ?? "");
}

function inspectJobProps(lines, startIndex, endIndex, jobIndent) {
  let hasUses = false;
  let hasTimeout = false;
  let propIndent = -1;
  let nestedBlockIndent = -1;
  for (let j = startIndex; j < endIndex; j += 1) {
    const subLine = lines[j] ?? "";
    const subTrimmed = subLine.trim();
    if (!isNonCommentLine(subTrimmed)) continue;
    const subIndent = indentOf(subLine);
    const blockState = advanceNestedBlock(subLine, subIndent, nestedBlockIndent);
    nestedBlockIndent = blockState.nestedBlockIndent;
    if (blockState.skip) continue;
    if (propIndent < 0 && subIndent > jobIndent) propIndent = subIndent;
    if (subIndent !== propIndent) continue;
    hasUses ||= /^(["']?)uses\1\s*:/u.test(subTrimmed);
    hasTimeout ||= isPositiveTimeout(lines, j);
  }
  return { hasUses, hasTimeout };
}

function tryParseJobAtLine(lines, index, indent, state, jobs) {
  const trimmed = (lines[index] ?? "").trim();
  if (state.jobIndent < 0) state.jobIndent = indent;
  if (indent !== state.jobIndent) return index;
  const flowName = FLOW_JOB_RE.exec(trimmed)?.[2];
  if (flowName) jobs.push({ name: flowName, line: index + 1, isFlow: true });
  const jobMatch = JOB_KEY_RE.exec(trimmed);
  if (!jobMatch) return index;
  const endIndex = findBlockEnd(lines, index + 1, indent);
  jobs.push({
    name: jobMatch[2] ?? "job",
    line: index + 1,
    ...inspectJobProps(lines, index + 1, endIndex, indent),
  });
  return endIndex - 1;
}

function collectJobsInWorkflow(content) {
  const lines = content.split(/\r?\n/u);
  const jobs = [];
  let inJobs = false;
  const state = { jobIndent: -1, blockIndent: -1 };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!isNonCommentLine(trimmed)) continue;
    const indent = indentOf(line);
    const blockState = advanceNestedBlock(line, indent, state.blockIndent);
    if (blockState.skip) continue;
    state.blockIndent = blockState.nestedBlockIndent;
    if (indent === 0) {
      inJobs = JOBS_KEY_RE.test(trimmed);
      if (FLOW_JOB_RE.exec(trimmed)?.[2] === "jobs") {
        jobs.push({ name: "jobs", line: i + 1, isFlow: true });
      }
      state.jobIndent = -1;
      continue;
    }
    if (!inJobs) continue;
    state.blockIndent = -1;
    i = tryParseJobAtLine(lines, i, indent, state, jobs);
  }
  return jobs;
}

function describeMissingTimeout(job) {
  if (job.isFlow) {
    return `'${job.name}' is written in { } form, which hides job timeouts from this check. Fix: write one key per line, indented, without braces. Not a fix: spreading the braces over more lines.`;
  }
  return `job '${job.name}' sets no positive timeout-minutes. Fix: set it to a number a little above the job's normal run time. Not a fix: 360, which is the GitHub default.`;
}

export function evaluateJobTimeouts(files, mode = DEFAULT_RATCHETS.requireJobTimeout) {
  if (mode === "off") return [];
  const severity = resolveSeverity(mode);
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowFile(normalized)) continue;
    for (const job of collectJobsInWorkflow(file.content)) {
      if (job.hasUses || job.hasTimeout) continue;
      findings.push({
        rule: "require-job-timeout",
        severity,
        file: normalized,
        line: job.line,
        actual: 1,
        limit: 0,
        name: job.name,
        message: describeMissingTimeout(job),
      });
    }
  }
  return findings;
}
