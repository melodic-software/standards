#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_CATALOG_PATH = path.join(MODULE_DIR, "catalog.json");
export const DEFAULT_SWITCHES_PATH = path.resolve(
  MODULE_DIR,
  "../configuration-switches/switches.json",
);
const DEFAULT_DOMAIN_ENUMS_PATH = path.resolve(
  MODULE_DIR,
  "../../schemas/v1/domain-enums.schema.json",
);
const DOMAIN_ENUMS = JSON.parse(readFileSync(DEFAULT_DOMAIN_ENUMS_PATH, "utf8")).$defs;
const KEBAB_CASE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ENV_VAR_NAME = /^[A-Z][A-Z0-9_]*$/;
const VALID_TRANSPORTS = new Set(["cloud-api", "cloud-subscription", "self-hosted"]);
const VALID_TIERS = new Set(DOMAIN_ENUMS.capabilityTier.enum);
const VALID_STATUSES = new Set(["active", "preview", "deprecated"]);
const VALID_WORK_TYPES = new Set(DOMAIN_ENUMS.workType.enum);

function validateProviderEntry(name, provider, registeredBreakers) {
  if (!KEBAB_CASE.test(name)) {
    throw new Error(`Provider key ${name} must be kebab-case`);
  }
  if (!VALID_TRANSPORTS.has(provider?.transport)) {
    throw new Error(`Provider ${name} has invalid transport ${provider?.transport}`);
  }
  if (typeof provider.openWeights !== "boolean") {
    throw new Error(`Provider ${name} openWeights must be a boolean`);
  }
  if (provider.transport === "self-hosted") {
    if (!provider.openWeights) {
      throw new Error(
        `Self-hosted provider ${name} must declare transport: self-hosted and openWeights: true`,
      );
    }
    if (
      typeof provider.endpointEnvVar !== "string" ||
      !ENV_VAR_NAME.test(provider.endpointEnvVar)
    ) {
      throw new Error(`Self-hosted provider ${name} must declare a valid endpointEnvVar`);
    }
  }
  if (
    registeredBreakers &&
    provider.circuitBreakerSwitch !== undefined &&
    !registeredBreakers.has(provider.circuitBreakerSwitch)
  ) {
    throw new Error(
      `Provider ${name} circuitBreakerSwitch ${provider.circuitBreakerSwitch} is not a registered circuit-breaker switch in switches.json`,
    );
  }
}

function validateProviders(providers, registeredBreakers) {
  if (providers === null || typeof providers !== "object" || Array.isArray(providers)) {
    throw new Error("Catalog must define providers");
  }
  for (const [name, provider] of Object.entries(providers)) {
    validateProviderEntry(name, provider, registeredBreakers);
  }
}

