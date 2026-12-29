import { isMap, isScalar, isSeq } from "yaml";

import { extractExpressions, lineOf } from "./workflow-guardrails.mjs";

const WORKFLOWS_SWITCH = "WORKFLOWS_DISABLED";
const SWITCH_CONDITION = `vars.${WORKFLOWS_SWITCH} != 'true'`;

const STARTED_ON_PURPOSE = new Set(["workflow_dispatch", "workflow_call"]);
const SHARED_WORKFLOW = /^melodic-software\/ci-workflows\/\.github\/workflows\//u;
const SWITCH_TERM = new RegExp(String.raw`^vars\.${WORKFLOWS_SWITCH}\s*!=\s*'true'$`, "u");
const NEEDED_JOB_RAN_TERM =
  /^needs\.([\w-]+)\.(?:result\s*(?:!=\s*'skipped'|==\s*'(?:success|failure)')|outputs\.[\w-]+\s*(?:!=\s*''|==\s*'[^']+'))$/u;
const SUCCESS_TERM = /^success\s*\(\s*\)$/iu;
const STATUS_FUNCTION = /(?<![.\w])(?:always|cancelled|failure|success)\s*\(\s*\)/iu;

const textOf = (node) => (isScalar(node) && node.value !== null ? String(node.value) : undefined);

function conditionOf(job) {
  const text = textOf(job.get("if", true))?.trim() ?? "";
  const [expression] = extractExpressions(text);
  return (expression ?? text).trim();
}

function neededJobs(job) {
  const needs = job.get("needs", true);
  return (isSeq(needs) ? needs.items : [needs]).map(textOf).filter((id) => id !== undefined);
}

function withoutOuterParentheses(term) {
  const trimmed = term.trim();
  if (!trimmed.startsWith("(") || !trimmed.endsWith(")")) {
    return trimmed;
  }
  const inner = trimmed.slice(1, -1);
  return isBalanced(inner) ? withoutOuterParentheses(inner) : trimmed;
}

function isBalanced(text) {
  let depth = 0;
  for (const token of text.match(/'[^']*'|[()]/gu) ?? []) {
    depth += { "(": 1, ")": -1 }[token] ?? 0;
    if (depth < 0) {
      return false;
    }
  }
  return depth === 0;
}

function splitAtTopLevel(expression, operator) {
  const parts = [""];
  let depth = 0;
  for (const token of expression.match(/'[^']*'|&&|\|\||[\s\S]/gu) ?? []) {
    depth += { "(": 1, ")": -1 }[token] ?? 0;
    if (token === operator && depth === 0) {
      parts.push("");
    } else {
      parts[parts.length - 1] += token;
    }
  }
  return parts;
}

export function requiredTerms(condition) {
  const expression = withoutOuterParentheses(condition);
  if (splitAtTopLevel(expression, "||").length > 1) {
    return [];
  }
  const terms = splitAtTopLevel(expression, "&&");
  return terms.length === 1 ? [expression] : terms.flatMap(requiredTerms);
}

function findStoppedJobs(jobs) {
  const stopped = new Map();
  const stops = (id) => {
    if (!stopped.has(id)) {
      stopped.set(id, false);
      stopped.set(id, jobs.has(id) && stopsJob(jobs.get(id), stops));
    }
    return stopped.get(id);
  };
  return stops;
}

function stopsJob(job, stops) {
  const condition = conditionOf(job);
  const terms = requiredTerms(condition);
  if (terms.some((term) => SWITCH_TERM.test(term))) {
    return true;
  }
  const needs = neededJobs(job);
  const skipsPassDown =
    !STATUS_FUNCTION.test(condition) || terms.some((term) => SUCCESS_TERM.test(term));
  const mustHaveRun = skipsPassDown
    ? needs
    : terms.map((term) => NEEDED_JOB_RAN_TERM.exec(term)?.[1]).filter((id) => needs.includes(id));
  return mustHaveRun.some(stops);
}

export function checkWorkflowsSwitch({ file, jobsNode, triggerInfo, lineCounter }) {
  const startsByItself = triggerInfo?.triggers?.some((trigger) => !STARTED_ON_PURPOSE.has(trigger));
  if (!startsByItself || !isMap(jobsNode)) {
    return [];
  }
  const pairs = jobsNode.items.filter((pair) => isMap(pair.value));
  const jobs = new Map(pairs.map((pair) => [String(textOf(pair.key)), pair.value]));
  const stops = findStoppedJobs(jobs);
  return pairs
    .filter((pair) => !SHARED_WORKFLOW.test(textOf(pair.value.get("uses", true)) ?? ""))
    .filter((pair) => !stops(String(textOf(pair.key))))
    .map((pair) => ({
      level: "warning",
      rule: "workflows-switch-missing",
      file,
      line: lineOf(lineCounter, pair.key),
      message: `job \`${textOf(pair.key)}\` starts by itself and ignores the switch \`${WORKFLOWS_SWITCH}\`. Fix: add \`${SWITCH_CONDITION}\` to its \`if:\` with \`&&\`, or need a job that has it`,
    }));
}
