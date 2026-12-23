import { isMapping } from "../policy-input.mjs";
import { actionCallFindings } from "./action-calls.mjs";
import { finding } from "./constants.mjs";
import { externalCallError } from "./external-reusable.mjs";
import { localCallError, parseLocalReusableWorkflowReference } from "./local-reusable.mjs";

/** Findings for one job: it must keep the contract of the reusable workflow or shared actions it calls. */
export function auditWorkflowJob({ file, workflow, jobId, job, policy, workflowIndex }) {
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
  const error = parseLocalReusableWorkflowReference(job.uses).attempted
    ? localCallError(file, job, workflowIndex)
    : externalCallError(job, policy, workflow);
  return error === undefined ? [] : [finding("runner-target-contract", file, jobId, error)];
}
