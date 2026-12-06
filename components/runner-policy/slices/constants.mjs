import { isMapping } from "../policy-input.mjs";

export const YAML_PARSE_OPTIONS = {
  maxAliasCount: 0,
  merge: false,
  prettyErrors: true,
  strict: true,
  uniqueKeys: true,
};

export const DEFAULT_CONFIG_PATH = ".github/runner-policy.json";
export const DEFAULT_PUBLIC_REPOSITORY_CONFIG = Object.freeze({
  schemaVersion: 1,
  visibility: "public",
  selfHostedCi: false,
  exceptions: Object.freeze({}),
});

export const MATRIX_OUTPUT = /^\$\{\{ matrix\.([A-Za-z0-9_-]+) }}$/;
export const FULL_SHA = /^[0-9a-f]{40}$/i;
export const LOCKFILE_COMMIT_SHA = /^(?:sha1-[0-9a-f]{40}|sha256-[0-9a-f]{64})$/i;
export const ACTIONS_LOCK_PATH = ".github/workflows/actions.lock";
export const MAIN_FLOAT_PREFIX = "melodic-software/ci-workflows/";
export const LOCAL_REUSABLE_WORKFLOW = /^(?:\.|\$)\/\.github\/workflows\/([A-Za-z0-9_.-]+\.ya?ml)$/;
export const GITHUB_REPOSITORY =
  /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}\/[A-Za-z0-9_.-]+$/;
export const EXACT_GITHUB_TOKEN_EXPRESSIONS = new Set([
  `\${{ secrets.GITHUB_TOKEN }}`,
  `\${{ github.token }}`,
]);
export const EXACT_NAMED_SECRET_EXPRESSION = /^\$\{\{ secrets\.([A-Za-z_][A-Za-z0-9_]*) \}\}$/;

export const VISIBILITY_SCOPED_REUSABLE_WORKFLOW_PATHS = new Set([
  "melodic-software/ci-workflows/.github/workflows/claude-review.yml",
  "melodic-software/ci-workflows/.github/workflows/claude-security-review.yml",
  "melodic-software/ci-workflows/.github/workflows/pr-review.yml",
  "melodic-software/ci-workflows/.github/workflows/pr-review-security.yml",
]);
export const PUBLIC_REPOSITORY_DENYLISTED_REUSABLE_INPUTS = new Set(["standards-ref"]);
export const PUBLIC_REPOSITORY_DENYLISTED_REUSABLE_SECRETS = new Set([
  "STANDARDS_REVIEW_APP_ID",
  "STANDARDS_REVIEW_APP_PRIVATE_KEY",
]);

export const HOSTED_TARGET_KINDS = new Set([
  "hosted-literal",
  "hosted-matrix",
  "hosted-reusable",
  "hosted-local-reusable",
]);

export const SWITCHOVER_MAX_DAYS = 90;
export const DAY_MILLISECONDS = 86_400_000;

export function finding(rule, file, job, message) {
  return { rule, file, ...(job ? { job } : {}), message };
}

export function stringsIn(value) {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringsIn);
  }
  if (isMapping(value)) {
    return Object.values(value).flatMap(stringsIn);
  }
  return [];
}

export function flattenSteps(steps) {
  if (!Array.isArray(steps)) {
    return [];
  }
  const result = [];
  for (const step of steps) {
    result.push(step);
    if (isMapping(step) && Array.isArray(step.parallel)) {
      result.push(...flattenSteps(step.parallel));
    }
  }
  return result;
}

export function effectivePermissions(workflow, job) {
  return Object.hasOwn(job, "permissions") ? job.permissions : workflow.permissions;
}

export function hasStaticallyReadOnlyPermissions(workflow, job) {
  const permissions = effectivePermissions(workflow, job);
  if (permissions === "read-all") {
    return true;
  }
  if (!isMapping(permissions)) {
    return false;
  }
  return Object.values(permissions).every((access) => access === "read" || access === "none");
}

export function rawManagedLabel(value, policy) {
  const trimmed = value.trim();
  if (trimmed.toLowerCase().includes("self-hosted")) {
    return true;
  }
  return policy.managedLabelRegexes.some((pattern) => pattern.test(trimmed));
}

export function locallyRoutedTarget(target) {
  return target?.kind === "managed-literal";
}

export function utcDay(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(text);
  if (match === null) {
    return undefined;
  }
  const milliseconds = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(milliseconds).toISOString().slice(0, 10) === text
    ? milliseconds / DAY_MILLISECONDS
    : undefined;
}
