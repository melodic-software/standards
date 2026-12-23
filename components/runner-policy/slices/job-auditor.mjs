import { createHash } from "node:crypto";

import { ConfigurationError, isMapping } from "../policy-input.mjs";
import {
  finding,
  HOSTED_TARGET_KINDS,
  isMeteredVisibility,
  locallyRoutedTarget,
  rawManagedLabel,
} from "./constants.mjs";
import { reusableWorkflowContract, reusableWorkflowStatus } from "./external-reusable.mjs";
import { auditLocalPermissionFlow } from "./local-permission-flow.mjs";
import {
  isWorkflowCallExclusive,
  localReusableWorkflowStatus,
  rawRunnerStrings,
  runnerTargetStatus,
  secondaryRunnerTargetStatuses,
} from "./local-reusable.mjs";
import { permissionCapability } from "./maps-and-permissions.mjs";
import {
  governingHostedRequirement,
  privilegedHostedRequirement,
  structuralHostedRequirement,
} from "./privileged-requirements.mjs";

function selectPrivilegedHostedRequirement({
  workflow,
  job,
  targets,
  policy,
  localCall,
  grant,
  grantUsage,
  file,
  actionsLock,
}) {
  const targetsToCheck = targets.filter(
    (candidate, index) => index === 0 || locallyRoutedTarget(candidate),
  );
  let publicationRequirement;
  for (const [index, candidate] of targetsToCheck.entries()) {
    const requirement = privilegedHostedRequirement(workflow, job, candidate, policy, {
      localCall,
      grant,
      grantUsage: index === 0 ? grantUsage : undefined,
      file,
      actionsLock,
    });
    if (requirement === undefined) {
      continue;
    }
    if (requirement.reason === "publication") {
      publicationRequirement ??= requirement;
      continue;
    }
    return requirement;
  }
  return publicationRequirement;
}

function syncedCallerGrant(policy, key, source) {
  const grant = policy.syncedCallerGrants.get(key);
  if (grant === undefined || source === undefined) {
    return undefined;
  }
  return grant.sha256.includes(createHash("sha256").update(source).digest("hex"))
    ? grant
    : undefined;
}

