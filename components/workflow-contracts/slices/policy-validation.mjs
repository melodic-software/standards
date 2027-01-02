import { readFile } from "node:fs/promises";
import path from "node:path";

import Ajv2020 from "ajv/dist/2020.js";

import {
  ConfigurationError,
  isMapping,
  parseUniqueJson,
  validateAgainstSchema,
} from "../policy-input.mjs";
import { utcDay } from "./constants.mjs";
import {
  exactMapEntries,
  minimumPermissionShortfall,
  parallelChangeDeadline,
  validateContractRoleAndSecrets,
} from "./maps-and-permissions.mjs";

const COMPONENT_DIRECTORY = path.resolve(import.meta.dirname, "..");
const POLICY_SCHEMA_PATH = path.join(COMPONENT_DIRECTORY, "policy.schema.json");
const POLICY_SCHEMA = parseUniqueJson(
  await readFile(POLICY_SCHEMA_PATH, "utf8"),
  `policy schema at ${POLICY_SCHEMA_PATH}`,
);
const SCHEMA_VALIDATOR = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
const validatePolicyStructure = SCHEMA_VALIDATOR.compile(POLICY_SCHEMA);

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

function resolveSecretPreset(allowedSecrets, secretPresets, reference) {
  if (!isMapping(allowedSecrets) || !Object.hasOwn(allowedSecrets, "$preset")) {
    return allowedSecrets;
  }
  const presetName = allowedSecrets.$preset;
  if (
    !secretPresets ||
    !Object.hasOwn(secretPresets, presetName) ||
    Object.keys(allowedSecrets).length !== 1
  ) {
    throw new ConfigurationError(
      `reusable workflow contract ${reference}.allowedSecrets references unknown secretPreset ${JSON.stringify(presetName)}`,
    );
  }
  return secretPresets[presetName];
}

function sunsetDeadline(contract, reference) {
  if (!Object.hasOwn(contract, "allowedUntil")) {
    return undefined;
  }
  const day = utcDay(contract.allowedUntil);
  if (day === undefined) {
    throw new ConfigurationError(
      `reusable workflow contract ${reference}.allowedUntil must be a real calendar date (YYYY-MM-DD)`,
    );
  }
  return Object.freeze({
    field: "allowedUntil",
    dateField: "allowedUntil",
    date: contract.allowedUntil,
    day,
  });
}

const freezeMaps = (entries) => Object.freeze(entries.map(({ map }) => Object.freeze({ ...map })));

function buildReusableWorkflowContract(
  contract,
  { callerPermissionMaps, secretMaps, parallelChanges },
) {
  return {
    ...(contract.role ? { role: contract.role } : {}),
    ...(contract.roles ? { roles: new Set(contract.roles) } : {}),
    ...(contract.roleDefault ? { roleDefault: true } : {}),
    allowedInputs: new Set(contract.allowedInputs),
    ...(contract.modesWithoutSecrets
      ? { modesWithoutSecrets: new Set(contract.modesWithoutSecrets) }
      : {}),
    allowedSecrets: freezeMaps(secretMaps),
    ...(contract.allowedCallerPermissions
      ? { allowedCallerPermissions: freezeMaps(callerPermissionMaps) }
      : {}),
    ...(contract.minimumCallerPermissions
      ? { minimumCallerPermissions: Object.freeze({ ...contract.minimumCallerPermissions }) }
      : {}),
    approvedShas: new Set(contract.approvedShas ?? []),
    parallelChanges: Object.freeze(parallelChanges),
  };
}

function parseReusableWorkflowContract(reference, contract, secretPresets) {
  if (contract.modesWithoutSecrets && !contract.allowedInputs.includes("mode")) {
    throw new ConfigurationError(
      `reusable workflow contract ${reference} requires the mode input for modesWithoutSecrets`,
    );
  }
  if (/\/_[^/]+\.ya?ml$/u.test(reference)) {
    throw new ConfigurationError(
      `reusable workflow contract ${reference} must not expose a private _-prefixed workflow`,
    );
  }
  const callerPermissionMaps = exactMapEntries(
    contract.allowedCallerPermissions,
    `reusable workflow contract ${reference}.allowedCallerPermissions`,
  );
  const secretMaps = exactMapEntries(
    resolveSecretPreset(contract.allowedSecrets, secretPresets, reference),
    `reusable workflow contract ${reference}.allowedSecrets`,
  );
  const parallelChanges = [
    parallelChangeDeadline(contract, reference, "allowedSecrets", secretMaps),
    parallelChangeDeadline(contract, reference, "allowedCallerPermissions", callerPermissionMaps),
    sunsetDeadline(contract, reference),
  ].filter((parallelChange) => parallelChange !== undefined);
  for (const { map: permissions, location } of callerPermissionMaps) {
    if (!Object.values(permissions).includes("write")) {
      throw new ConfigurationError(`${location} must include at least one write permission`);
    }
  }
  validateContractRoleAndSecrets(contract, reference, secretMaps);
  validateMinimumCallerPermissions(contract, reference, callerPermissionMaps);
  return buildReusableWorkflowContract(contract, {
    callerPermissionMaps,
    secretMaps,
    parallelChanges,
  });
}

export function validatePolicy(value) {
  validateAgainstSchema(value, validatePolicyStructure, "policy");

  const approvedReusableWorkflowContracts = new Map(
    Object.entries(value.approvedReusableWorkflowContracts).map(([reference, contract]) => [
      reference,
      parseReusableWorkflowContract(reference, contract, value.secretPresets),
    ]),
  );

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
