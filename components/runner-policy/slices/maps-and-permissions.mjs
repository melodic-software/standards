import { ConfigurationError, isMapping } from "../policy-input.mjs";
import {
  EXACT_NAMED_SECRET_EXPRESSION,
  effectivePermissions,
  finding,
  hasStaticallyReadOnlyPermissions,
  roleSecretPrefix,
  SWITCHOVER_MAX_DAYS,
  secretRolesForMap,
  utcDay,
} from "./constants.mjs";

const PERMISSION_ACCESS_RANK = { none: 0, read: 1, write: 2 };

export function permissionCapability(workflow, job, inherited = "may-write") {
  const declaration = Object.hasOwn(job, "permissions")
    ? job.permissions
    : Object.hasOwn(workflow, "permissions")
      ? workflow.permissions
      : undefined;
  if (declaration === undefined) {
    return inherited;
  }
  const requestsOnlyRead =
    declaration === "read-all" ||
    (isMapping(declaration) &&
      Object.values(declaration).every((access) => access === "read" || access === "none"));
  if (requestsOnlyRead || inherited === "read-only") {
    return "read-only";
  }
  return "may-write";
}

function canonicalExpectation(expected) {
  return Array.isArray(expected)
    ? `one of ${JSON.stringify(expected)}`
    : `exactly ${JSON.stringify(expected)}`;
}

export function exactCanonicalMap(actual, required, optional, allowedNames, location) {
  if (!isMapping(actual)) {
    return `${location} must be an explicit mapping`;
  }
  const actualNames = Object.keys(actual);
  const unexpected = actualNames.filter((name) => !allowedNames.has(name));
  if (unexpected.length > 0) {
    return `${location} has unapproved properties: ${unexpected.join(", ")}`;
  }
  for (const [name, expected] of Object.entries(required)) {
    const allowed = Array.isArray(expected) ? expected : [expected];
    if (!allowed.includes(actual[name])) {
      return `${location}.${name} must be ${canonicalExpectation(expected)}`;
    }
  }
  for (const [name, expected] of Object.entries(optional)) {
    const allowed = Array.isArray(expected) ? expected : [expected];
    if (Object.hasOwn(actual, name) && !allowed.includes(actual[name])) {
      return `${location}.${name} must be ${canonicalExpectation(expected)}`;
    }
  }
  return undefined;
}

export function exactMapEntries(allowed, location) {
  if (allowed === undefined) {
    return [];
  }
  if (!Array.isArray(allowed)) {
    return [{ map: allowed, location }];
  }
  return allowed.map((map, index) => ({ map, location: `${location}[${index}]` }));
}

export function exactMapsError(actual, allowedMaps, location) {
  const errors = allowedMaps.map((map) =>
    exactCanonicalMap(actual, map, {}, new Set(Object.keys(map)), location),
  );
  if (errors.includes(undefined)) {
    return undefined;
  }
  if (errors.length === 1 || !isMapping(actual)) {
    return errors[0];
  }
  return `${location} must be exactly one of ${allowedMaps.map((map) => JSON.stringify(map)).join(", ")}`;
}

export function switchoverDeadline(contract, reference, field, maps) {
  const dateField = `${field}Until`;
  const location = `reusable workflow contract ${reference}.${dateField}`;
  if (field === "allowedSecrets" && contract.allowedSecretsMode === "alternatives") {
    if (maps.length < 2) {
      throw new ConfigurationError(
        `reusable workflow contract ${reference}.allowedSecretsMode "alternatives" requires allowedSecrets to list at least two maps`,
      );
    }
    if (Object.hasOwn(contract, dateField)) {
      throw new ConfigurationError(
        `${location} is forbidden when allowedSecretsMode is "alternatives"`,
      );
    }
    return undefined;
  }
  if (maps.length < 2) {
    if (Object.hasOwn(contract, dateField)) {
      throw new ConfigurationError(
        `${location} is allowed only while ${field} lists more than one map; remove it with the old map`,
      );
    }
    return undefined;
  }
  if (!Object.hasOwn(contract, dateField)) {
    throw new ConfigurationError(
      `${location} is required while ${field} lists more than one map: the date the old map is removed, at most ${SWITCHOVER_MAX_DAYS} days out`,
    );
  }
  const day = utcDay(contract[dateField]);
  if (day === undefined) {
    throw new ConfigurationError(`${location} must be a real calendar date (YYYY-MM-DD)`);
  }
  return Object.freeze({ field, dateField, date: contract[dateField], day });
}

export function switchoverFindings(contracts, today, policyFile) {
  const todayDay = utcDay(today);
  const expiredSwitchovers = [];
  const expiredSunsets = [];
  const tooFar = [];
  for (const [reference, contract] of contracts) {
    for (const { field, dateField, date, day } of contract.switchovers) {
      if (todayDay > day) {
        if (field === "allowedUntil") {
          expiredSunsets.push(`${reference} (${dateField} ${date})`);
        } else {
          expiredSwitchovers.push(`${reference}.${field} (${dateField} ${date})`);
        }
      } else if (day - todayDay > SWITCHOVER_MAX_DAYS) {
        tooFar.push(`${reference}.${dateField} ${date}`);
      }
    }
  }
  const findings = [];
  const expiryMessages = [];
  if (expiredSwitchovers.length > 0) {
    expiryMessages.push(
      `today (${today} UTC) is past the switchover date while more than one map is still listed; remove the old map and its date field: ${expiredSwitchovers.join(", ")}`,
    );
  }
  if (expiredSunsets.length > 0) {
    expiryMessages.push(
      `today (${today} UTC) is past the temporary bridge sunset date; retire and delete the bridge contract: ${expiredSunsets.join(", ")}`,
    );
  }
  if (expiryMessages.length > 0) {
    findings.push(
      finding("contract-switchover-expired", policyFile, undefined, expiryMessages.join("; ")),
    );
  }
  if (tooFar.length > 0) {
    findings.push(
      finding(
        "contract-switchover-window",
        policyFile,
        undefined,
        `a switchover date may be at most ${SWITCHOVER_MAX_DAYS} days after today (${today} UTC): ${tooFar.join(", ")}`,
      ),
    );
  }
  return findings;
}

