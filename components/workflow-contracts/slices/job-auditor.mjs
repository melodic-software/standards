import { isMapping } from "../policy-input.mjs";
import { actionCallFindings } from "./action-calls.mjs";
import { finding } from "./constants.mjs";
import { externalCallError } from "./external-reusable.mjs";

const isLocalCall = (uses) => uses.startsWith("./") || uses.startsWith("$/");

export function auditWorkflowJob({ file, workflow, jobId, job, policy }) {
  if (!isMapping(job)) {
    return [finding("job-shape", file, jobId, "job must be a mapping")];
  }
  if (typeof job.uses !== "string") {
    return actionCallFindings({
      file,
      jobId,
      scope: job,
      steps: job.steps,
      contracts: policy.approvedActionContracts,
    });
  }
  const error = isLocalCall(job.uses) ? undefined : externalCallError(job, policy, workflow);
  return error === undefined ? [] : [finding("reusable-workflow-contract", file, jobId, error)];
}
