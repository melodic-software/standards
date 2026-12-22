import { isMapping } from "../policy-input.mjs";
import {
  ALLOWED_FIRST_PARTY_FLOAT_REFS,
  effectivePermissions,
  FULL_SHA,
  MAIN_FLOAT_PREFIX,
  MATRIX_OUTPUT,
  secretRolesForMap,
} from "./constants.mjs";
import { exactMapsError, minimumPermissionShortfall } from "./maps-and-permissions.mjs";

export function parseReusableWorkflowReference(value) {
  if (typeof value !== "string") {
    return undefined;
  }
  const separator = value.lastIndexOf("@");
  if (separator < 1) {
    return undefined;
  }
  return { workflow: value.slice(0, separator), revision: value.slice(separator + 1) };
}

// An unlisted SHA is refused because GitHub serves a commit pushed to any fork under the parent repository path.
// https://docs.github.com/en/pull-requests/reference/forks
export function reusableWorkflowContract(uses, policy) {
  const parsed = parseReusableWorkflowReference(uses);
  const contract = parsed && policy.approvedReusableWorkflowContracts.get(parsed.workflow);
  if (!contract) {
    return { reason: "the reusable workflow path has no reviewed runner-input contract" };
  }
  const floats = parsed.workflow.startsWith(MAIN_FLOAT_PREFIX);
  if (floats && ALLOWED_FIRST_PARTY_FLOAT_REFS.has(parsed.revision)) {
    return { contract };
  }
  if (FULL_SHA.test(parsed.revision)) {
    if (contract.approvedShas.has(parsed.revision.toLowerCase())) {
      return { contract };
    }
    return {
      reason: `the reusable workflow ref @${parsed.revision} is not an approved commit for ${parsed.workflow}; use ${floats ? "@main or @stable" : "a SHA listed in its approvedShas"}`,
    };
  }
  return {
    reason: `the reusable workflow ref @${parsed.revision} is not approved; use ${floats ? "@main, @stable, or " : ""}an approved full commit SHA`,
  };
}

export function reusableWorkflowStatus(job, policy, workflow) {
  if (typeof job?.uses !== "string") {
    return { isReusable: false, approved: false };
  }
  const { contract, reason } = reusableWorkflowContract(job.uses, policy);
  if (!contract) {
    return { isReusable: true, approved: false, reason };
  }
  if (job.secrets === "inherit") {
    return {
      isReusable: true,
      approved: false,
      reason: "reviewed reusable workflows must not use secrets: inherit",
    };
  }
  const secrets = job.secrets === undefined ? {} : job.secrets;
  const secretError = exactMapsError(secrets, contract.allowedSecrets, "reusable workflow secrets");
  if (secretError) {
    return { isReusable: true, approved: false, reason: secretError };
  }
  const inputs = job.with === undefined ? {} : job.with;
  if (!isMapping(inputs)) {
    return {
      isReusable: true,
      approved: false,
      reason: "the reviewed reusable workflow inputs must be an explicit mapping",
    };
  }
  const unexpected = Object.keys(inputs).filter((name) => !contract.allowedInputs.has(name));
  if (unexpected.length > 0) {
    return {
      isReusable: true,
      approved: false,
      reason: `the reusable workflow call has inputs absent from its reviewed contract: ${unexpected.join(", ")}`,
    };
  }
  if (contract.routing === "hosted-only") {
    return { isReusable: true, approved: true, contract };
  }
  if (!Object.hasOwn(inputs, contract.runnerInput) && !contract.runnerInputDefault) {
    return {
      isReusable: true,
      approved: false,
      reason: `the reviewed reusable workflow must receive its ${contract.runnerInput} input explicitly`,
    };
  }
  if (
    contract.controlRunnerInput &&
    !Object.hasOwn(inputs, contract.controlRunnerInput) &&
    !contract.controlRunnerInputDefault
  ) {
    return {
      isReusable: true,
      approved: false,
      reason: `the reviewed reusable workflow must receive its ${contract.controlRunnerInput} input explicitly`,
    };
  }
  if (
    contract.role &&
    (Object.hasOwn(inputs, "role") || !contract.roleDefault) &&
    inputs.role !== contract.role
  ) {
    return {
      isReusable: true,
      approved: false,
      reason: `the reviewed reusable workflow must receive role: ${contract.role} as a literal`,
    };
  }
  if (contract.roles) {
    const hasRoleInput = Object.hasOwn(inputs, "role");
    const secretRoles = secretRolesForMap(secrets, contract.roles);
    if (hasRoleInput && (typeof inputs.role !== "string" || !contract.roles.has(inputs.role))) {
      return {
        isReusable: true,
        approved: false,
        reason: `the reviewed reusable workflow must receive role as a literal in ${[...contract.roles].join(", ")}`,
      };
    }
    if (
      secretRoles.size > 1 ||
      (secretRoles.size === 1 && (!hasRoleInput || !secretRoles.has(inputs.role)))
    ) {
      return {
        isReusable: true,
        approved: false,
        reason: `the reviewed reusable workflow role must match its role-scoped secrets (${[...secretRoles].join(", ")})`,
      };
    }
  }
  if (contract.allowedCallerPermissions) {
    const permissionError = exactMapsError(
      effectivePermissions(workflow, job),
      contract.allowedCallerPermissions,
      "reusable workflow caller permissions",
    );
    if (permissionError) {
      return { isReusable: true, approved: false, reason: permissionError };
    }
  }
  if (contract.minimumCallerPermissions) {
    const shortfall = minimumPermissionShortfall(
      effectivePermissions(workflow, job),
      contract.minimumCallerPermissions,
      "reusable workflow caller permissions",
    );
    if (shortfall) {
      return { isReusable: true, approved: false, reason: shortfall };
    }
  }
  return { isReusable: true, approved: true, contract };
}

