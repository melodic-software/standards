import { readFile } from "node:fs/promises";
import path from "node:path";

import Ajv2020 from "ajv/dist/2020.js";

import {
  ConfigurationError,
  isMapping,
  jsonPointerLocation,
  parseUniqueJson,
} from "../policy-input.mjs";
import { utcDay } from "./constants.mjs";
import {
  exactMapEntries,
  minimumPermissionShortfall,
  switchoverDeadline,
  validateContractRoleAndSecrets,
} from "./maps-and-permissions.mjs";

const COMPONENT_DIRECTORY = path.resolve(import.meta.dirname, "..");
const POLICY_SCHEMA_PATH = path.join(COMPONENT_DIRECTORY, "policy.schema.json");
const POLICY_SCHEMA = parseUniqueJson(
  await readFile(POLICY_SCHEMA_PATH, "utf8"),
  `policy schema at ${POLICY_SCHEMA_PATH}`,
);
const SCHEMA_VALIDATOR = new Ajv2020({
  allErrors: false,
  strict: true,
  validateFormats: false,
});
const validatePolicyStructure = SCHEMA_VALIDATOR.compile(POLICY_SCHEMA);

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

function validateMinimumCallerPermissions(contract, reference, callerPermissionMaps) {
  if (!contract.minimumCallerPermissions) {
    return;
  }
  // A floor may only require read: GitHub downgrades write grants to read on forked pull requests.
  // https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions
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
      throw new ConfigurationError(`${shortfall}, which its own minimumCallerPermissions requires`);
    }
  }
}

export function validatePolicy(value) {
  validateStructure(value, validatePolicyStructure, "policy");

  const approvedReusableWorkflowContracts = new Map();
  for (const [reference, contract] of Object.entries(value.approvedReusableWorkflowContracts)) {
    if (/\/_[^/]+\.ya?ml$/u.test(reference)) {
      throw new ConfigurationError(
        `reusable workflow contract ${reference} must not expose a private _-prefixed workflow`,
      );
    }
    const callerPermissionMaps = exactMapEntries(
      contract.allowedCallerPermissions,
      `reusable workflow contract ${reference}.allowedCallerPermissions`,
    );
    let resolvedSecrets = contract.allowedSecrets;
    if (isMapping(resolvedSecrets) && Object.hasOwn(resolvedSecrets, "$preset")) {
      const presetName = resolvedSecrets.$preset;
      if (
        !value.secretPresets ||
        !Object.hasOwn(value.secretPresets, presetName) ||
        Object.keys(resolvedSecrets).length !== 1
      ) {
        throw new ConfigurationError(
          `reusable workflow contract ${reference}.allowedSecrets references unknown secretPreset ${JSON.stringify(presetName)}`,
        );
      }
      resolvedSecrets = value.secretPresets[presetName];
    }
    const secretMaps = exactMapEntries(
      resolvedSecrets,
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
    for (const { map: permissions, location } of callerPermissionMaps) {
      if (!Object.values(permissions).includes("write")) {
        throw new ConfigurationError(`${location} must include at least one write permission`);
      }
    }
    validateContractRoleAndSecrets(contract, reference, secretMaps);
    validateMinimumCallerPermissions(contract, reference, callerPermissionMaps);
    approvedReusableWorkflowContracts.set(reference, {
      ...(contract.role ? { role: contract.role } : {}),
      ...(contract.roles ? { roles: new Set(contract.roles) } : {}),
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
      approvedShas: new Set(contract.approvedShas ?? []),
      switchovers: Object.freeze(switchovers),
    });
  }

  const names = (list = []) => new Set(list.map((name) => name.toLowerCase()));
  const approvedActionContracts = new Map(
    Object.entries(value.approvedActionContracts).map(([reference, contract]) => [
      reference,
      {
        allowedInputs: names(contract.allowedInputs),
        allowedOutputs: names(contract.allowedOutputs),
      },
    ]),
  );

  return { ...value, approvedReusableWorkflowContracts, approvedActionContracts };
}
