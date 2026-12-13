import { isMapping } from "../policy-input.mjs";
import { LOCAL_REUSABLE_WORKFLOW, rawManagedLabel, stringsIn } from "./constants.mjs";
import {
  governedReusableRunnerStatus,
  hostedMatrixStatus,
  reusableWorkflowContract,
  reusableWorkflowStatus,
} from "./external-reusable.mjs";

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

export function isWorkflowCallExclusive(workflow) {
  if (workflow.on === "workflow_call") {
    return true;
  }
  if (Array.isArray(workflow.on)) {
    return workflow.on.length === 1 && workflow.on[0] === "workflow_call";
  }
  return (
    isMapping(workflow.on) &&
    Object.keys(workflow.on).length === 1 &&
    Object.hasOwn(workflow.on, "workflow_call")
  );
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
  const missingInputs = Object.entries(declaredInputs)
    .filter(
      ([name, input]) =>
        isMapping(input) &&
        typeof input.required === "boolean" &&
        input.required &&
        !Object.hasOwn(inputs, name),
    )
    .map(([name]) => name);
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
  const missingSecrets = Object.entries(declaredSecrets)
    .filter(
      ([name, secret]) =>
        isMapping(secret) &&
        typeof secret.required === "boolean" &&
        secret.required &&
        !Object.hasOwn(secrets, name),
    )
    .map(([name]) => name);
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

function localWorkflowRoutingMode(record, policy, workflowIndex, visited = new Set()) {
  if (visited.has(record.file)) {
    return "internal-routing";
  }
  visited.add(record.file);
  let internalRouting = false;
  for (const job of Object.values(record.workflow.jobs)) {
    if (typeof job?.["runs-on"] === "string") {
      const runner = job["runs-on"];
      if (
        runner === policy.governedReusableRunnerInput.expression ||
        rawManagedLabel(runner, policy)
      ) {
        internalRouting = true;
      }
    }
    const external = reusableWorkflowContract(job?.uses, policy).contract;
    if (external?.routing === "runner-input") {
      internalRouting = true;
    }
    const local = parseLocalReusableWorkflowReference(job?.uses);
    if (local.file) {
      const nested = workflowIndex.get(local.file);
      if (
        !nested?.workflow ||
        localWorkflowRoutingMode(nested, policy, workflowIndex, visited) !== "hosted"
      ) {
        internalRouting = true;
      }
    }
  }
  visited.delete(record.file);

  const runnerDeclaration =
    record.workflow.on?.workflow_call?.inputs?.[policy.governedReusableRunnerInput.name];
  if (runnerDeclaration !== undefined && internalRouting) {
    const status = governedReusableRunnerStatus(record.workflow, policy);
    return status.approved ? "runner-input" : "invalid-runner-input";
  }
  return internalRouting ? "internal-routing" : "hosted";
}

export function localReusableWorkflowStatus(callerFile, job, policy, workflowIndex) {
  const reference = parseLocalReusableWorkflowReference(job?.uses);
  if (!reference.attempted) {
    return { isLocal: false, approved: false };
  }
  if (!reference.file) {
    return { isLocal: true, approved: false, reason: reference.reason };
  }
  const record = workflowIndex.get(reference.file);
  if (!record) {
    return {
      isLocal: true,
      approved: false,
      reason: `repository-local reusable workflow ${reference.file} does not exist`,
    };
  }
  if (!record.workflow) {
    return {
      isLocal: true,
      approved: false,
      reason: `repository-local reusable workflow ${reference.file} is not a parsed regular workflow file`,
    };
  }
  if (localCallReaches(reference.file, callerFile, workflowIndex)) {
    return {
      isLocal: true,
      approved: false,
      reason: `repository-local reusable workflow call creates a recursion cycle through ${reference.file}`,
    };
  }
  const mappingError = validateLocalCallMapping(job, record.workflow);
  if (mappingError) {
    return { isLocal: true, approved: false, reason: mappingError };
  }
  const routing = localWorkflowRoutingMode(record, policy, workflowIndex);
  if (routing === "invalid-runner-input") {
    return {
      isLocal: true,
      approved: false,
      reason:
        "repository-local runner-input workflows must use workflow_call exclusively and declare either the governed optional runner default or a required runner with no default",
    };
  }
  return {
    isLocal: true,
    approved: true,
    record,
    routing,
  };
}

function evaluateRunnerTargetValue(target, job, workflow, policy, { allowMatrix = false } = {}) {
  if (typeof target !== "string") {
    return {
      approved: false,
      kind: "invalid",
      reason: "runs-on (or a reusable workflow runner input) must be a governed string target",
    };
  }

  if (target === policy.governedReusableRunnerInput.expression) {
    const status = governedReusableRunnerStatus(workflow, policy);
    return {
      approved: status.approved,
      kind: status.approved ? "reusable-input" : "invalid",
      ...(status.reason ? { reason: status.reason } : {}),
    };
  }

  if (allowMatrix) {
    const matrix = hostedMatrixStatus(job, target, policy);
    if (matrix) {
      return {
        approved: matrix.approved,
        kind: matrix.approved ? "hosted-matrix" : "invalid",
        ...(matrix.reason ? { reason: matrix.reason } : {}),
      };
    }
  }

  if (target.includes("${{") || target.includes("}}")) {
    return {
      approved: false,
      kind: "invalid",
      reason: `runner expression ${JSON.stringify(target)} is not an approved routing contract`,
    };
  }
  if (policy.approvedManagedRunnerLabels.has(target)) {
    return { approved: true, kind: "managed-literal", label: target };
  }
  if (policy.approvedHostedRunnerLabels.has(target)) {
    return { approved: true, kind: "hosted-literal" };
  }
  return {
    approved: false,
    kind: "invalid",
    reason: `runner target ${JSON.stringify(target)} is not in the approved hosted-runner label allowlist`,
  };
}

export function secondaryRunnerTargetStatuses(job, workflow, policy, localCall, reusable) {
  if (localCall.approved || !reusable.approved || !reusable.contract.controlRunnerInput) {
    return [];
  }
  const inputName = reusable.contract.controlRunnerInput;
  const inputs = isMapping(job.with) ? job.with : {};
  const value = Object.hasOwn(inputs, inputName)
    ? inputs[inputName]
    : reusable.contract.controlRunnerInputDefault;
  if (value === undefined) {
    return [];
  }
  return [evaluateRunnerTargetValue(value, job, workflow, policy)];
}

export function runnerTargetStatus(job, workflow, policy, file, workflowIndex) {
  const local = localReusableWorkflowStatus(file, job, policy, workflowIndex);
  if (local.isLocal && !local.approved) {
    return { approved: false, kind: "invalid", reason: local.reason };
  }
  if (local.approved && local.routing === "hosted") {
    return { approved: true, kind: "hosted-local-reusable" };
  }
  if (local.approved && local.routing === "internal-routing") {
    return { approved: true, kind: "transparent-local-reusable" };
  }
  const reusable = reusableWorkflowStatus(job, policy, workflow);
  if (!local.approved && reusable.isReusable && !reusable.approved) {
    return { approved: false, kind: "invalid", reason: reusable.reason };
  }
  if (!local.approved && reusable.approved && reusable.contract.routing === "hosted-only") {
    return { approved: true, kind: "hosted-reusable" };
  }
  const target = local.approved
    ? job.with[policy.governedReusableRunnerInput.name]
    : reusable.approved
      ? Object.hasOwn(job.with ?? {}, reusable.contract.runnerInput)
        ? job.with[reusable.contract.runnerInput]
        : reusable.contract.runnerInputDefault
      : job?.["runs-on"];
  return evaluateRunnerTargetValue(target, job, workflow, policy, {
    allowMatrix: !local.approved && !reusable.approved,
  });
}

export function rawRunnerStrings(job, includeReusableInputs) {
  return stringsIn({
    matrix: job?.strategy?.matrix,
    reusableInputs: includeReusableInputs ? job?.with : undefined,
    runsOn: job?.["runs-on"],
  });
}
