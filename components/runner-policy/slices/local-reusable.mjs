import { isMapping } from "../policy-input.mjs";
import { LOCAL_REUSABLE_WORKFLOW } from "./constants.mjs";

export function parseLocalReusableWorkflowReference(value) {
  if (typeof value !== "string" || (!value.startsWith("./") && !value.startsWith("$/"))) {
    return { attempted: false };
  }
  const match = LOCAL_REUSABLE_WORKFLOW.exec(value);
  if (!match) {
    return {
      attempted: true,
      reason:
        "repository-local reusable workflows must use the exact path ./.github/workflows/<file>.yml or $/.github/workflows/<file>.yml without traversal or subdirectories",
    };
  }
  return { attempted: true, file: `.github/workflows/${match[1]}` };
}

function workflowCallDeclaration(workflow) {
  if (workflow.on === "workflow_call") {
    return {};
  }
  if (Array.isArray(workflow.on)) {
    return workflow.on.includes("workflow_call") ? {} : undefined;
  }
  if (!isMapping(workflow.on) || !Object.hasOwn(workflow.on, "workflow_call")) {
    return undefined;
  }
  const declaration = workflow.on.workflow_call;
  return isMapping(declaration) ? declaration : {};
}

function missingRequiredNames(declared, supplied) {
  return Object.entries(declared)
    .filter(
      ([name, declaration]) =>
        isMapping(declaration) &&
        typeof declaration.required === "boolean" &&
        declaration.required &&
        !Object.hasOwn(supplied, name),
    )
    .map(([name]) => name);
}

function validateLocalCallMapping(job, calledWorkflow) {
  const declaration = workflowCallDeclaration(calledWorkflow);
  if (declaration === undefined) {
    return "the repository-local workflow does not declare on.workflow_call";
  }

  const declaredInputs = declaration.inputs ?? {};
  if (!isMapping(declaredInputs)) {
    return "the repository-local workflow has an invalid workflow_call.inputs mapping";
  }
  const inputs = job.with ?? {};
  if (!isMapping(inputs)) {
    return "repository-local reusable workflow inputs must be an explicit mapping";
  }
  const extraInputs = Object.keys(inputs).filter((name) => !Object.hasOwn(declaredInputs, name));
  if (extraInputs.length > 0) {
    return `the repository-local reusable workflow call has undeclared inputs: ${extraInputs.join(", ")}`;
  }
  const missingInputs = missingRequiredNames(declaredInputs, inputs);
  if (missingInputs.length > 0) {
    return `the repository-local reusable workflow call omits required inputs: ${missingInputs.join(", ")}`;
  }

  if (job.secrets === "inherit") {
    return "repository-local reusable workflows must not use secrets: inherit";
  }
  const declaredSecrets = declaration.secrets ?? {};
  if (!isMapping(declaredSecrets)) {
    return "the repository-local workflow has an invalid workflow_call.secrets mapping";
  }
  const secrets = job.secrets ?? {};
  if (!isMapping(secrets)) {
    return "repository-local reusable workflow secrets must be an explicit mapping";
  }
  const extraSecrets = Object.keys(secrets).filter((name) => !Object.hasOwn(declaredSecrets, name));
  if (extraSecrets.length > 0) {
    return `the repository-local reusable workflow call has undeclared secrets: ${extraSecrets.join(", ")}`;
  }
  const missingSecrets = missingRequiredNames(declaredSecrets, secrets);
  if (missingSecrets.length > 0) {
    return `the repository-local reusable workflow call omits required secrets: ${missingSecrets.join(", ")}`;
  }
  return undefined;
}

function localCallReaches(startFile, soughtFile, workflowIndex, visited = new Set()) {
  if (startFile === soughtFile) {
    return true;
  }
  if (visited.has(startFile)) {
    return false;
  }
  visited.add(startFile);
  const record = workflowIndex.get(startFile);
  if (!record?.workflow) {
    return false;
  }
  for (const job of Object.values(record.workflow.jobs)) {
    const reference = parseLocalReusableWorkflowReference(job?.uses);
    if (reference.file && localCallReaches(reference.file, soughtFile, workflowIndex, visited)) {
      return true;
    }
  }
  return false;
}

/** Why a repository-local reusable workflow call would fail, if it would. */
export function localCallError(callerFile, job, workflowIndex) {
  const reference = parseLocalReusableWorkflowReference(job.uses);
  if (!reference.file) {
    return reference.reason;
  }
  const record = workflowIndex.get(reference.file);
  if (!record) {
    return `repository-local reusable workflow ${reference.file} does not exist`;
  }
  if (!record.workflow) {
    return `repository-local reusable workflow ${reference.file} is not a parsed regular workflow file`;
  }
  if (localCallReaches(reference.file, callerFile, workflowIndex)) {
    return `repository-local reusable workflow call creates a recursion cycle through ${reference.file}`;
  }
  return validateLocalCallMapping(job, record.workflow);
}
