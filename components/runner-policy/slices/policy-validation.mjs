import { readFile } from "node:fs/promises";
import path from "node:path";

import Ajv2020 from "ajv/dist/2020.js";

import { ConfigurationError, jsonPointerLocation, parseUniqueJson } from "../policy-input.mjs";
import { EXACT_NAMED_SECRET_EXPRESSION, MATRIX_OUTPUT, utcDay } from "./constants.mjs";
import {
  exactMapEntries,
  minimumPermissionShortfall,
  switchoverDeadline,
} from "./maps-and-permissions.mjs";

const COMPONENT_DIRECTORY = path.resolve(import.meta.dirname, "..");
const POLICY_SCHEMA_PATH = path.join(COMPONENT_DIRECTORY, "policy.schema.json");
const REPOSITORY_POLICY_SCHEMA_PATH = path.join(
  COMPONENT_DIRECTORY,
  "repository-policy.schema.json",
);
const POLICY_SCHEMA = parseUniqueJson(
  await readFile(POLICY_SCHEMA_PATH, "utf8"),
  `policy schema at ${POLICY_SCHEMA_PATH}`,
);
const REPOSITORY_POLICY_SCHEMA = parseUniqueJson(
  await readFile(REPOSITORY_POLICY_SCHEMA_PATH, "utf8"),
  `repository policy schema at ${REPOSITORY_POLICY_SCHEMA_PATH}`,
);
const SCHEMA_VALIDATOR = new Ajv2020({
  allErrors: false,
  strict: true,
  validateFormats: false,
});
const validatePolicyStructure = SCHEMA_VALIDATOR.compile(POLICY_SCHEMA);
const validateRepositoryPolicyStructure = SCHEMA_VALIDATOR.compile(REPOSITORY_POLICY_SCHEMA);

function validateStructure(value, validator, location) {
  if (validator(value)) {
    return;
  }
  const [error] = validator.errors;
  let errorLocation = jsonPointerLocation(location, error.instancePath);
  if (error.keyword === "additionalProperties") {
    errorLocation += `.${error.params.additionalProperty}`;
  } else if (error.propertyName !== undefined) {
    errorLocation += `.${error.propertyName}`;
  }
  throw new ConfigurationError(`${errorLocation} ${error.message}`);
}

