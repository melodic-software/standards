import { isMapping } from "../policy-input.mjs";
import {
  ACTIONS_LOCK_PATH,
  EXACT_GITHUB_TOKEN_EXPRESSIONS,
  EXACT_NAMED_SECRET_EXPRESSION,
  effectivePermissions,
  FULL_SHA,
  flattenSteps,
  hasStaticallyReadOnlyPermissions,
  LOCKFILE_COMMIT_SHA,
  locallyRoutedTarget,
} from "./constants.mjs";
import {
  conditionContainsCredentialReference,
  containsCredentialExpression,
} from "./expression-scanner.mjs";
import { parseReusableWorkflowReference, reusableWorkflowStatus } from "./external-reusable.mjs";
import {
  exactCanonicalMap,
  permissionHostedRequirement,
  privilegedControlPlane,
} from "./maps-and-permissions.mjs";

function grantedSecretName(value, secretNames) {
  const match = EXACT_NAMED_SECRET_EXPRESSION.exec(value);
  return match !== null && secretNames.has(match[1]) ? match[1] : undefined;
}

function isActionLockedInWorkflow(actionsLock, file, uses) {
  if (
    !actionsLock?.present ||
    actionsLock.error ||
    !isMapping(actionsLock.lock) ||
    typeof file !== "string" ||
    typeof uses !== "string"
  ) {
    return false;
  }
  const { workflows, dependencies } = actionsLock.lock;
  if (!isMapping(workflows) || !isMapping(dependencies)) {
    return false;
  }
  const workflowEntries = workflows[file];
  if (!Array.isArray(workflowEntries)) {
    return false;
  }
  const target = uses.toLowerCase();
  const expectedRef = parseReusableWorkflowReference(uses)?.revision;
  if (expectedRef === undefined) {
    return false;
  }
  for (const entry of workflowEntries) {
    if (typeof entry !== "string" || entry.toLowerCase() !== target) {
      continue;
    }
    const dependency = dependencies[entry];
    if (
      isMapping(dependency) &&
      typeof dependency.commit === "string" &&
      LOCKFILE_COMMIT_SHA.test(dependency.commit) &&
      typeof dependency.ref === "string" &&
      dependency.ref === expectedRef
    ) {
      return true;
    }
  }
  return false;
}

function localCredentialRequirement(
  workflow,
  job,
  grantAllowance,
  { admitGitHubToken = false } = {},
) {
  if (containsCredentialExpression(workflow.env)) {
    return "a credential expression in workflow-level env";
  }
  const { steps, if: jobCondition, ...jobWithoutSteps } = job;
  if (conditionContainsCredentialReference(jobCondition)) {
    return "a credential expression in a job condition";
  }
  const { env: jobEnv, ...jobOutsideEnv } = jobWithoutSteps;
  if (
    containsCredentialExpression(grantAllowance === undefined ? jobWithoutSteps : jobOutsideEnv)
  ) {
    return "a credential expression outside a narrow step env/with value";
  }
  const readOnly = hasStaticallyReadOnlyPermissions(workflow, job);
  const credentialMappingRequirement = (mapping) => {
    if (!isMapping(mapping)) {
      if (containsCredentialExpression(mapping)) {
        return "a transformed or indirect credential expression";
      }
      return undefined;
    }
    for (const value of Object.values(mapping)) {
      if (!containsCredentialExpression(value)) {
        continue;
      }
      if (
        typeof value === "string" &&
        EXACT_GITHUB_TOKEN_EXPRESSIONS.has(value) &&
        (readOnly || grantAllowance !== undefined || admitGitHubToken)
      ) {
        continue;
      }
      const grantedName =
        grantAllowance !== undefined && typeof value === "string"
          ? grantedSecretName(value, grantAllowance.secretNames)
          : undefined;
      if (grantedName !== undefined) {
        grantAllowance.usedSecretNames.add(grantedName);
        continue;
      }
      return EXACT_GITHUB_TOKEN_EXPRESSIONS.has(value)
        ? "GitHub-provided token use without statically read-only permissions"
        : "an unapproved or transformed credential expression";
    }
    return undefined;
  };
  if (grantAllowance !== undefined && jobEnv !== undefined) {
    const jobEnvRequirement = credentialMappingRequirement(jobEnv);
    if (jobEnvRequirement) {
      return jobEnvRequirement;
    }
  }
  if (!Array.isArray(steps)) {
    return undefined;
  }
  for (const step of flattenSteps(steps)) {
    if (!isMapping(step)) {
      if (containsCredentialExpression(step)) {
        return "a credential expression outside a narrow step env/with value";
      }
      continue;
    }
    const { env, if: stepCondition, with: inputs, ...rest } = step;
    const stepWithoutCredentialMappings = Array.isArray(step.parallel)
      ? Object.fromEntries(Object.entries(rest).filter(([name]) => name !== "parallel"))
      : rest;
    if (conditionContainsCredentialReference(stepCondition)) {
      return "a credential expression in a step condition";
    }
    if (containsCredentialExpression(stepWithoutCredentialMappings)) {
      return "a credential expression outside a narrow step env/with value";
    }
    for (const mapping of [env, inputs]) {
      const requirement = credentialMappingRequirement(mapping);
      if (requirement) {
        return requirement;
      }
    }
  }
  return undefined;
}