function grantedPermissionAccess(permissions, scope) {
  if (permissions === "write-all") {
    return "write";
  }
  if (permissions === "read-all") {
    return "read";
  }
  const access = permissions[scope];
  return Object.hasOwn(PERMISSION_ACCESS_RANK, access) ? access : "none";
}

// A called workflow can only narrow the caller's token; omitted permissions resolve to unreadable defaults and fail closed.
// https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows
export function minimumPermissionShortfall(permissions, minimum, location) {
  if (permissions !== "read-all" && permissions !== "write-all" && !isMapping(permissions)) {
    return `${location} must be an explicit mapping, read-all, or write-all to prove the reviewed minimum ${JSON.stringify(minimum)}`;
  }
  for (const scope of Object.keys(minimum).sort((left, right) => left.localeCompare(right))) {
    const granted = grantedPermissionAccess(permissions, scope);
    if (PERMISSION_ACCESS_RANK[granted] < PERMISSION_ACCESS_RANK[minimum[scope]]) {
      return `${location}.${scope} must grant at least ${JSON.stringify(minimum[scope])}; the grant is ${JSON.stringify(granted)}`;
    }
  }
  return undefined;
}

export function privilegedControlPlane(description) {
  return { reason: "privileged-control-plane", description, rule: "privileged-hosted-only" };
}

export function permissionHostedRequirement(
  workflow,
  job,
  { requireExplicitReadOnly = false } = {},
) {
  const permissions = effectivePermissions(workflow, job);
  if (permissions === "write-all") {
    return privilegedControlPlane("write-all GITHUB_TOKEN permissions");
  }
  if (permissions === "read-all") {
    return undefined;
  }
  if (!isMapping(permissions)) {
    if (requireExplicitReadOnly) {
      return privilegedControlPlane(
        permissions === undefined
          ? "omitted GITHUB_TOKEN permissions with repository/organization-defined defaults"
          : "GITHUB_TOKEN permissions that are not explicitly read-only",
      );
    }
    return undefined;
  }
  const writable = Object.entries(permissions)
    .filter(([, access]) => access === "write")
    .map(([scope]) => scope)
    .sort((left, right) => left.localeCompare(right));
  if (writable.length === 0) {
    if (requireExplicitReadOnly && !hasStaticallyReadOnlyPermissions(workflow, job)) {
      return privilegedControlPlane("GITHUB_TOKEN permissions that are not explicitly read-only");
    }
    return undefined;
  }
  if (writable.length === 1 && writable[0] === "packages") {
    return {
      reason: "publication",
      description: "write GITHUB_TOKEN permissions (packages)",
      rule: "privileged-hosted-only",
    };
  }
  return privilegedControlPlane(`write GITHUB_TOKEN permissions (${writable.join(", ")})`);
}

function validateRoleScopedSecretMap(secrets, location, prefixes) {
  for (const [name, expression] of Object.entries(secrets)) {
    const expected = `\${{ secrets.${name} }}`;
    const allowed = new Set([
      expected,
      ...prefixes.map((prefix) => `\${{ secrets.${prefix}${name} }}`),
    ]);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name) || !allowed.has(expression)) {
      let suffix = "";
      if (prefixes.length === 1) {
        suffix = ` or ${JSON.stringify(`\${{ secrets.${prefixes[0]}${name} }}`)}`;
      } else if (prefixes.length > 1) {
        suffix = " or a declared-role secret expression";
      }
      throw new ConfigurationError(
        `${location}.${name} must be exactly ${JSON.stringify(expected)}${suffix} when allowedCallerPermissions is present`,
      );
    }
  }
}

export function validateContractRoleAndSecrets(contract, reference, secretMaps) {
  if (contract.role && contract.roles) {
    throw new ConfigurationError(
      `reusable workflow contract ${reference} must not declare both role and roles`,
    );
  }
  if ((contract.role || contract.roles) && !contract.allowedInputs.includes("role")) {
    const field = contract.role ? "role" : "roles";
    throw new ConfigurationError(
      `reusable workflow contract ${reference}.allowedInputs must include role when ${field} is declared`,
    );
  }
  if (contract.roleDefault && !contract.role) {
    throw new ConfigurationError(
      `reusable workflow contract ${reference}.roleDefault requires role to be declared`,
    );
  }
  const roles = contract.role ? [contract.role] : (contract.roles ?? []);
  if (roles.length > 0) {
    for (const { map: secrets, location } of secretMaps) {
      if (secretRolesForMap(secrets, roles).size > 1) {
        throw new ConfigurationError(`${location} must not mix secrets from multiple roles`);
      }
    }
  }
  if (Object.hasOwn(contract, "allowedCallerPermissions")) {
    const prefixes = roles.map(roleSecretPrefix);
    for (const { map: secrets, location } of secretMaps) {
      validateRoleScopedSecretMap(secrets, location, prefixes);
    }
  }
  for (const { map: secrets, location } of secretMaps) {
    for (const [name, expression] of Object.entries(secrets)) {
      if (typeof expression !== "string" || !EXACT_NAMED_SECRET_EXPRESSION.test(expression)) {
        throw new ConfigurationError(
          `${location}.${name} must be exactly one whole \${{ secrets.<NAME> }} expression`,
        );
      }
    }
  }
}
