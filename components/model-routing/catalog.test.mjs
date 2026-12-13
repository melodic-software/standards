import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  DEFAULT_CATALOG_PATH,
  DEFAULT_SWITCHES_PATH,
  loadCatalog,
  resolveModelCandidates,
  validateCatalog,
} from "./catalog.mjs";
import { verifyCatalogRefresh } from "./refresh-catalog.mjs";

const HERE = import.meta.dirname;
const SCHEMA_PATH = path.join(HERE, "catalog.schema.json");
const AJV_ENTRY = path.resolve(HERE, "../runner-policy/node_modules/ajv/dist/2020.js");

test("committed catalog.json validates and covers economy tier and open-weights providers", async () => {
  const catalog = await loadCatalog(DEFAULT_CATALOG_PATH, DEFAULT_SWITCHES_PATH);
  const refreshSummary = await verifyCatalogRefresh(DEFAULT_CATALOG_PATH);

  assert.deepEqual(refreshSummary.openWeightsProviders.sort(), [
    "ollama",
    "openai-compatible",
    "vllm",
  ]);
  for (const economyId of ["claude-haiku-4-5", "gemini-2.5-flash-lite", "gpt-5-mini"]) {
    assert.ok(
      refreshSummary.economyModels.includes(economyId),
      `missing economy model ${economyId}`,
    );
  }

  const classifyCandidates = resolveModelCandidates(catalog, {
    workType: "classify",
    capabilityTier: "economy",
    workload: "bounded-classification",
  });
  assert.deepEqual(
    classifyCandidates.map((model) => model.id),
    ["claude-haiku-4-5", "gemini-2.5-flash-lite", "gpt-5-mini", "qwen3-coder-32b"],
  );

  const degraded = resolveModelCandidates(catalog, {
    workType: "classify",
    capabilityTier: "economy",
    workload: "bounded-classification",
    disabledProviders: ["anthropic", "google"],
  });
  assert.deepEqual(
    degraded.map((model) => model.id),
    ["gpt-5-mini", "qwen3-coder-32b"],
  );
});

test("committed catalog.json conforms to catalog.schema.json and schema rejects unknown properties", async (t) => {
  const [schemaRaw, catalogRaw] = await Promise.all([
    readFile(SCHEMA_PATH, "utf8"),
    readFile(DEFAULT_CATALOG_PATH, "utf8"),
  ]);
  const schema = JSON.parse(schemaRaw);
  const catalog = JSON.parse(catalogRaw);

  if (existsSync(AJV_ENTRY)) {
    const { default: Ajv2020 } = await import(pathToFileURL(AJV_ENTRY).href);
    const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
    const validate = ajv.compile(schema);
    assert.equal(validate(catalog), true, ajv.errorsText(validate.errors));

    const badSchema = structuredClone(catalog);
    badSchema.models[0].unknownField = true;
    assert.equal(validate(badSchema), false);
    return;
  }

  const probe = spawnSync("check-jsonschema", ["--schemafile", SCHEMA_PATH, DEFAULT_CATALOG_PATH], {
    encoding: "utf8",
  });
  if (probe.error?.code === "ENOENT") {
    t.skip("neither Ajv2020 nor check-jsonschema is installed");
    return;
  }
  assert.equal(probe.status, 0, probe.stderr || probe.stdout);
});

test("validateCatalog rejects self-hosted misconfiguration, unknown models, workload mismatches, and phantom switches", async () => {
  const [base, switches] = await Promise.all([
    readFile(DEFAULT_CATALOG_PATH, "utf8").then(JSON.parse),
    readFile(DEFAULT_SWITCHES_PATH, "utf8").then(JSON.parse),
  ]);

  const badSelfHosted = structuredClone(base);
  badSelfHosted.providers.vllm.openWeights = false;
  assert.throws(() => validateCatalog(badSelfHosted, switches), /openWeights: true/u);

  const unknownCandidate = structuredClone(base);
  unknownCandidate.profiles[0].candidates.push("nonexistent-model");
  assert.throws(
    () => validateCatalog(unknownCandidate, switches),
    /unknown model nonexistent-model/u,
  );

  const workloadMismatch = structuredClone(base);
  workloadMismatch.profiles.push({
    workType: "audit-custom",
    capabilityTier: "economy",
    workload: "unsupported-workload",
    candidates: ["claude-haiku-4-5"],
  });
  assert.throws(
    () => validateCatalog(workloadMismatch, switches),
    /does not declare support for workload/u,
  );

  const phantomSwitch = structuredClone(base);
  phantomSwitch.providers.ollama.circuitBreakerSwitch = "UNREGISTERED_PROVIDER_DISABLED";
  assert.throws(
    () => validateCatalog(phantomSwitch, switches),
    /not a registered circuit-breaker switch in switches\.json/u,
  );
});
