import {
  allowedFirstPartyRefs,
  REUSABLE_WORKFLOW_REFS,
} from "../../github-actions-conventions/first-party-refs.mjs";
import { isMapping } from "../policy-input.mjs";
import {
  effectivePermissions,
  FULL_SHA,
  MAIN_FLOAT_PREFIX,
  secretRolesForMap,
} from "./constants.mjs";
import { exactMapsError, minimumPermissionShortfall } from "./maps-and-permissions.mjs";

const atRefs = (refs) => refs.map((ref) => `@${ref}`);

function parseReusableWorkflowReference(value) {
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
function reusableWorkflowContract(uses, policy) {
  const parsed = parseReusableWorkflowReference(uses);
  if (!parsed) {
    return {
      reason: `the reusable workflow call has no @ref. Fix: add ${atRefs(REUSABLE_WORKFLOW_REFS).join(" or ")} to a ${MAIN_FLOAT_PREFIX} workflow, or add a commit SHA from the approvedShas of its contract to any other. Not a fix: copying its steps into this repository`,
    };
  }
  const contract = policy.approvedReusableWorkflowContracts.get(parsed.workflow);
  if (!contract) {
    return {
      reason:
        "the reusable workflow path has no reviewed contract. Fix: call a workflow listed under approvedReusableWorkflowContracts in components/runner-policy/policy.json of melodic-software/standards, or have standards review this one and add its contract there. Not a fix: copying its steps into this repository, or pinning another commit",
    };
  }
  const allowedRefs = allowedFirstPartyRefs(parsed.workflow);
  if (allowedRefs.includes(parsed.revision)) {
    return { contract };
  }
  if (FULL_SHA.test(parsed.revision)) {
    if (contract.approvedShas.has(parsed.revision.toLowerCase())) {
      return { contract };
    }
    return {
      reason: `the reusable workflow ref @${parsed.revision} is not an approved commit for ${parsed.workflow}; use ${atRefs(allowedRefs).join(" or ") || "a SHA listed in its approvedShas"}`,
    };
  }
  const approvedRefs = atRefs(allowedRefs).join(", ");
  return {
    reason: `the reusable workflow ref @${parsed.revision} is not approved; use ${approvedRefs ? `${approvedRefs} or ` : ""}an approved full commit SHA`,
  };
}

function callerPermissionShortfall(workflow, job, contract) {
  if (!contract.minimumCallerPermissions) {
    return undefined;
  }
  return minimumPermissionShortfall(
    effectivePermissions(workflow, job),
    contract.minimumCallerPermissions,
    "reusable workflow caller permissions",
  );
}

function grantedWrites(permissions) {
  if (permissions === "write-all") {
    return "write-all";
  }
  const scopes = Object.entries(isMapping(permissions) ? permissions : {})
    .filter(([, access]) => access === "write")
    .map(([scope]) => `${scope}: write`);
  return scopes.length > 0 ? scopes.join(", ") : undefined;
}

function reviewedCallError(job, contract, workflow) {
  if (job.secrets === "inherit") {
    return "reviewed reusable workflows must not use secrets: inherit";
  }
  const secrets = job.secrets === undefined ? {} : job.secrets;
  const secretError = exactMapsError(secrets, contract.allowedSecrets, "reusable workflow secrets");
  if (secretError) {
    return secretError;
  }
  const inputs = job.with === undefined ? {} : job.with;
  if (!isMapping(inputs)) {
    return "the reviewed reusable workflow inputs must be an explicit mapping";
  }
  const unexpected = Object.keys(inputs).filter((name) => !contract.allowedInputs.has(name));
  if (unexpected.length > 0) {
    return `the reusable workflow call has inputs absent from its reviewed contract: ${unexpected.join(", ")}`;
  }
  if (
    contract.role &&
    (Object.hasOwn(inputs, "role") || !contract.roleDefault) &&
    inputs.role !== contract.role
  ) {
    return `the reviewed reusable workflow must receive role: ${contract.role} as a literal`;
  }
  if (contract.roles) {
    const hasRoleInput = Object.hasOwn(inputs, "role");
    const secretRoles = secretRolesForMap(secrets, contract.roles);
    if (hasRoleInput && (typeof inputs.role !== "string" || !contract.roles.has(inputs.role))) {
      return `the reviewed reusable workflow must receive role as a literal in ${[...contract.roles].join(", ")}`;
    }
    if (
      secretRoles.size > 1 ||
      (secretRoles.size === 1 && (!hasRoleInput || !secretRoles.has(inputs.role)))
    ) {
      return `the reviewed reusable workflow role must match its role-scoped secrets (${[...secretRoles].join(", ")})`;
    }
  }
  if (contract.allowedCallerPermissions) {
    const permissionError = exactMapsError(
      effectivePermissions(workflow, job),
      contract.allowedCallerPermissions,
      "reusable workflow caller permissions",
    );
    if (permissionError) {
      return permissionError;
    }
  } else {
    const writes = grantedWrites(effectivePermissions(workflow, job));
    if (writes) {
      return `the reviewed contract lists no write permission, so the caller must not grant ${writes}`;
    }
  }
  return callerPermissionShortfall(workflow, job, contract);
}

export function externalCallError(job, policy, workflow) {
  const { contract, reason } = reusableWorkflowContract(job.uses, policy);
  return contract ? reviewedCallError(job, contract, workflow) : reason;
}
