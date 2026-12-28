import { CI_WORKFLOWS_REPOSITORY } from "../../github-actions-conventions/first-party-refs.mjs";

export const YAML_PARSE_OPTIONS = {
  maxAliasCount: 0,
  merge: false,
  prettyErrors: true,
  strict: true,
  uniqueKeys: true,
};

export const FULL_SHA = /^[0-9a-f]{40}$/i;
export const ACTIONS_LOCK_PATH = ".github/workflows/actions.lock";
export const MAIN_FLOAT_PREFIX = `${CI_WORKFLOWS_REPOSITORY}/`;
export const LOCAL_REUSABLE_WORKFLOW = /^(?:\.|\$)\/\.github\/workflows\/([A-Za-z0-9_.-]+\.ya?ml)$/;
export const EXACT_NAMED_SECRET_EXPRESSION = /^\$\{\{ secrets\.([A-Za-z_][A-Za-z0-9_]*) \}\}$/;

export const SWITCHOVER_MAX_DAYS = 90;
const DAY_MILLISECONDS = 86_400_000;

export function finding(rule, file, job, message) {
  return { rule, file, ...(job ? { job } : {}), message };
}

export function effectivePermissions(workflow, job) {
  return Object.hasOwn(job, "permissions") ? job.permissions : workflow.permissions;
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