export function validatePolicy(value) {
  validateStructure(value, validatePolicyStructure, "policy");

  const approvedHostedRunnerLabels = new Set(value.approvedHostedRunnerLabels);
  const forbiddenHostedRunnerLabels = new Set(
    value.forbiddenHostedRunnerLabels.map((label) => label.toLowerCase()),
  );
  const knownGitHubHostedRunnerLabels = new Set([
    ...value.approvedHostedRunnerLabels.map((label) => label.toLowerCase()),
    ...forbiddenHostedRunnerLabels,
  ]);

  const managedLabelRegexes = value.managedLabelPatterns.map((pattern, index) => {
    try {
      return new RegExp(pattern, "i");
    } catch (error) {
      throw new ConfigurationError(
        `policy.managedLabelPatterns[${index}] is not a valid regular expression: ${error.message}`,
      );
    }
  });

  const approvedManagedRunnerLabels = new Set(value.approvedManagedRunnerLabels);
  for (const label of approvedManagedRunnerLabels) {
    if (label !== label.trim()) {
      throw new ConfigurationError(
        `policy.approvedManagedRunnerLabels entry ${JSON.stringify(label)} must not carry surrounding whitespace`,
      );
    }
    if (knownGitHubHostedRunnerLabels.has(label.toLowerCase())) {
      throw new ConfigurationError(
        `policy.approvedManagedRunnerLabels entry ${JSON.stringify(label)} is a GitHub-hosted runner label`,
      );
    }
    if (!managedLabelRegexes.some((pattern) => pattern.test(label))) {
      throw new ConfigurationError(
        `policy.approvedManagedRunnerLabels entry ${JSON.stringify(label)} must match a managed label pattern`,
      );
    }
  }

  const TEMPORARY_GATE_EXPAND_BRIDGE_WORKFLOW =
    "melodic-software/ci-workflows/.github/workflows/_factory-gate.yml";
  const approvedReusableWorkflowContracts = new Map();
  for (const [reference, contract] of Object.entries(value.approvedReusableWorkflowContracts)) {
    if (
      /\/_[^/]+\.ya?ml$/u.test(reference) &&
      reference !== TEMPORARY_GATE_EXPAND_BRIDGE_WORKFLOW
    ) {
      throw new ConfigurationError(
        `reusable workflow contract ${reference} must not expose a private _-prefixed workflow`,
      );
    }
    if (
      reference === TEMPORARY_GATE_EXPAND_BRIDGE_WORKFLOW &&
      !Object.hasOwn(contract, "allowedUntil")
    ) {
      throw new ConfigurationError(
        `reusable workflow contract ${reference}.allowedUntil is required on the temporary _factory-gate.yml bridge`,
      );
    }
    const callerPermissionMaps = exactMapEntries(
      contract.allowedCallerPermissions,
      `reusable workflow contract ${reference}.allowedCallerPermissions`,
    );
    const secretMaps = exactMapEntries(
      contract.allowedSecrets,
      `reusable workflow contract ${reference}.allowedSecrets`,
    );
    const switchovers = [
      switchoverDeadline(contract, reference, "allowedSecrets", secretMaps),
      switchoverDeadline(contract, reference, "allowedCallerPermissions", callerPermissionMaps),
    ].filter((switchover) => switchover !== undefined);
    if (Object.hasOwn(contract, "allowedUntil")) {
      const day = utcDay(contract.allowedUntil);
      if (day === undefined) {
        throw new ConfigurationError(
          `reusable workflow contract ${reference}.allowedUntil must be a real calendar date (YYYY-MM-DD)`,
        );
      }
      switchovers.push(
        Object.freeze({
          field: "allowedUntil",
          dateField: "allowedUntil",
          date: contract.allowedUntil,
          day,
        }),
      );
    }
    if (contract.routing === "runner-input") {
      if (!contract.allowedInputs.includes(contract.runnerInput)) {
        throw new ConfigurationError(
          `reusable workflow contract ${reference}.allowedInputs must include ${contract.runnerInput}`,
        );
      }
      if (
        Object.hasOwn(contract, "runnerInputDefault") &&
        !approvedHostedRunnerLabels.has(contract.runnerInputDefault)
      ) {
        throw new ConfigurationError(
          `reusable workflow contract ${reference}.runnerInputDefault must be an approved hosted runner label`,
        );
      }
      if (
        contract.controlRunnerInput &&
        !contract.allowedInputs.includes(contract.controlRunnerInput)
      ) {
        throw new ConfigurationError(
          `reusable workflow contract ${reference}.allowedInputs must include ${contract.controlRunnerInput}`,
        );
      }
      if (Object.hasOwn(contract, "controlRunnerInputDefault") && !contract.controlRunnerInput) {
        throw new ConfigurationError(
          `reusable workflow contract ${reference}.controlRunnerInputDefault requires controlRunnerInput to be declared`,
        );
      }
      if (
        Object.hasOwn(contract, "controlRunnerInputDefault") &&
        !approvedHostedRunnerLabels.has(contract.controlRunnerInputDefault)
      ) {
        throw new ConfigurationError(
          `reusable workflow contract ${reference}.controlRunnerInputDefault must be an approved hosted runner label`,
        );
      }
      for (const { map: permissions, location } of callerPermissionMaps) {
        if (!Object.values(permissions).includes("write")) {
          throw new ConfigurationError(`${location} must include at least one write permission`);
        }
      }
      // A floor may only require read: GitHub downgrades write grants to read on forked pull requests.
      // https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions
      if (Object.hasOwn(contract, "minimumCallerPermissions")) {
        const writeScopes = Object.entries(contract.minimumCallerPermissions)
          .filter(([, access]) => access !== "read")
          .map(([scope]) => scope)
          .sort((left, right) => left.localeCompare(right));
        if (writeScopes.length > 0) {
          throw new ConfigurationError(
            `reusable workflow contract ${reference}.minimumCallerPermissions must require read access only (${writeScopes.join(", ")}); GitHub downgrades caller write grants on forked and Dependabot pull requests, so a write floor cannot be proven from the caller's declaration — use allowedCallerPermissions for a write obligation`,
          );
        }
        for (const { map: permissions, location } of callerPermissionMaps) {
          const shortfall = minimumPermissionShortfall(
            permissions,
            contract.minimumCallerPermissions,
            location,
          );
          if (shortfall) {
            throw new ConfigurationError(
              `${shortfall}, which its own minimumCallerPermissions requires`,
            );
          }
        }
      }
      if (contract.role && !contract.allowedInputs.includes("role")) {
        throw new ConfigurationError(
          `reusable workflow contract ${reference}.allowedInputs must include role when role is declared`,
        );
      }
      if (contract.roleDefault && !contract.role) {
        throw new ConfigurationError(
          `reusable workflow contract ${reference}.roleDefault requires role to be declared`,
        );
      }
      if (Object.hasOwn(contract, "allowedCallerPermissions")) {
        const prefix = contract.role ? `${contract.role.toUpperCase().replaceAll("-", "_")}_` : "";
        for (const { map: secrets, location } of secretMaps) {
          for (const [name, expression] of Object.entries(secrets)) {
            const expected = `\${{ secrets.${name} }}`;
            const roleNamed = prefix ? `\${{ secrets.${prefix}${name} }}` : expected;
            if (
              !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name) ||
              (expression !== expected && expression !== roleNamed)
            ) {
              throw new ConfigurationError(
                `${location}.${name} must be exactly ${JSON.stringify(expected)}${prefix ? ` or ${JSON.stringify(roleNamed)}` : ""} when allowedCallerPermissions is present`,
              );
            }
          }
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
    const unknownLabel = contract.fixedRunsOn?.find(
      (label) => !knownGitHubHostedRunnerLabels.has(label.toLowerCase()),
    );
    if (unknownLabel) {
      throw new ConfigurationError(
        `${contract.routing} reusable workflow contract ${reference}.fixedRunsOn contains unrecognized GitHub-hosted label ${unknownLabel}`,
      );
    }
    approvedReusableWorkflowContracts.set(reference, {
      routing: contract.routing,
      ...(contract.runnerInput ? { runnerInput: contract.runnerInput } : {}),
      ...(contract.runnerInputDefault ? { runnerInputDefault: contract.runnerInputDefault } : {}),
      ...(contract.controlRunnerInput ? { controlRunnerInput: contract.controlRunnerInput } : {}),
      ...(contract.controlRunnerInputDefault
        ? { controlRunnerInputDefault: contract.controlRunnerInputDefault }
        : {}),
      ...(contract.role ? { role: contract.role } : {}),
      ...(contract.roleDefault ? { roleDefault: true } : {}),
      allowedInputs: new Set(contract.allowedInputs),
      allowedSecrets: Object.freeze(secretMaps.map(({ map }) => Object.freeze({ ...map }))),
      ...(contract.allowedCallerPermissions
        ? {
            allowedCallerPermissions: Object.freeze(
              callerPermissionMaps.map(({ map }) => Object.freeze({ ...map })),
            ),
          }
        : {}),
      ...(contract.minimumCallerPermissions
        ? {
            minimumCallerPermissions: Object.freeze({
              ...contract.minimumCallerPermissions,
            }),
          }
        : {}),
      ...(contract.fixedRunsOn ? { fixedRunsOn: new Set(contract.fixedRunsOn) } : {}),
      approvedShas: new Set(contract.approvedShas ?? []),
      switchovers: Object.freeze(switchovers),
    });
  }

  if (!approvedHostedRunnerLabels.has(value.governedReusableRunnerInput.default)) {
    throw new ConfigurationError(
      "policy.governedReusableRunnerInput.default must be an approved hosted runner label",
    );
  }
  if (!new Set(value.fallbackLabelAllowlist).has(value.governedReusableRunnerInput.default)) {
    throw new ConfigurationError(
      "policy.governedReusableRunnerInput.default must be in policy.fallbackLabelAllowlist",
    );
  }
  for (const label of value.fallbackLabelAllowlist) {
    if (
      !approvedHostedRunnerLabels.has(label) &&
      !managedLabelRegexes.some((pattern) => pattern.test(label))
    ) {
      throw new ConfigurationError(
        `policy.fallbackLabelAllowlist entry ${JSON.stringify(label)} must be an approved hosted runner label or match a managed label pattern`,
      );
    }
  }
  if (!approvedHostedRunnerLabels.has(value.governedReusableRunnerInput.failureSentinel)) {
    throw new ConfigurationError(
      "policy.governedReusableRunnerInput.failureSentinel must be an approved hosted runner label",
    );
  }
  if (
    approvedHostedRunnerLabels.has(value.governedReusableRunnerInput.failureSentinelMarker) ||
    forbiddenHostedRunnerLabels.has(
      value.governedReusableRunnerInput.failureSentinelMarker.toLowerCase(),
    ) ||
    managedLabelRegexes.some((pattern) =>
      pattern.test(value.governedReusableRunnerInput.failureSentinelMarker),
    )
  ) {
    throw new ConfigurationError(
      "policy.governedReusableRunnerInput.failureSentinelMarker must remain outside every hosted and managed runner label set",
    );
  }
  const hostedMatrixAxes = new Map(
    value.hostedMatrixExpressions.map((expression) => [
      MATRIX_OUTPUT.exec(expression)[1],
      expression,
    ]),
  );

  return {
    ...value,
    approvedReusableWorkflowContracts,
    approvedHostedRunnerLabels,
    hostedMatrixAxes,
    forbiddenHostedRunnerLabels,
    hostedExceptionReasons: new Set(value.hostedExceptionReasons),
    localCredentialActions: new Set(value.localCredentialActions),
    managedLabelRegexes,
    approvedManagedRunnerLabels,
  };
}

export function validateRepositoryConfig(value, policy) {
  validateStructure(value, validateRepositoryPolicyStructure, "repository config");

  const exceptions = new Map();
  for (const [key, exception] of Object.entries(value.exceptions)) {
    if (!policy.hostedExceptionReasons.has(exception.reason)) {
      throw new ConfigurationError(
        `exception ${key} reason must be one of: ${[...policy.hostedExceptionReasons].join(", ")}`,
      );
    }
    exceptions.set(key, exception);
  }

  const localRoutingGrants = new Map();
  for (const [key, grant] of Object.entries(value.localRoutingGrants ?? {})) {
    if (exceptions.has(key)) {
      throw new ConfigurationError(
        `${key} cannot declare both a hosted exception and a local-routing grant; granted fleet routing and excepted hosted execution are mutually exclusive`,
      );
    }
    const admitsAnything =
      Object.values(grant.permissions).includes("write") ||
      Object.hasOwn(grant, "environment") ||
      Object.hasOwn(grant, "secrets") ||
      Object.hasOwn(grant, "credentialActions");
    if (!admitsAnything) {
      throw new ConfigurationError(
        `local-routing grant ${key} admits nothing beyond the ordinary read-only local boundary; declare a write permission, environment, secret, or credential action, or remove the grant`,
      );
    }
    if (Object.hasOwn(grant, "environment") && grant.environment.includes("${{")) {
      throw new ConfigurationError(
        `local-routing grant ${key} must name one literal deployment environment, not an expression`,
      );
    }
    for (const name of grant.secrets ?? []) {
      if (name.toUpperCase() === "GITHUB_TOKEN") {
        throw new ConfigurationError(
          `local-routing grant ${key} must not name GITHUB_TOKEN as a secret; the GitHub-provided token is admitted by the grant's exact permissions mapping`,
        );
      }
    }
    for (const reference of grant.credentialActions ?? []) {
      const action = reference.split("@", 1)[0];
      if (!policy.localCredentialActions.has(action)) {
        throw new ConfigurationError(
          `local-routing grant ${key} names credential action ${action}, which is not in policy.localCredentialActions`,
        );
      }
    }
    localRoutingGrants.set(key, grant);
  }

  const requiredReusableCallInputs = new Map(
    Object.entries(value.requiredReusableCallInputs ?? {}),
  );

  return { ...value, exceptions, localRoutingGrants, requiredReusableCallInputs };
}
