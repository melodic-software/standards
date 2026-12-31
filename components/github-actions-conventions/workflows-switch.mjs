import path from "node:path";

import { isMap, isScalar, isSeq } from "yaml";

import { extractExpressions, lineOf } from "./workflow-guardrails.mjs";

const WORKFLOWS_SWITCH = "WORKFLOWS_DISABLED";
const MANUAL_EVENT = "workflow_dispatch";
const SWITCH_ALONE = `vars.${WORKFLOWS_SWITCH} != 'true'`;
const SWITCH_CONDITION = `(${SWITCH_ALONE} || github.event_name == '${MANUAL_EVENT}')`;

const STARTED_ON_PURPOSE = new Set([MANUAL_EVENT, "workflow_call"]);
const SHARED_WORKFLOW = /^(?:melodic-software\/ci-workflows|[$.])\/\.github\/workflows\/(?!_)/u;
const PRIVATE_WORKFLOW = /^[$.]\/(?<file>\.github\/workflows\/_.+)$/u;
const SWITCH_TERM = new RegExp(String.raw`^vars\.${WORKFLOWS_SWITCH}\s*!=\s*'true'$`, "u");
const EVENT_TERM = /^github\.event_name\s*(?<operator>[!=]=)\s*'(?<event>\w+)'$/u;
const NEEDED_JOB_RAN_TERM =
  /^needs\.(?<id>[\w-]+)\.(?:result\s*(?:!=\s*'skipped'|==\s*'(?:success|failure)')|outputs\.[\w-]+\s*(?:!=\s*''|==\s*'(?<output>[^']*)'))$/u;
const SUCCESS_TERM = /^success\s*\(\s*\)$/iu;
const STATUS_FUNCTION = /(?<![.\w])(?:always|cancelled|failure|success)\s*\(\s*\)/iu;

// Invariant: a skipped job's output is null, and GitHub compares null and a string as numbers, so it equals '0'.
const equalsNull = (text) => Number(text) === 0;

const textOf = (node) => (isScalar(node) && node.value !== null ? String(node.value) : undefined);

const idOf = (pair) => String(textOf(pair.key));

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

export function isAlwaysFalse(condition, isFalse) {
  const expression = withoutOuterParentheses(condition);
  const branches = splitAtTopLevel(expression, "||");
  if (branches.length > 1) {
    return branches.every((branch) => isAlwaysFalse(branch, isFalse));
  }
  const terms = splitAtTopLevel(expression, "&&");
  return terms.length > 1
    ? terms.some((term) => isAlwaysFalse(term, isFalse))
    : isFalse(expression);
}

const isFalseWhenAutomatic = (term) => {
  const { operator, event } = EVENT_TERM.exec(term)?.groups ?? {};
  return operator === "==" && event === MANUAL_EVENT;
};

const isFalseWhenManual = (term) => {
  const { operator, event } = EVENT_TERM.exec(term)?.groups ?? {};
  return operator !== undefined && (operator === "==") !== (event === MANUAL_EVENT);
};

const whileSwitchIsOn = (isFalse) => (term) => SWITCH_TERM.test(term) || isFalse(term);

function findStoppedJobs(pairs, isFalse) {
  const jobs = new Map(pairs.map((pair) => [idOf(pair), pair.value]));
  const stopped = new Map();
  const stops = (id) => {
    if (!stopped.has(id)) {
      stopped.set(id, false);
      stopped.set(id, jobs.has(id) && stopsJob(jobs.get(id), stops, isFalse));
    }
    return stopped.get(id);
  };
  return (pair) => stops(idOf(pair));
}

function jobThatMustHaveRun(term) {
  const { id, output } = NEEDED_JOB_RAN_TERM.exec(term)?.groups ?? {};
  return output !== undefined && equalsNull(output) ? undefined : id;
}

function stopsJob(job, stops, isFalse) {
  const condition = conditionOf(job);
  const needs = neededJobs(job);
  const aNeedStops = needs.some(stops);
  if (aNeedStops && !STATUS_FUNCTION.test(condition)) {
    return true;
  }
  return isAlwaysFalse(condition, (term) => {
    const mustHaveRun = jobThatMustHaveRun(term);
    return (
      isFalse(term) ||
      (aNeedStops && SUCCESS_TERM.test(term)) ||
      (needs.includes(mustHaveRun) && stops(mustHaveRun))
    );
  });
}

function mustStop(file, triggers) {
  const isShared = triggers.includes("workflow_call") && !path.basename(file).startsWith("_");
  return isShared || triggers.some((trigger) => !STARTED_ON_PURPOSE.has(trigger));
}

const jobsOf = (jobsNode) =>
  isMap(jobsNode) ? jobsNode.items.filter((pair) => isMap(pair.value)) : [];

function findJobsWithoutSwitch(pairs, isFalseBesidesSwitch, privateWorkflows) {
  const stops = findStoppedJobs(pairs, whileSwitchIsOn(isFalseBesidesSwitch));
  const callsWorkflowThatStops = (uses) => {
    const file = PRIVATE_WORKFLOW.exec(uses)?.groups.file;
    const calledJobs = jobsOf(privateWorkflows.get(file));
    const others = new Map([...privateWorkflows].filter(([name]) => name !== file));
    return (
      calledJobs.length > 0 &&
      findJobsWithoutSwitch(calledJobs, isFalseBesidesSwitch, others).length === 0
    );
  };
  return pairs.filter((pair) => {
    const uses = textOf(pair.value.get("uses", true)) ?? "";
    return !SHARED_WORKFLOW.test(uses) && !stops(pair) && !callsWorkflowThatStops(uses);
  });
}

function findJobsBlockingManualRun(pairs) {
  const stops = findStoppedJobs(pairs, whileSwitchIsOn(isFalseWhenManual));
  const stopsAnyway = findStoppedJobs(pairs, isFalseWhenManual);
  return pairs.filter(
    (pair) =>
      conditionOf(pair.value).includes(WORKFLOWS_SWITCH) && stops(pair) && !stopsAnyway(pair),
  );
}

export function checkWorkflowsSwitch({
  file,
  jobsNode,
  triggerInfo,
  lineCounter,
  privateWorkflows = new Map(),
  stopsManualRuns = false,
}) {
  const triggers = triggerInfo?.triggers ?? [];
  const pairs = jobsOf(jobsNode);
  const report = (rule, problem) => (pair) => ({
    level: "error",
    rule,
    file,
    line: lineOf(lineCounter, pair.key),
    message: `job \`${textOf(pair.key)}\` ${problem}`,
  });
  return [
    ...(mustStop(file, triggers)
      ? findJobsWithoutSwitch(
          pairs,
          stopsManualRuns ? () => false : isFalseWhenAutomatic,
          privateWorkflows,
        )
      : []
    ).map(
      report(
        "workflows-switch-missing",
        `ignores the switch \`${WORKFLOWS_SWITCH}\`. Fix: add \`${stopsManualRuns ? SWITCH_ALONE : SWITCH_CONDITION}\` to its \`if:\` with \`&&\`, or need a job that has it`,
      ),
    ),
    ...(triggers.some((trigger) => STARTED_ON_PURPOSE.has(trigger))
      ? findJobsBlockingManualRun(pairs)
      : []
    ).map(
      report(
        "workflows-switch-blocks-manual-run",
        `cannot be started by hand while the switch \`${WORKFLOWS_SWITCH}\` is on. Fix: write the switch as \`${SWITCH_CONDITION}\``,
      ),
    ),
  ];
}
