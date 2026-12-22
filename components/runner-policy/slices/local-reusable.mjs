import { isMapping } from "../policy-input.mjs";
import { LOCAL_REUSABLE_WORKFLOW, rawManagedLabel, stringsIn } from "./constants.mjs";
import {
  GOVERNED_FORWARDED_RUNNER_INPUTS,
  governedReusableRunnerStatus,
  governedRunnerInputNameForExpression,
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

function workflowDeclaredRunnerInputs(workflow, policy) {
  const inputs = workflow.on?.workflow_call?.inputs;
  if (!isMapping(inputs)) {
    return [];
  }
  const candidates = [
    policy.governedReusableRunnerInput.name,
    ...GOVERNED_FORWARDED_RUNNER_INPUTS.keys(),
  ];
  return candidates.filter((name) => Object.hasOwn(inputs, name));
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
        governedRunnerInputNameForExpression(runner, policy) !== undefined ||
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

  const declaredRunnerInputs = workflowDeclaredRunnerInputs(record.workflow, policy);
  if (declaredRunnerInputs.length > 0 && internalRouting) {
    const allApproved = declaredRunnerInputs.every(
      (inputName) => governedReusableRunnerStatus(record.workflow, policy, inputName).approved,
    );
    return allApproved ? "runner-input" : "invalid-runner-input";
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

  const forwardedInputName = governedRunnerInputNameForExpression(target, policy);
  if (forwardedInputName !== undefined) {
    const status = governedReusableRunnerStatus(workflow, policy, forwardedInputName);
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

  if (
    policy.approvedManagedRunnerLabels.has(target) ||
    policy.approvedManagedRunnerExpressions.has(target)
  ) {
    return { approved: true, kind: "managed-literal", target };
  }
  if (target.includes("${{") || target.includes("}}")) {
    return {
      approved: false,
      kind: "invalid",
      reason: `runner expression ${JSON.stringify(target)} is not an approved routing contract`,
    };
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

function resolveDeclaredInputTarget({ inputs, declaredInputs, defaultValue, inputName }) {
  if (Object.hasOwn(inputs, inputName)) {
    return { present: true, value: inputs[inputName] };
  }
  const declarationDefault = declaredInputs?.[inputName]?.default;
  if (typeof declarationDefault === "string") {
    return { present: true, value: declarationDefault };
  }
  if (defaultValue !== undefined) {
    return { present: true, value: defaultValue };
  }
  return { present: false, value: undefined };
}

function evaluateResolvedRunnerInput(resolved, inputName, job, workflow, policy) {
  if (!resolved.present) {
    return {
      approved: false,
      kind: "invalid",
      reason: `the reviewed reusable workflow must receive its ${inputName} input explicitly`,
    };
  }
  return evaluateRunnerTargetValue(resolved.value, job, workflow, policy);
}

export function secondaryRunnerTargetStatuses(job, workflow, policy, localCall, reusable) {
  const inputs = isMapping(job.with) ? job.with : {};
  if (localCall.approved) {
    if (localCall.routing !== "runner-input") {
      return [];
    }
    const secondaryNames = workflowDeclaredRunnerInputs(localCall.record.workflow, policy).slice(1);
    const declaredInputs = localCall.record.workflow.on?.workflow_call?.inputs;
    return secondaryNames.map((inputName) =>
      evaluateResolvedRunnerInput(
        resolveDeclaredInputTarget({ inputs, declaredInputs, inputName }),
        inputName,
        job,
        workflow,
        policy,
      ),
    );
  }
  if (!reusable.approved || !reusable.contract.controlRunnerInput) {
    return [];
  }
  const inputName = reusable.contract.controlRunnerInput;
  const resolved = resolveDeclaredInputTarget({
    inputs,
    defaultValue: reusable.contract.controlRunnerInputDefault,
    inputName,
  });
  return [evaluateResolvedRunnerInput(resolved, inputName, job, workflow, policy)];
}

function resolvePrimaryTargetValue(job, local, reusable, policy, inputs) {
  if (local.approved) {
    const [primaryInputName] = workflowDeclaredRunnerInputs(local.record.workflow, policy);
    const inputName = primaryInputName ?? policy.governedReusableRunnerInput.name;
    const resolved = resolveDeclaredInputTarget({
      inputs,
      declaredInputs: local.record.workflow.on?.workflow_call?.inputs,
      inputName,
    });
    return {
      isLocalInput: true,
      inputName,
      resolved,
    };
  }
  const value = reusable.approved
    ? Object.hasOwn(inputs, reusable.contract.runnerInput)
      ? inputs[reusable.contract.runnerInput]
      : reusable.contract.runnerInputDefault
    : job?.["runs-on"];
  return { isLocalInput: false, value };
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
  const inputs = isMapping(job.with) ? job.with : {};
  const primary = resolvePrimaryTargetValue(job, local, reusable, policy, inputs);
  if (primary.isLocalInput) {
    return evaluateResolvedRunnerInput(primary.resolved, primary.inputName, job, workflow, policy);
  }
  return evaluateRunnerTargetValue(primary.value, job, workflow, policy, {
    allowMatrix: !reusable.approved,
  });
}

export function rawRunnerStrings(job, includeReusableInputs) {
  return stringsIn({
    matrix: job?.strategy?.matrix,
    reusableInputs: includeReusableInputs ? job?.with : undefined,
    runsOn: job?.["runs-on"],
  });
}
