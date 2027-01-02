import {
  DEFAULT_BRANCH_REF,
  OWN_ACTION_REFS,
} from "../../github-actions-conventions/first-party-refs.mjs";
import { isMapping } from "../policy-input.mjs";
import { finding, MAIN_FLOAT_PREFIX } from "./constants.mjs";

const FLOATING_SHARED_ACTION = new RegExp(
  `^melodic-software/ci-workflows/(?<path>\\.github/actions/.+)@(?:${[...OWN_ACTION_REFS, DEFAULT_BRANCH_REF].join("|")})$`,
  "iu",
);

export function flatSteps(steps) {
  return (Array.isArray(steps) ? steps : [])
    .filter(isMapping)
    .flatMap((step) => (Array.isArray(step.parallel) ? flatSteps(step.parallel) : [step]));
}

const listed = (names) => names.map((name) => `'${name}'`).join(", ");

const EXPRESSION_WITH_QUOTED_BRACES = /\$\{\{(?:[^'}]|'[^']*'|\}(?!\}))*\}\}/gu;

function evaluatedText(value, key) {
  if (typeof value === "string") {
    return key === "if" ? [value] : (value.match(EXPRESSION_WITH_QUOTED_BRACES) ?? []);
  }
  return value !== null && typeof value === "object"
    ? Object.entries(value).flatMap(([name, item]) => evaluatedText(item, name))
    : [];
}

function outputsRead(scope, id) {
  if (typeof id !== "string") {
    return [];
  }
  const name = RegExp.escape(id);
  const read = new RegExp(
    `\\bsteps(?:\\.${name}|\\['${name}'\\])(?:\\.outputs|\\['outputs'\\])(?:\\.|\\[')([\\w-]+)`,
    "giu",
  );
  return [
    ...new Set(
      evaluatedText(scope).flatMap((text) => [...text.matchAll(read)].map(([, output]) => output)),
    ),
  ];
}

function actionCallError(scope, step, contracts) {
  const { path } = FLOATING_SHARED_ACTION.exec(step.uses).groups;
  const reference = `${MAIN_FLOAT_PREFIX}${path}`;
  const contract = contracts.get(reference);
  if (!contract) {
    return `${reference} has no entry`;
  }
  const missing = (names, allowed) => names.filter((name) => !allowed.has(name.toLowerCase()));
  const inputs = missing(
    Object.keys(isMapping(step.with) ? step.with : {}),
    contract.allowedInputs,
  );
  const outputs = missing(outputsRead(scope, step.id), contract.allowedOutputs);
  const problems = [
    ...(inputs.length > 0 ? [`allowedInputs lacks ${listed(inputs)}`] : []),
    ...(outputs.length > 0 ? [`allowedOutputs lacks ${listed(outputs)}`] : []),
  ];
  return problems.length > 0 ? `${reference}: ${problems.join(" and ")}` : undefined;
}

export function actionCallFindings({ file, jobId, scope, steps, contracts }) {
  const errors = flatSteps(steps)
    .filter((step) => FLOATING_SHARED_ACTION.test(step.uses ?? ""))
    .map((step) => actionCallError(scope, step, contracts))
    .filter((error) => error !== undefined);
  if (errors.length === 0) {
    return [];
  }
  return [
    finding(
      "action-contract",
      file,
      jobId,
      `approvedActionContracts in melodic-software/standards components/workflow-contracts/policy.json does not cover this call, so a change in ci-workflows could break it unseen; add there first, then merge this: ${[...new Set(errors)].join("; ")}`,
    ),
  ];
}
