import { isMapping } from "../policy-input.mjs";

export const YAML_PARSE_OPTIONS = {
  maxAliasCount: 0,
  merge: false,
  prettyErrors: true,
  strict: true,
  uniqueKeys: true,
};

export const DEFAULT_CONFIG_PATH = ".github/runner-policy.json";
export const VALID_REPOSITORY_VISIBILITIES = new Set(["public", "private", "internal"]);

export function isMeteredVisibility(visibility) {
  return visibility !== "public";
}

export function defaultRepositoryConfig(visibility) {
  return Object.freeze({
    schemaVersion: 1,
    visibility,
    selfHostedCi: isMeteredVisibility(visibility),
    exceptions: Object.freeze({}),
  });
}

export const MATRIX_OUTPUT = /^\$\{\{ matrix\.([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*) }}$/;
export const MANAGED_RUNNER_EXPRESSION = /^\$\{\{ vars\.[A-Z][A-Z0-9_]* \|\| '([^']+)' \}\}$/;
export const FULL_SHA = /^[0-9a-f]{40}$/i;
export const LOCKFILE_COMMIT_SHA = /^(?:sha1-[0-9a-f]{40}|sha256-[0-9a-f]{64})$/i;
export const ACTIONS_LOCK_PATH = ".github/workflows/actions.lock";
export const MAIN_FLOAT_PREFIX = "melodic-software/ci-workflows/";
export const ALLOWED_FIRST_PARTY_FLOAT_REFS = new Set(["main", "stable"]);
export const LOCAL_REUSABLE_WORKFLOW = /^(?:\.|\$)\/\.github\/workflows\/([A-Za-z0-9_.-]+\.ya?ml)$/;
export const GITHUB_REPOSITORY =
  /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}\/[A-Za-z0-9_.-]+$/;
export const EXACT_GITHUB_TOKEN_EXPRESSIONS = new Set([
  `\${{ secrets.GITHUB_TOKEN }}`,
  `\${{ github.token }}`,
]);
export const EXACT_NAMED_SECRET_EXPRESSION = /^\$\{\{ secrets\.([A-Za-z_][A-Za-z0-9_]*) \}\}$/;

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

export function roleSecretPrefix(role) {
  return `${role.toUpperCase().replaceAll("-", "_")}_`;
}

export function secretRolesForMap(secrets, roles) {
  const matched = new Set();
  const roleEntries = [...roles].map((role) => [role, roleSecretPrefix(role)]);
  for (const [name, expression] of Object.entries(secrets)) {
    if (typeof expression !== "string") {
      continue;
    }
    for (const [role, prefix] of roleEntries) {
      if (expression === `\${{ secrets.${prefix}${name} }}`) {
        matched.add(role);
      }
    }
  }
  return matched;
}
