#!/usr/bin/env node

import process from "node:process";
import { pathToFileURL } from "node:url";

import { DEFAULT_CATALOG_PATH, loadCatalog } from "./catalog.mjs";

export async function verifyCatalogRefresh(catalogPath = DEFAULT_CATALOG_PATH) {
  const catalog = await loadCatalog(catalogPath);
  const economyModels = catalog.models
    .filter((model) => model.capabilityTier === "economy" && model.status === "active")
    .map((model) => model.id);
  const openWeightsProviders = Object.entries(catalog.providers)
    .filter(([, provider]) => provider.openWeights)
    .map(([name]) => name);
  return {
    catalogUpdatedAt: catalog.catalogUpdatedAt,
    providerCount: Object.keys(catalog.providers).length,
    modelCount: catalog.models.length,
    profileCount: catalog.profiles.length,
    economyModels,
    openWeightsProviders,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const summary = await verifyCatalogRefresh();
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}
