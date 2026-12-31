import { isMap, isScalar, isSeq } from "yaml";

import { lineOf } from "./workflow-guardrails.mjs";

export const MAX_COLUMNS = 3;
export const MAX_COLUMNS_WITH_REASON = 4;

const LOCAL_CALL = /^(?:\.|\$)\/(\.github\/workflows\/[^@]+)$/u;
const SHARED_CALL = /^melodic-software\/ci-workflows\/\.github\/workflows\/([^/@]+)\.ya?ml@/u;
const SHARED_REPOSITORY = "melodic-software/ci-workflows";

const textOf = (node) => (isScalar(node) ? String(node.value) : undefined);

function neededIds(job) {
  const needs = job.get("needs", true);
  return isSeq(needs) ? needs.items.map(textOf) : [textOf(needs)].filter(Boolean);
}

function isDrawnAsOneBox(job) {
  const strategy = job.get("strategy", true);
  return isMap(strategy) && strategy.has("matrix");
}

export function createColumnCounter(workflows, recordedColumns = {}) {
  const jobsByFile = new Map(
    workflows.map(({ contents, file }) => [file, contents?.get("jobs", true)]),
  );

  function columnsOfFile(file, callers = []) {
    const jobsNode = jobsByFile.get(file);
    if (!isMap(jobsNode) || callers.includes(file)) {
      return 1;
    }
    const jobs = new Map(jobsNode.items.map((pair) => [textOf(pair.key), pair.value]));
    const lastColumns = new Map();

    function widthOf(job) {
      const uses = textOf(job.get("uses", true)) ?? "";
      if (uses === "" || isDrawnAsOneBox(job)) {
        return 1;
      }
      const localFile = LOCAL_CALL.exec(uses)?.[1];
      if (localFile !== undefined) {
        return columnsOfFile(localFile, [...callers, file]);
      }
      return recordedColumns[SHARED_CALL.exec(uses)?.[1]] ?? 1;
    }

    function lastColumnOf(id) {
      if (lastColumns.has(id)) {
        return lastColumns.get(id);
      }
      const job = jobs.get(id);
      if (!isMap(job)) {
        return 0;
      }
      lastColumns.set(id, 0);
      const column = widthOf(job) + Math.max(0, ...neededIds(job).map(lastColumnOf));
      lastColumns.set(id, column);
      return column;
    }

    return Math.max(1, ...[...jobs.keys()].map(lastColumnOf));
  }

  return (file) => columnsOfFile(file);
}

function columnFinding({ file, lineCounter, contents }, columns, limit) {
  return {
    level: "warning",
    rule: "run-graph-columns",
    file,
    line: lineOf(lineCounter, contents.get("jobs", true)),
    message: `the run graph has ${columns} columns, so GitHub shrinks its text; the limit here is ${limit}. Fix: draw a long call as one box with a matrix of one empty entry (\`strategy: { matrix: { group: [""] } }\`) on the calling job, or turn jobs that need no permissions, runner or approval of their own into steps`,
  };
}

function recordFinding({ file, lineCounter, contents }, name, columns, recorded) {
  return {
    level: "warning",
    rule: "run-graph-record",
    file,
    line: lineOf(lineCounter, contents.get("jobs", true)),
    message: `callers draw ${columns} column(s) for this workflow, but \`calledWorkflowColumns\` in the vocabulary of standards says ${recorded}. Fix: set \`"${name}": ${columns}\` there${columns === 1 ? ", or remove the entry" : ""}`,
  };
}

export function checkRunGraph(workflows, { recordedColumns = {}, repository, hasReason }) {
  const columnsOf = createColumnCounter(workflows, recordedColumns);
  return workflows.flatMap((workflow) => {
    const { contents, file, stem, triggerInfo } = workflow;
    if (!isMap(contents?.get("jobs", true))) {
      return [];
    }
    const columns = columnsOf(file);
    const events = triggerInfo?.triggers ?? [];
    const startsOnItsOwn = events.some((event) => event !== "workflow_call");
    const limit = hasReason(workflow) ? MAX_COLUMNS_WITH_REASON : MAX_COLUMNS;
    const recorded = recordedColumns[stem] ?? 1;
    const isShared =
      repository === SHARED_REPOSITORY && events.includes("workflow_call") && !stem.startsWith("_");
    return [
      ...(startsOnItsOwn && columns > limit ? [columnFinding(workflow, columns, limit)] : []),
      ...(isShared && columns !== recorded
        ? [recordFinding(workflow, stem, columns, recorded)]
        : []),
    ];
  });
}