function credentialActionUses(step, policy) {
  if (!isMapping(step) || typeof step.uses !== "string") {
    return undefined;
  }
  const action = step.uses.split("@", 1)[0].toLowerCase();
  return policy.localCredentialActions.has(action) ? step.uses : undefined;
}

function withoutSecrets(job) {
  return Object.fromEntries(Object.entries(job).filter(([name]) => name !== "secrets"));
}

export function privilegedHostedRequirement(
  workflow,
  job,
  target,
  policy,
  { localCall, grant, grantUsage, file, actionsLock } = {},
) {
  const reusable = reusableWorkflowStatus(job, policy, workflow);
  const reviewedCallerPermissions =
    locallyRoutedTarget(target) &&
    reusable.approved &&
    reusable.contract.allowedCallerPermissions !== undefined;
  const reviewedSecretBoundary = locallyRoutedTarget(target) && reusable.approved;
  const grantApplies =
    grant !== undefined && locallyRoutedTarget(target) && typeof job.uses !== "string";
  let publicationRequirement;
  if (grantApplies) {
    const permissionError = exactCanonicalMap(
      effectivePermissions(workflow, job),
      grant.permissions,
      "job permissions",
    );
    if (permissionError) {
      return privilegedControlPlane(
        `GITHUB_TOKEN permissions outside the reviewed local-routing grant (${permissionError})`,
      );
    }
  } else {
    const permissionRequirement =
      localCall?.approved || reviewedCallerPermissions
        ? undefined
        : permissionHostedRequirement(workflow, job, {
            requireExplicitReadOnly: locallyRoutedTarget(target),
          });
    if (permissionRequirement?.reason === "publication") {
      publicationRequirement = permissionRequirement;
    } else if (permissionRequirement) {
      return permissionRequirement;
    }
  }

  if (target?.kind === "hosted-reusable") {
    if (publicationRequirement === undefined) {
      return undefined;
    }
    const callerCredentialRequirement = localCredentialRequirement(
      workflow,
      withoutSecrets(job),
      undefined,
      { admitGitHubToken: true },
    );
    if (callerCredentialRequirement) {
      return privilegedControlPlane(callerCredentialRequirement);
    }
    return publicationRequirement;
  }

  if (
    grantApplies &&
    Object.hasOwn(grant, "environment") &&
    job.environment !== grant.environment
  ) {
    return privilegedControlPlane(
      "a deployment environment declaration that does not match the reviewed local-routing grant",
    );
  }
  if (
    Object.hasOwn(job, "environment") &&
    !(grantApplies && job.environment === grant.environment)
  ) {
    return privilegedControlPlane(
      grantApplies
        ? "a deployment environment outside the reviewed local-routing grant"
        : "a deployment environment",
    );
  }

  const grantAllowance = grantApplies
    ? { secretNames: new Set(grant.secrets ?? []), usedSecretNames: new Set() }
    : undefined;
  const credentialRequirement = localCredentialRequirement(
    workflow,
    reviewedSecretBoundary ? withoutSecrets(job) : job,
    grantAllowance,
    { admitGitHubToken: publicationRequirement !== undefined },
  );
  if (credentialRequirement) {
    return privilegedControlPlane(credentialRequirement);
  }

  const usedCredentialActions = new Set();
  for (const step of flattenSteps(job.steps)) {
    const uses = credentialActionUses(step, policy);
    if (uses === undefined) {
      continue;
    }
    const reference = uses.toLowerCase();
    if (!(grantApplies && (grant.credentialActions ?? []).includes(reference))) {
      return privilegedControlPlane(
        `credential-minting action ${uses.split("@", 1)[0].toLowerCase()}`,
      );
    }
    if (
      !FULL_SHA.test(parseReusableWorkflowReference(uses)?.revision ?? "") &&
      actionsLock?.present &&
      !isActionLockedInWorkflow(actionsLock, file, uses)
    ) {
      return privilegedControlPlane(
        `credential-minting action ${reference} without a matching full-SHA entry in ${ACTIONS_LOCK_PATH}`,
      );
    }
    usedCredentialActions.add(reference);
  }

  if (grantApplies && grantUsage !== undefined) {
    grantUsage.unused = [
      ...(grant.secrets ?? [])
        .filter((name) => !grantAllowance.usedSecretNames.has(name))
        .map((name) => `secret ${name}`),
      ...(grant.credentialActions ?? [])
        .filter((action) => !usedCredentialActions.has(action))
        .map((action) => `credential-minting action ${action}`),
    ];
  }

  return publicationRequirement;
}

export function structuralHostedRequirement(job) {
  const hasJobContainer = Object.hasOwn(job, "container");
  const hasServices = Object.hasOwn(job, "services");
  if (!hasJobContainer && !hasServices) {
    return undefined;
  }
  if (hasJobContainer) {
    return {
      reason: "job-container",
      description: hasServices ? "job container and services" : "job container",
      rule: "structural-hosted-only",
    };
  }
  return {
    reason: "service-container",
    description: "services",
    rule: "structural-hosted-only",
  };
}

export function governingHostedRequirement(privileged, structural) {
  return privileged?.reason === "publication"
    ? (structural ?? privileged)
    : (privileged ?? structural);
}
