export const CI_WORKFLOWS_REPOSITORY = "melodic-software/ci-workflows";
export const DEFAULT_BRANCH_REF = "main";
// https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0009-canary-shared-workflows-here-and-promote-a-v1-tag.md
export const CANARY_TAG_REF = "v1";

export const REUSABLE_WORKFLOW_PREFIX = `${CI_WORKFLOWS_REPOSITORY}/.github/workflows/`;
const ACTION_PREFIX = `${CI_WORKFLOWS_REPOSITORY}/.github/actions/`;
export const REUSABLE_WORKFLOW_REFS = Object.freeze([CANARY_TAG_REF]);
export const OWN_ACTION_REFS = Object.freeze([CANARY_TAG_REF, DEFAULT_BRANCH_REF]);

export function allowedFirstPartyRefs(usesPath) {
  if (usesPath.startsWith(REUSABLE_WORKFLOW_PREFIX)) return REUSABLE_WORKFLOW_REFS;
  return usesPath.startsWith(ACTION_PREFIX) ? OWN_ACTION_REFS : [];
}