export function validateCatalog(catalog, switchesManifest) {
  if (catalog === null || typeof catalog !== "object" || Array.isArray(catalog)) {
    throw new Error("Catalog must be a JSON object");
  }
  if (catalog.schemaVersion !== 1) {
    throw new Error(`Unsupported schemaVersion: ${catalog.schemaVersion}`);
  }
  if (
    typeof catalog.catalogUpdatedAt !== "string" ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(catalog.catalogUpdatedAt)
  ) {
    throw new Error("catalogUpdatedAt must use YYYY-MM-DD format");
  }
  const registeredBreakers = switchesManifest
    ? new Set(
        switchesManifest.switches
          .filter((item) => item.kind === "circuit-breaker")
          .map((item) => item.name),
      )
    : undefined;
  validateProviders(catalog.providers, registeredBreakers);

  if (!Array.isArray(catalog.models) || catalog.models.length === 0) {
    throw new Error("Catalog must list at least one model");
  }
  const modelsById = new Map();
  for (const model of catalog.models) {
    if (modelsById.has(model.id)) {
      throw new Error(`Duplicate model id: ${model.id}`);
    }
    if (!Object.hasOwn(catalog.providers, model.provider)) {
      throw new Error(`Model ${model.id} references undeclared provider ${model.provider}`);
    }
    const provider = catalog.providers[model.provider];
    if (model.openWeights !== provider.openWeights) {
      throw new Error(
        `Model ${model.id} openWeights (${model.openWeights}) must match provider ${model.provider} (${provider.openWeights})`,
      );
    }
    if (!VALID_TIERS.has(model.capabilityTier)) {
      throw new Error(`Model ${model.id} has invalid capabilityTier ${model.capabilityTier}`);
    }
    if (!VALID_STATUSES.has(model.status)) {
      throw new Error(`Model ${model.id} has invalid status ${model.status}`);
    }
    if (!Array.isArray(model.supportsWorkloads) || model.supportsWorkloads.length === 0) {
      throw new Error(`Model ${model.id} must declare supportsWorkloads`);
    }
    if (typeof model.supportsEffort !== "boolean") {
      throw new Error(`Model ${model.id} supportsEffort must be a boolean`);
    }
    if (!Number.isInteger(model.contextWindowTokens) || model.contextWindowTokens < 8192) {
      throw new Error(`Model ${model.id} contextWindowTokens must be an integer >= 8192`);
    }
    modelsById.set(model.id, model);
  }
  if (!Array.isArray(catalog.profiles) || catalog.profiles.length === 0) {
    throw new Error("Catalog must define routing profiles");
  }
  const profileKeys = new Set();
  for (const profile of catalog.profiles) {
    if (!VALID_WORK_TYPES.has(profile.workType)) {
      throw new Error(`Profile has invalid workType ${profile.workType}`);
    }
    if (!VALID_TIERS.has(profile.capabilityTier)) {
      throw new Error(
        `Profile ${profile.workType} has invalid capabilityTier ${profile.capabilityTier}`,
      );
    }
    const key = `${profile.workType}:${profile.capabilityTier}:${profile.workload}`;
    if (profileKeys.has(key)) {
      throw new Error(`Duplicate routing profile key: ${key}`);
    }
    profileKeys.add(key);
    for (const candidateId of profile.candidates) {
      const candidate = modelsById.get(candidateId);
      if (!candidate) {
        throw new Error(`Profile ${key} references unknown model ${candidateId}`);
      }
      if (candidate.status === "deprecated") {
        throw new Error(`Profile ${key} references deprecated model ${candidateId}`);
      }
      if (candidate.capabilityTier !== profile.capabilityTier) {
        throw new Error(
          `Profile ${key} candidate ${candidateId} capabilityTier (${candidate.capabilityTier}) must match profile capabilityTier (${profile.capabilityTier})`,
        );
      }
      if (!candidate.supportsWorkloads.includes(profile.workload)) {
        throw new Error(
          `Profile ${key} candidate ${candidateId} does not declare support for workload ${profile.workload}`,
        );
      }
    }
  }
  return catalog;
}

export function resolveModelCandidates(
  catalog,
  { workType, capabilityTier, workload, disabledProviders = [] },
) {
  const disabled = new Set(disabledProviders);
  const modelsById = new Map(catalog.models.map((model) => [model.id, model]));
  const profile = catalog.profiles.find(
    (entry) =>
      entry.workType === workType &&
      entry.capabilityTier === capabilityTier &&
      entry.workload === workload,
  );
  if (!profile) {
    return [];
  }
  return profile.candidates
    .map((id) => modelsById.get(id))
    .filter((model) => model && !disabled.has(model.provider) && model.status !== "deprecated");
}

export async function loadCatalog(
  file = DEFAULT_CATALOG_PATH,
  switchesFile = DEFAULT_SWITCHES_PATH,
) {
  const [catalogRaw, switchesRaw] = await Promise.all([
    readFile(file, "utf8"),
    readFile(switchesFile, "utf8"),
  ]);
  return validateCatalog(JSON.parse(catalogRaw), JSON.parse(switchesRaw));
}

async function main() {
  const catalog = await loadCatalog(DEFAULT_CATALOG_PATH);
  process.stdout.write(
    `model-routing: ${Object.keys(catalog.providers).length} provider(s), ${catalog.models.length} model(s), ${catalog.profiles.length} profile(s) valid.\n`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
