import { isMapping } from "../policy-input.mjs";
import { finding, HOSTED_TARGET_KINDS, locallyRoutedTarget } from "./constants.mjs";
import { reusableWorkflowStatus } from "./external-reusable.mjs";
import { localReusableWorkflowStatus, runnerTargetStatus } from "./local-reusable.mjs";
import { permissionCapability } from "./maps-and-permissions.mjs";
import {
  privilegedHostedRequirement,
  structuralHostedRequirement,
} from "./privileged-requirements.mjs";

export function auditLocalPermissionFlow({
  localStatus,
  inherited,
  policy,
  workflowIndex,
  config,
  consumedExceptions,
  visited,
}) {
  const record = localStatus.record;
  const visitKey = `${record.file}\0${inherited}`;
  if (visited.has(visitKey)) {
    return [];
  }
  visited.add(visitKey);
  const findings = [];
  for (const [jobId, job] of Object.entries(record.workflow.jobs)) {
    if (!isMapping(job)) {
      continue;
    }
    const capability = permissionCapability(record.workflow, job, inherited);
    const nested = localReusableWorkflowStatus(record.file, job, policy, workflowIndex);
    if (nested.approved) {
      findings.push(
        ...auditLocalPermissionFlow({
          localStatus: nested,
          inherited: capability,
          policy,
          workflowIndex,
          config,
          consumedExceptions,
          visited,
        }),
      );
      continue;
    }

    const target = runnerTargetStatus(
      job,
      record.workflow,
      policy,
      nested,
      reusableWorkflowStatus(job, policy, record.workflow),
    );
    const localExecution =
      locallyRoutedTarget(target) ||
      target.kind === "reusable-input" ||
      target.kind === "transparent-local-reusable";
    if (localExecution && capability !== "read-only") {
      findings.push(
        finding(
          "local-reusable-permissions",
          record.file,
          jobId,
          "a locally routable called job can inherit write-capable caller permissions; declare an explicit read-only job permission mapping",
        ),
      );
      continue;
    }

    if (HOSTED_TARGET_KINDS.has(target.kind) && capability !== "read-only") {
      const declaredRequirement = privilegedHostedRequirement(record.workflow, job, target, policy);
      let requiredReason = "privileged-control-plane";
      if (declaredRequirement?.reason === "publication") {
        const structuralRequirement = structuralHostedRequirement(job);
        requiredReason = structuralRequirement ? structuralRequirement.reason : "publication";
      }
      const key = `${record.file}#${jobId}`;
      const exception = config.exceptions.get(key);
      if (exception) {
        consumedExceptions.add(key);
        if (exception.reason !== requiredReason) {
          findings.push(
            finding(
              "hosted-exception-category",
              record.file,
              jobId,
              `inherited write-capable caller permissions require exception reason ${requiredReason}, not ${exception.reason}`,
            ),
          );
        }
      } else {
        findings.push(
          finding(
            "hosted-exception-required",
            record.file,
            jobId,
            `a fixed-hosted called job inherits write-capable caller permissions and requires a ${requiredReason} exception`,
          ),
        );
      }
    }
  }
  return findings;
}
