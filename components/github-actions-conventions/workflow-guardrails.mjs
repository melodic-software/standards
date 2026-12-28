import { isMap, isScalar, isSeq } from "yaml";

import { CI_WORKFLOWS_REPOSITORY } from "./first-party-refs.mjs";

const CACHE_RESTORE_ACTIONS = new Set(["actions/cache", "actions/cache/restore"]);
const PURE_PASSTHROUGH_KEY =
  /^\$\{\{\s*(?:inputs\.[A-Za-z_][A-Za-z0-9_-]*|steps\.[A-Za-z_][A-Za-z0-9_-]*\.outputs\.[A-Za-z_][A-Za-z0-9_-]*|env\.[A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/u;
const QUOTED_LITERAL_OR_END = /'[^']*(?:'|$)|\}\}/gu;
const QUOTED_LITERAL_OR_RUNNER_ARCH = /'[^']*'|\brunner(?:\.arch\b|\['arch'\])/gu;

function scalarText(node) {
  return isScalar(node) && typeof node.value === "string" ? node.value : undefined;
}

export function lineOf(lineCounter, node) {
  return node?.range ? lineCounter.linePos(node.range[0]).line : 1;
}

function findTriggerNode(onPair, triggerName) {
  if (onPair === undefined) {
    return undefined;
  }
  if (isMap(onPair.value)) {
    const match = onPair.value.items.find((pair) => scalarText(pair.key) === triggerName);
    return match?.key ?? onPair.key;
  }
  if (isSeq(onPair.value)) {
    const match = onPair.value.items.find((item) => scalarText(item) === triggerName);
    return match ?? onPair.key;
  }
  return onPair.key;
}

function actionRefWithoutVersion(usesText) {
  if (typeof usesText !== "string") {
    return undefined;
  }
  const trimmed = usesText.trim();
  if (/^[.$]\/\.github\/actions\//u.test(trimmed)) {
    return CI_WORKFLOWS_REPOSITORY + trimmed.slice(1);
  }
  const atIndex = trimmed.indexOf("@");
  return atIndex > 0 ? trimmed.slice(0, atIndex) : undefined;
}

function isCacheRestoreStep(step) {
  const actionRef = actionRefWithoutVersion(scalarText(step.get("uses", true)));
  return actionRef !== undefined && CACHE_RESTORE_ACTIONS.has(actionRef);
}

function isPurePassthroughKey(keyText) {
  return PURE_PASSTHROUGH_KEY.test(keyText.trim());
}

function expressionEnd(text, start) {
  QUOTED_LITERAL_OR_END.lastIndex = start;
  let token = QUOTED_LITERAL_OR_END.exec(text);
  while (token !== null && token[0] !== "}}") {
    token = QUOTED_LITERAL_OR_END.exec(text);
  }
  return token?.index;
}

export function extractExpressions(text) {
  const expressions = [];
  let start = text.indexOf("${{");
  while (start !== -1) {
    const end = expressionEnd(text, start + 3);
    if (end === undefined) {
      break;
    }
    expressions.push(text.slice(start + 3, end));
    start = text.indexOf("${{", end + 2);
  }
  return expressions;
}

function hasRunnerArchExpression(keyText) {
  return extractExpressions(keyText)
    .flatMap((expression) => expression.match(QUOTED_LITERAL_OR_RUNNER_ARCH) ?? [])
    .some((match) => !match.startsWith("'"));
}

function* walkSteps(steps, inParallel = false) {
  if (!isSeq(steps)) {
    return;
  }
  for (const step of steps.items) {
    if (!isMap(step)) {
      continue;
    }
    const parallel = step.get("parallel", true);
    if (isSeq(parallel)) {
      yield* walkSteps(parallel, true);
    }
    yield { step, inParallel };
  }
}

export function* flattenSteps(steps) {
  for (const { step } of walkSteps(steps)) {
    yield step;
  }
}

const CRON_NUMERIC_FIELD = String.raw`[\d*,/-]+`;
const CRON_NAMED_FIELD = "[A-Za-z0-9*,/-]+";
const FIVE_FIELD_CRON_RE = new RegExp(
  `^${CRON_NUMERIC_FIELD}\\s+${CRON_NUMERIC_FIELD}\\s+${CRON_NUMERIC_FIELD}\\s+${CRON_NAMED_FIELD}\\s+${CRON_NAMED_FIELD}$`,
  "u",
);

function hasValidCron(onPair) {
  const schedule = isMap(onPair?.value) ? onPair.value.get("schedule", true) : undefined;
  return (
    isSeq(schedule) &&
    schedule.items.some(
      (entry) =>
        isMap(entry) && FIVE_FIELD_CRON_RE.test(scalarText(entry.get("cron", true))?.trim() ?? ""),
    )
  );
}

export function checkWorkflowGuardrails({
  file,
  stem,
  gateStem,
  onPair,
  triggerInfo,
  lineCounter,
}) {
  if (stem !== gateStem || !triggerInfo?.ok) {
    return [];
  }
  if (!triggerInfo.triggers.includes("merge_group")) {
    return [];
  }
  const findings = [];
  if (triggerInfo.triggers.includes("push")) {
    findings.push({
      level: "error",
      rule: "merge-group-push-duplicate",
      file,
      line: lineOf(lineCounter, findTriggerNode(onPair, "push")),
      message:
        "`pr-require-checks.yml` with `merge_group` must not also trigger on `push`. Fix: delete the `push` trigger; the `schedule` run checks main. Not a fix: branch or path filters on `push`",
    });
  }
  if (!hasValidCron(onPair)) {
    findings.push({
      level: "error",
      rule: "merge-group-missing-schedule",
      file,
      line: lineOf(lineCounter, findTriggerNode(onPair, "merge_group")),
      message:
        "`pr-require-checks.yml` with `merge_group` must also run on main on a schedule. Fix: add `schedule` with a valid 5-field `cron`, such as `17 8 * * 1`, under `on`. Not a fix: `workflow_dispatch` alone, which runs only when someone starts it, or deleting `merge_group`",
    });
  }
  return findings;
}

function checkCacheKeyMissingArch(step, { file, lineCounter }) {
  if (!isCacheRestoreStep(step)) {
    return [];
  }
  const withNode = step.get("with", true);
  const keyNode = isMap(withNode) ? withNode.get("key", true) : undefined;
  const keyText = scalarText(keyNode);
  if (keyText === undefined || keyText.trim() === "") {
    return [];
  }
  if (isPurePassthroughKey(keyText) || hasRunnerArchExpression(keyText)) {
    return [];
  }
  return [
    {
      level: "error",
      rule: "cache-key-missing-arch",
      file,
      line: lineOf(lineCounter, keyNode),
      message: `cache key \`${keyText}\` must include \`\${{ runner.arch }}\` to isolate x64 and ARM64 caches`,
    },
  ];
}

function checkParallelEventReader(step, { file, lineCounter, parallelEventReaders }) {
  const usesNode = step.get("uses", true);
  const uses = scalarText(usesNode);
  if (!parallelEventReaders.includes(actionRefWithoutVersion(uses))) {
    return [];
  }
  return [
    {
      level: "error",
      rule: "parallel-event-reader",
      file,
      line: lineOf(lineCounter, usesNode),
      message: `\`${uses}\` can crash at new Context with "Unexpected end of JSON input" when the runner empties event.json for another step. Fix: move this step out of the parallel group (https://github.com/actions/runner/issues/4641)`,
    },
  ];
}

export function checkStepGuardrails(file, steps, lineCounter, { parallelEventReaders }) {
  const context = { file, lineCounter, parallelEventReaders };
  const findings = [];
  for (const { step, inParallel } of walkSteps(steps)) {
    findings.push(...checkCacheKeyMissingArch(step, context));
    if (inParallel) {
      findings.push(...checkParallelEventReader(step, context));
    }
  }
  return findings;
}
