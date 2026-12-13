#!/usr/bin/env node

import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  DEFAULT_CATALOG_PATH,
  DEFAULT_SWITCHES_PATH,
  loadCatalog,
  resolveModelCandidates,
} from "./catalog.mjs";

export const DEFAULT_MAX_CATALOG_AGE_DAYS = 90;
const MS_PER_DAY = 86_400_000;

function parseIsoDateUtc(dateString) {
  if (typeof dateString !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateString)) {
    throw new Error(`Invalid ISO date string: ${JSON.stringify(dateString)}`);
  }
  const [year, month, day] = dateString.split("-").map(Number);
  const timestamp = Date.UTC(year, month - 1, day);
  const parsed = new Date(timestamp);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new Error(`Calendar date out of range: ${dateString}`);
  }
  return timestamp;
}

function todayUtcIso() {
  return new Date().toISOString().slice(0, 10);
}

function activeModelIdsForTier(catalog, tier) {
  return catalog.models
    .filter((model) => model.capabilityTier === tier && model.status === "active")
    .map((model) => model.id);
}

export async function validateCatalogSummary(
  catalogPath = DEFAULT_CATALOG_PATH,
  {
    maxAgeDays = DEFAULT_MAX_CATALOG_AGE_DAYS,
    today = todayUtcIso(),
    switchesPath = DEFAULT_SWITCHES_PATH,
  } = {},
) {
  if (!Number.isFinite(maxAgeDays) || maxAgeDays < 0) {
    throw new Error(`Invalid maxAgeDays: ${maxAgeDays}`);
  }
  const catalog = await loadCatalog(catalogPath, switchesPath);
  const updatedMs = parseIsoDateUtc(catalog.catalogUpdatedAt);
  const todayMs = parseIsoDateUtc(today);
  const ageDays = Math.floor((todayMs - updatedMs) / MS_PER_DAY);
  if (ageDays > maxAgeDays) {
    throw new Error(
      `Model catalog is stale: catalogUpdatedAt ${catalog.catalogUpdatedAt} is ${ageDays} day(s) older than ${today} (max ${maxAgeDays})`,
    );
  }
  if (ageDays < -1) {
    throw new Error(
      `Model catalog catalogUpdatedAt ${catalog.catalogUpdatedAt} is ahead of ${today}`,
    );
  }

  const fastModels = activeModelIdsForTier(catalog, "fast");
  const balancedModels = activeModelIdsForTier(catalog, "balanced");
  const frontierModels = activeModelIdsForTier(catalog, "frontier");
  if (fastModels.length === 0 || balancedModels.length === 0 || frontierModels.length === 0) {
    throw new Error(
      "Catalog must maintain at least one active model in fast, balanced, and frontier tiers",
    );
  }

  const securityCandidates = resolveModelCandidates(catalog, {
    workType: "review-security",
    capabilityTier: "frontier",
    workload: "security-audit",
  });
  const securityProviders = new Set(securityCandidates.map((model) => model.provider));
  if (securityProviders.size < 2) {
    throw new Error(
      "review-security profile must resolve eligible (non-deprecated) candidates from at least two providers",
    );
  }

  const openWeightsProviders = Object.entries(catalog.providers)
    .filter(([, provider]) => provider.openWeights)
    .map(([name]) => name);

  return {
    catalogUpdatedAt: catalog.catalogUpdatedAt,
    checkedOn: today,
    ageDays,
    maxAgeDays,
    providerCount: Object.keys(catalog.providers).length,
    modelCount: catalog.models.length,
    profileCount: catalog.profiles.length,
    fastModels,
    balancedModels,
    frontierModels,
    openWeightsProviders,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      catalog: { type: "string" },
      switches: { type: "string" },
      "max-age-days": { type: "string" },
      today: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const maxAgeDays =
    values["max-age-days"] === undefined
      ? DEFAULT_MAX_CATALOG_AGE_DAYS
      : Number(values["max-age-days"]);
  const summary = await validateCatalogSummary(values.catalog ?? DEFAULT_CATALOG_PATH, {
    maxAgeDays,
    today: values.today,
    switchesPath: values.switches ?? DEFAULT_SWITCHES_PATH,
  });
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}
