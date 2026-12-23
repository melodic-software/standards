import { isMapping } from "../policy-input.mjs";
import { finding } from "./constants.mjs";
import { externalCallError } from "./external-reusable.mjs";
import { localCallError, parseLocalReusableWorkflowReference } from "./local-reusable.mjs";

/** Findings for one job: a job that calls a reusable workflow must keep that workflow's contract. */
export function auditWorkflowJob({ file, workflow, jobId, job, policy, workflowIndex }) {
  if (!isMapping(job)) {
    return [finding("job-shape", file, jobId, "job must be a mapping")];
  }
  if (typeof job.uses !== "string") {
    return [];
  }
  const error = parseLocalReusableWorkflowReference(job.uses).attempted
    ? localCallError(file, job, workflowIndex)
    : externalCallError(job, policy, workflow);
  return error === undefined ? [] : [finding("runner-target-contract", file, jobId, error)];
}