export function auditWorkflowJob({
  file,
  workflow,
  jobId,
  job,
  policy,
  config,
  workflowIndex,
  actionsLock,
  localIncomingFiles,
  localPermissionVisits,
  consumedExceptions,
  consumedLocalRoutingGrants,
  consumedRequiredReusableCallInputs,
}) {
  const findings = [];
  if (!isMapping(job)) {
    findings.push(finding("job-shape", file, jobId, "job must be a mapping"));
    return findings;
  }
  const key = `${file}#${jobId}`;
  const exception = config.exceptions.get(key);
  const grant =
    config.localRoutingGrants.get(key) ??
    syncedCallerGrant(policy, key, workflowIndex.get(file)?.source);
  const requiredCallInputs = config.requiredReusableCallInputs.get(key);
  const localCall = localReusableWorkflowStatus(file, job, policy, workflowIndex);
  const reusable = reusableWorkflowStatus(job, policy, workflow);
  const target = runnerTargetStatus(job, workflow, policy, localCall, reusable);
  const secondaryTargets = secondaryRunnerTargetStatuses(
    job,
    workflow,
    policy,
    localCall,
    reusable,
  );
  const allTargets = [target, ...secondaryTargets];
  const runnerStrings = rawRunnerStrings(job);
  const routingEnabled = isMeteredVisibility(config.visibility) && config.selfHostedCi;
  const approvedManagedCallerTargets = new Set(
    routingEnabled
      ? allTargets
          .filter((item) => item.kind === "managed-literal" && item.approved)
          .map((item) => item.target)
      : [],
  );
  const seedLocalPermissionFlow =
    !isWorkflowCallExclusive(workflow) || !localIncomingFiles.has(file);
  if (routingEnabled && localCall.approved && seedLocalPermissionFlow) {
    findings.push(
      ...auditLocalPermissionFlow({
        localStatus: localCall,
        inherited: permissionCapability(workflow, job),
        policy,
        workflowIndex,
        config,
        consumedExceptions,
        visited: localPermissionVisits,
      }),
    );
  }
  const grantUsage = grant ? { unused: [] } : undefined;
  const privilegedHosted = routingEnabled
    ? selectPrivilegedHostedRequirement({
        workflow,
        job,
        targets: allTargets,
        policy,
        localCall,
        grant,
        grantUsage,
        file,
        actionsLock,
      })
    : undefined;
  const structuralHosted = structuralHostedRequirement(job);
  const hostedRequirement = governingHostedRequirement(privilegedHosted, structuralHosted);
  const hasLocallyRoutedTarget = allTargets.some((item) => locallyRoutedTarget(item));
  if (
    grant &&
    routingEnabled &&
    hasLocallyRoutedTarget &&
    typeof job.uses !== "string" &&
    !hostedRequirement
  ) {
    consumedLocalRoutingGrants.add(key);
    if (grantUsage.unused.length > 0) {
      findings.push(
        finding(
          "local-routing-grant-drift",
          file,
          jobId,
          `local-routing grant ${key} names ${grantUsage.unused.join(", ")} the job does not exercise; remove or narrow it`,
        ),
      );
    }
  }
  let hasForbiddenHostedLabel = false;
  let hasRawManagedLabel = false;

  for (const runner of runnerStrings) {
    const forbiddenLabel = [...policy.forbiddenHostedRunnerLabels].find((label) =>
      runner.toLowerCase().includes(label),
    );
    if (forbiddenLabel) {
      hasForbiddenHostedLabel = true;
      findings.push(
        finding(
          "explicit-hosted-runner",
          file,
          jobId,
          `${JSON.stringify(forbiddenLabel)} is forbidden; pin the hosted image explicitly (ubuntu-24.04)`,
        ),
      );
    }
  }

  // macOS runners are free only on a public repository and bill at the macOS rate on a private or internal one.
  // https://docs.github.com/en/billing/reference/actions-runner-pricing
  if (isMeteredVisibility(config.visibility)) {
    for (const runner of runnerStrings) {
      if (runner.split(/[\s,[\]"']+/).some((token) => /^macos(-|$)/i.test(token))) {
        findings.push(
          finding(
            "private-macos-runner",
            file,
            jobId,
            `${JSON.stringify(runner.trim())} is a macOS runner, which bills on ${config.visibility === "internal" ? "an internal" : "a private"} repository; macOS labels are public-only`,
          ),
        );
      }
    }
  }

  for (const runner of runnerStrings) {
    if (approvedManagedCallerTargets.has(runner)) {
      continue;
    }
    if (rawManagedLabel(runner, policy)) {
      hasRawManagedLabel = true;
      findings.push(
        finding(
          "raw-self-hosted-label",
          file,
          jobId,
          `raw managed runner target ${JSON.stringify(runner.trim())} is forbidden; name a label from policy.approvedManagedRunnerLabels or an expression from policy.approvedManagedRunnerExpressions`,
        ),
      );
    }
  }

  for (const evaluatedTarget of allTargets) {
    if (
      !evaluatedTarget.approved &&
      ((!hasForbiddenHostedLabel && !hasRawManagedLabel) || typeof job.uses === "string")
    ) {
      findings.push(finding("runner-target-contract", file, jobId, evaluatedTarget.reason));
    }
  }

  if (requiredCallInputs && reusable.isReusable && !localCall.isLocal) {
    consumedRequiredReusableCallInputs.add(key);
    const { contract } = reusableWorkflowContract(job.uses, policy);
    if (contract) {
      for (const name of requiredCallInputs.requiredInputs) {
        if (!contract.allowedInputs.has(name)) {
          throw new ConfigurationError(
            `requiredReusableCallInputs ${key} names input ${name}, which is not in the reviewed contract for ${job.uses}`,
          );
        }
      }
    }
    const inputs = job.with === undefined ? {} : job.with;
    const missingInputs = isMapping(inputs)
      ? requiredCallInputs.requiredInputs.filter((name) => !Object.hasOwn(inputs, name))
      : requiredCallInputs.requiredInputs;
    if (missingInputs.length > 0) {
      findings.push(
        finding(
          "required-reusable-call-input",
          file,
          jobId,
          `the reusable workflow call omits repository-required inputs: ${missingInputs.join(", ")} (configured at ${key})`,
        ),
      );
    }
  }

  if (hostedRequirement) {
    if (exception) {
      consumedExceptions.add(key);
      if (exception.reason !== hostedRequirement.reason) {
        findings.push(
          finding(
            "hosted-exception-category",
            file,
            jobId,
            `${hostedRequirement.description} requires exception reason ${hostedRequirement.reason}, not ${exception.reason}`,
          ),
        );
      }
    } else {
      findings.push(
        finding(
          "hosted-exception-required",
          file,
          jobId,
          `${hostedRequirement.description} requires a hosted exception with reason ${hostedRequirement.reason}`,
        ),
      );
    }
    if (allTargets.some((item) => !HOSTED_TARGET_KINDS.has(item.kind))) {
      findings.push(
        finding(
          hostedRequirement.rule,
          file,
          jobId,
          hostedRequirement.rule === "structural-hosted-only"
            ? `${hostedRequirement.description} cannot use fleet-label routing`
            : `${hostedRequirement.description} requires a reviewed localRoutingGrants entry or a hosted exception`,
        ),
      );
    }
  }

  if (!routingEnabled) {
    if (hasLocallyRoutedTarget) {
      findings.push(
        finding(
          config.visibility === "public"
            ? "public-self-hosted-routing"
            : "self-hosted-routing-disabled",
          file,
          jobId,
          "this repository is not permitted to route work to the managed local-runner fleet",
        ),
      );
    }
    return findings;
  }

  if (target.kind === "managed-literal" && target.approved) {
    const hasHostedControlTarget = secondaryTargets.some((item) => item.kind === "hosted-literal");
    const fixedRunsOn = reusable.approved ? reusable.contract.fixedRunsOn : undefined;
    if (!fixedRunsOn && !hasHostedControlTarget) {
      return findings;
    }
    if (!hostedRequirement) {
      if (!exception) {
        findings.push(
          finding(
            "hosted-exception-required",
            file,
            jobId,
            fixedRunsOn
              ? `${job.uses} runs jobs on GitHub-hosted ${[...fixedRunsOn].join(", ")} whatever runner it is given; declare ${key} in .github/runner-policy.json`
              : `eligible ${config.visibility} job passes a hosted control-runner target and must declare a fleet label or ${key} in .github/runner-policy.json`,
          ),
        );
        return findings;
      }
      consumedExceptions.add(key);
      const hostedCall = privilegedHostedRequirement(
        workflow,
        job,
        { kind: "hosted-reusable" },
        policy,
      );
      const requiredReason = governingHostedRequirement(hostedCall, structuralHosted)?.reason;
      if (requiredReason && exception.reason !== requiredReason) {
        findings.push(
          finding(
            "hosted-exception-category",
            file,
            jobId,
            fixedRunsOn
              ? `${job.uses} runs jobs on GitHub-hosted ${[...fixedRunsOn].join(", ")} and requires exception reason ${requiredReason}, not ${exception.reason}`
              : `hosted control-runner requires exception reason ${requiredReason}, not ${exception.reason}`,
          ),
        );
      }
    }
    return findings;
  }
  if (
    target.kind === "reusable-input" ||
    target.kind === "hosted-local-reusable" ||
    target.kind === "transparent-local-reusable"
  ) {
    return findings;
  }
  if (exception) {
    consumedExceptions.add(key);
  } else if (!hostedRequirement) {
    findings.push(
      finding(
        "hosted-exception-required",
        file,
        jobId,
        `eligible ${config.visibility} job must name the governed fleet label or declare ${key} in .github/runner-policy.json`,
      ),
    );
  }
  return findings;
}

export function inventoryDriftFindings(
  config,
  { consumedExceptions, consumedLocalRoutingGrants, consumedRequiredReusableCallInputs },
) {
  const findings = [];
  for (const [entries, consumed, rule, noun] of [
    [config.exceptions, consumedExceptions, "exception-inventory-drift", "exception"],
    [
      config.localRoutingGrants,
      consumedLocalRoutingGrants,
      "local-routing-grant-drift",
      "local-routing grant",
    ],
    [
      config.requiredReusableCallInputs,
      consumedRequiredReusableCallInputs,
      "required-reusable-call-input-drift",
      "requiredReusableCallInputs entry",
    ],
  ]) {
    for (const key of entries.keys()) {
      if (!consumed.has(key)) {
        findings.push(
          finding(
            rule,
            key.split("#", 1)[0],
            key.includes("#") ? key.slice(key.indexOf("#") + 1) : undefined,
            `configured ${noun} ${key} is unused; remove or correct it`,
          ),
        );
      }
    }
  }
  return findings;
}