export const GOVERNED_FORWARDED_RUNNER_INPUTS = new Map([
  ["agent-runner", `\${{ inputs.agent-runner }}`],
  ["control-runner", `\${{ inputs.control-runner }}`],
]);

export function governedRunnerInputNameForExpression(expression, policy) {
  if (expression === policy.governedReusableRunnerInput.expression) {
    return policy.governedReusableRunnerInput.name;
  }
  for (const [name, governedExpression] of GOVERNED_FORWARDED_RUNNER_INPUTS) {
    if (expression === governedExpression) {
      return name;
    }
  }
  return undefined;
}

export function governedReusableRunnerStatus(
  workflow,
  policy,
  inputName = policy.governedReusableRunnerInput.name,
) {
  const contract = policy.governedReusableRunnerInput;
  const expression =
    inputName === contract.name
      ? contract.expression
      : (GOVERNED_FORWARDED_RUNNER_INPUTS.get(inputName) ?? `\${{ inputs.${inputName} }}`);
  if (
    !isMapping(workflow.on) ||
    Object.keys(workflow.on).length !== 1 ||
    !Object.hasOwn(workflow.on, "workflow_call")
  ) {
    return {
      approved: false,
      reason: `${expression} is allowed only when workflow_call is the exclusive trigger`,
    };
  }
  const workflowCall = workflow.on.workflow_call;
  const declaration = workflowCall?.inputs?.[inputName];
  if (!isMapping(declaration)) {
    return {
      approved: false,
      reason: `${expression} requires on.workflow_call.inputs.${inputName}`,
    };
  }
  const allowedDefaults = new Set([contract.default]);
  for (const label of policy.fallbackLabelAllowlist) {
    if (policy.approvedHostedRunnerLabels.has(label)) {
      allowedDefaults.add(label);
    }
  }
  const optionalDefault =
    declaration.type === "string" &&
    typeof declaration.default === "string" &&
    allowedDefaults.has(declaration.default) &&
    (declaration.required === undefined ||
      (typeof declaration.required === "boolean" && !declaration.required));
  const requiredNoDefault =
    declaration.type === "string" &&
    typeof declaration.required === "boolean" &&
    declaration.required &&
    !Object.hasOwn(declaration, "default");
  if (!optionalDefault && !requiredNoDefault) {
    return {
      approved: false,
      reason: `on.workflow_call.inputs.${inputName} must be either an optional string defaulting to ${[...allowedDefaults].join(" or ")} or a required string with no default`,
    };
  }
  return { approved: true, mode: requiredNoDefault ? "required" : "optional-default" };
}

function resolveMatrixEntryValue(entry, propertyPath) {
  let current = entry;
  for (const segment of propertyPath) {
    if (!isMapping(current) || !Object.hasOwn(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

export function hostedMatrixStatus(job, target, policy) {
  const match = MATRIX_OUTPUT.exec(target);
  if (!match) {
    return undefined;
  }
  const axis = match[1];
  if (!policy.hostedMatrixAxes.has(axis)) {
    return {
      approved: false,
      reason: `${target} is not an approved hosted-runner matrix expression`,
    };
  }
  const matrix = job.strategy?.matrix;
  if (!isMapping(matrix)) {
    return { approved: false, reason: `${target} requires a static strategy.matrix mapping` };
  }
  if (Object.hasOwn(matrix, "include") || Object.hasOwn(matrix, "exclude")) {
    return {
      approved: false,
      reason: `${target} cannot be proven hosted when matrix include/exclude is present`,
    };
  }
  const [rootAxis, ...propertyPath] = axis.split(".");
  const entries = matrix[rootAxis];
  if (
    !Array.isArray(entries) ||
    entries.length === 0 ||
    entries.some((entry) => {
      const value = resolveMatrixEntryValue(entry, propertyPath);
      return typeof value !== "string" || !policy.approvedHostedRunnerLabels.has(value);
    })
  ) {
    return {
      approved: false,
      reason: `${target} must resolve only from the approved hosted-runner label allowlist`,
    };
  }
  return { approved: true };
}
