import { isMapping } from "../policy-input.mjs";
import { finding } from "./constants.mjs";

/** Only a call at main changes when ci-workflows changes; a pinned one keeps what it had. */
const SHARED_ACTION_AT_MAIN =
  /^melodic-software\/ci-workflows\/(?<path>\.github\/actions\/.+)@main$/iu;

/** Every step in a list, those in a `parallel:` block included. */
function flatSteps(steps) {
  return (Array.isArray(steps) ? steps : [])
    .filter(isMapping)
    .flatMap((step) => (Array.isArray(step.parallel) ? flatSteps(step.parallel) : [step]));
}

const listed = (names) => names.map((name) => `'${name}'`).join(", ");

/** The outputs of step `id` that `scope` reads. */
function outputsRead(scope, id) {
  if (typeof id !== "string") {
    return [];
  }
  const name = RegExp.escape(id);
  const read = new RegExp(
    `\\bsteps(?:\\.${name}|\\['${name}'\\])\\.outputs(?:\\.|\\[')([\\w-]+)`,
    "giu",
  );
  return [...new Set([...JSON.stringify(scope).matchAll(read)].map(([, output]) => output))];
}

function actionCallError(scope, step, contracts) {
  const { path } = SHARED_ACTION_AT_MAIN.exec(step.uses).groups;
  const reference = `melodic-software/ci-workflows/${path}`;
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

/** One finding for the steps of a job, or of a composite action, that use a shared action in a way no contract lists. */
export function actionCallFindings({ file, jobId, scope, steps, contracts }) {
  const errors = flatSteps(steps)
    .filter((step) => SHARED_ACTION_AT_MAIN.test(step.uses ?? ""))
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
      `approvedActionContracts in melodic-software/standards components/runner-policy/policy.json does not cover this call, so a change in ci-workflows could break it unseen; add there first, then merge this: ${[...new Set(errors)].join("; ")}`,
    ),
  ];
}
