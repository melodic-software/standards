import { isMap, isScalar, isSeq } from "yaml";

import { lineOf } from "./workflow-guardrails.mjs";

const MAX_COLUMNS = 3;
const MAX_COLUMNS_WITH_REASON = 4;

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

function createColumnCounter(workflows, recordedColumns = {}) {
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

function recordFindings(workflows, columnsOf, recordedColumns) {
  const shared = new Map(
    workflows
      .filter(
        ({ stem, triggerInfo }) =>
          triggerInfo?.triggers.includes("workflow_call") && !stem.startsWith("_"),
      )
      .map((workflow) => [workflow.stem, workflow]),
  );
  return [...new Set([...shared.keys(), ...Object.keys(recordedColumns)])].flatMap((name) => {
    const workflow = shared.get(name);
    const columns = workflow === undefined ? 1 : columnsOf(workflow.file);
    const recorded = recordedColumns[name] ?? 1;
    if (columns === recorded) {
      return [];
    }
    const fix = columns === 1 ? `remove \`"${name}"\`` : `set \`"${name}": ${columns}\``;
    return [
      {
        level: "warning",
        rule: "run-graph-record",
        file: workflow?.file ?? `.github/workflows/${name}.yml`,
        line: 1,
        message: `${workflow === undefined ? "the workflow is gone" : `callers draw ${columns} column(s) for this workflow`}, but the vocabulary of standards says ${recorded}. Fix: ${fix} in \`calledWorkflowColumns\` there`,
      },
    ];
  });
}

export function checkRunGraph(workflows, { recordedColumns = {}, repository, hasReason }) {
  const columnsOf = createColumnCounter(workflows, recordedColumns);
  const tooWide = workflows.flatMap((workflow) => {
    const startsOnItsOwn = workflow.triggerInfo?.triggers.some((name) => name !== "workflow_call");
    const limit = hasReason(workflow) ? MAX_COLUMNS_WITH_REASON : MAX_COLUMNS;
    const columns = columnsOf(workflow.file);
    return startsOnItsOwn && columns > limit ? [columnFinding(workflow, columns, limit)] : [];
  });
  return repository === SHARED_REPOSITORY
    ? [...tooWide, ...recordFindings(workflows, columnsOf, recordedColumns)]
    : tooWide;
}
