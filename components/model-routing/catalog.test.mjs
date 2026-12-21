import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  DEFAULT_CATALOG_PATH,
  DEFAULT_SWITCHES_PATH,
  loadCatalog,
  resolveModelCandidates,
  validateCatalog,
} from "./catalog.mjs";
import {
  DEFAULT_OUTPUT_PATH,
  MAX_GENERATED_LINE_LENGTH,
  renderCatalogData,
} from "./generate-catalog-data.mjs";
import { validateCatalogSummary } from "./validate-catalog-summary.mjs";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "../..");
const SCHEMA_PATH = path.join(HERE, "catalog.schema.json");
const DOMAIN_ENUMS_PATH = path.join(ROOT, "schemas/v1/domain-enums.schema.json");

async function loadCatalogSchemaValidator() {
  const [domainEnumsRaw, schemaRaw] = await Promise.all([
    readFile(DOMAIN_ENUMS_PATH, "utf8"),
    readFile(SCHEMA_PATH, "utf8"),
  ]);
  const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
  ajv.addSchema(JSON.parse(domainEnumsRaw));
  return {
    ajv,
    validate: ajv.compile(JSON.parse(schemaRaw)),
    domainEnums: JSON.parse(domainEnumsRaw),
  };
}

test("committed catalog.json validates and covers fast/balanced/frontier tiers, open-weights providers, and security fallback", async () => {
  const catalog = await loadCatalog(DEFAULT_CATALOG_PATH, DEFAULT_SWITCHES_PATH);
  assert.equal(catalog.providers.google.transport, "cloud-subscription");

  const summary = await validateCatalogSummary(DEFAULT_CATALOG_PATH, {
    today: catalog.catalogUpdatedAt,
    switchesPath: DEFAULT_SWITCHES_PATH,
  });

  assert.deepEqual(summary.openWeightsProviders.sort(), ["ollama", "openai-compatible", "vllm"]);
  for (const fastId of ["claude-haiku-5-5", "gemini-2.5-flash-lite", "gpt-5-mini"]) {
    assert.ok(summary.fastModels.includes(fastId), `missing fast model ${fastId}`);
  }
  for (const anthropicId of ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"]) {
    const model = catalog.models.find((entry) => entry.id === anthropicId);
    assert.ok(model, `missing Anthropic model ${anthropicId}`);
    assert.equal(model.supportsEffort, true);
    assert.equal(model.contextWindowTokens, 1000000);
  }

  const securityCandidates = resolveModelCandidates(catalog, {
    workType: "security",
    capabilityTier: "frontier",
    workload: "security-audit",
  });
  const securityProviders = new Set(securityCandidates.map((model) => model.provider));
  assert.ok(securityProviders.size >= 2, "security must support multi-provider fallback");

  const classifyCandidates = resolveModelCandidates(catalog, {
    workType: "triage",
    capabilityTier: "balanced",
    workload: "bounded-classification",
  });
  assert.deepEqual(
    classifyCandidates.map((model) => model.id),
    ["claude-sonnet-5-6", "gemini-2.5-pro", "gpt-5"],
  );

  const degraded = resolveModelCandidates(catalog, {
    workType: "triage",
    capabilityTier: "balanced",
    workload: "bounded-classification",
    disabledProviders: ["anthropic", "google"],
  });
  assert.deepEqual(
    degraded.map((model) => model.id),
    ["gpt-5"],
  );
});

test("committed catalog.json conforms to catalog.schema.json, uses domain-enums, and accepts custom provider/runner labels", async () => {
  const [{ ajv, validate, domainEnums }, catalog] = await Promise.all([
    loadCatalogSchemaValidator(),
    readFile(DEFAULT_CATALOG_PATH, "utf8").then(JSON.parse),
  ]);

  assert.equal(validate(catalog), true, ajv.errorsText(validate.errors));
  for (const model of catalog.models) {
    assert.ok(domainEnums.$defs.capabilityTier.enum.includes(model.capabilityTier));
  }
  for (const profile of catalog.profiles) {
    assert.ok(domainEnums.$defs.workType.enum.includes(profile.workType));
    assert.ok(domainEnums.$defs.capabilityTier.enum.includes(profile.capabilityTier));
    assert.notEqual(
      profile.capabilityTier,
      "fast",
      `default profile ${profile.workType}:${profile.workload} must not target fast tier`,
    );
  }

  const customProviderCatalog = structuredClone(catalog);
  customProviderCatalog.providers["custom-local"] = {
    transport: "self-hosted",
    openWeights: true,
    endpointEnvVar: "CUSTOM_LOCAL_URL",
    localRunnerLabel: "org-custom-gpu-runner",
  };
  customProviderCatalog.models.push({
    id: "custom-coder-32b",
    provider: "custom-local",
    capabilityTier: "fast",
    openWeights: true,
    status: "active",
    supportsWorkloads: ["fast-triage"],
    supportsEffort: false,
    contextWindowTokens: 65536,
  });
  assert.equal(validate(customProviderCatalog), true, ajv.errorsText(validate.errors));

  const missingSupportsEffort = structuredClone(catalog);
  delete missingSupportsEffort.models[0].supportsEffort;
  assert.equal(validate(missingSupportsEffort), false);

  const nonBooleanSupportsEffort = structuredClone(catalog);
  nonBooleanSupportsEffort.models[0].supportsEffort = "true";
  assert.equal(validate(nonBooleanSupportsEffort), false);

  const badSchema = structuredClone(catalog);
  badSchema.models[0].unknownField = true;
  assert.equal(validate(badSchema), false);

  const legacyTier = structuredClone(catalog);
  legacyTier.models[0].capabilityTier = "economy";
  assert.equal(validate(legacyTier), false);

  const nonEnumWorkType = structuredClone(catalog);
  nonEnumWorkType.profiles.push({
    workType: "audit-custom",
    capabilityTier: "balanced",
    workload: "bounded-classification",
    candidates: ["claude-sonnet-5-6"],
  });
  assert.equal(validate(nonEnumWorkType), false);
});

test("validateCatalog enforces self-hosted endpointEnvVar, model/provider openWeights parity, tier alignment, and switches bindings", async () => {
  const [base, switches] = await Promise.all([
    readFile(DEFAULT_CATALOG_PATH, "utf8").then(JSON.parse),
    readFile(DEFAULT_SWITCHES_PATH, "utf8").then(JSON.parse),
  ]);

  const customValid = structuredClone(base);
  customValid.providers["custom-host"] = {
    transport: "self-hosted",
    openWeights: true,
    endpointEnvVar: "CUSTOM_HOST_URL",
    localRunnerLabel: "team-gpu-01",
  };
  assert.ok(validateCatalog(customValid, switches));

  const badSelfHostedOpenWeights = structuredClone(base);
  badSelfHostedOpenWeights.providers.vllm.openWeights = false;
  assert.throws(() => validateCatalog(badSelfHostedOpenWeights, switches), /openWeights: true/u);

  const missingEndpointEnvVar = structuredClone(base);
  delete missingEndpointEnvVar.providers.vllm.endpointEnvVar;
  assert.throws(() => validateCatalog(missingEndpointEnvVar, switches), /endpointEnvVar/u);

  const mismatchOpenWeights = structuredClone(base);
  mismatchOpenWeights.models[0].openWeights = true;
  assert.throws(() => validateCatalog(mismatchOpenWeights, switches), /openWeights/u);

  const tierMismatch = structuredClone(base);
  tierMismatch.profiles.find((entry) => entry.workType === "security").candidates = [
    "claude-haiku-5-5",
    "claude-opus-5-6",
  ];
  assert.throws(() => validateCatalog(tierMismatch, switches), /capabilityTier/u);

  const unknownCandidate = structuredClone(base);
  unknownCandidate.profiles[0].candidates.push("nonexistent-model");
  assert.throws(
    () => validateCatalog(unknownCandidate, switches),
    /unknown model nonexistent-model/u,
  );

  const invalidWorkType = structuredClone(base);
  invalidWorkType.profiles.push({
    workType: "audit-custom",
    capabilityTier: "balanced",
    workload: "bounded-classification",
    candidates: ["claude-sonnet-5-6"],
  });
  assert.throws(() => validateCatalog(invalidWorkType, switches), /invalid workType audit-custom/u);

  const workloadMismatch = structuredClone(base);
  workloadMismatch.profiles.push({
    workType: "triage",
    capabilityTier: "balanced",
    workload: "unsupported-workload",
    candidates: ["claude-sonnet-5-6"],
  });
  assert.throws(
    () => validateCatalog(workloadMismatch, switches),
    /does not declare support for workload/u,
  );

  const missingSupportsEffort = structuredClone(base);
  delete missingSupportsEffort.models[0].supportsEffort;
  assert.throws(
    () => validateCatalog(missingSupportsEffort, switches),
    /supportsEffort must be a boolean/u,
  );

  const nonBooleanSupportsEffort = structuredClone(base);
  nonBooleanSupportsEffort.models[0].supportsEffort = 1;
  assert.throws(
    () => validateCatalog(nonBooleanSupportsEffort, switches),
    /supportsEffort must be a boolean/u,
  );

  const badContextWindow = structuredClone(base);
  badContextWindow.models[0].contextWindowTokens = 4096;
  assert.throws(
    () => validateCatalog(badContextWindow, switches),
    /contextWindowTokens must be an integer >= 8192/u,
  );

  const nonIntegerContextWindow = structuredClone(base);
  nonIntegerContextWindow.models[0].contextWindowTokens = 10000.5;
  assert.throws(
    () => validateCatalog(nonIntegerContextWindow, switches),
    /contextWindowTokens must be an integer >= 8192/u,
  );

  const phantomSwitch = structuredClone(base);
  phantomSwitch.providers.ollama.circuitBreakerSwitch = "UNREGISTERED_PROVIDER_DISABLED";
  assert.throws(
    () => validateCatalog(phantomSwitch, switches),
    /not a registered circuit-breaker switch in switches\.json/u,
  );
});

test("cross-manifest domain-enums references resolve and remove inline enum duplication", async () => {
  const domainEnums = JSON.parse(await readFile(DOMAIN_ENUMS_PATH, "utf8"));
  const schemaPaths = [
    path.join(ROOT, "components/configuration-switches/switches.schema.json"),
    SCHEMA_PATH,
    path.join(ROOT, "components/github-actions-conventions/vocabulary.schema.json"),
  ];
  const prefix = `${domainEnums.$id}#/$defs/`;

  function collectRefs(node, refs = []) {
    if (Array.isArray(node)) {
      for (const item of node) {
        collectRefs(item, refs);
      }
      return refs;
    }
    if (node !== null && typeof node === "object") {
      if (typeof node.$ref === "string" && node.$ref.startsWith(prefix)) {
        refs.push(node.$ref.slice(prefix.length));
      }
      for (const value of Object.values(node)) {
        collectRefs(value, refs);
      }
    }
    return refs;
  }

  for (const schemaPath of schemaPaths) {
    const schema = JSON.parse(await readFile(schemaPath, "utf8"));
    const refs = collectRefs(schema);
    assert.ok(refs.length > 0, `${path.basename(schemaPath)} must $ref domain-enums.schema.json`);
    for (const defName of refs) {
      assert.ok(
        Object.hasOwn(domainEnums.$defs, defName),
        `${path.basename(schemaPath)} references missing $defs.${defName}`,
      );
    }
    assert.equal(
      schema.$defs?.kebab,
      undefined,
      `${path.basename(schemaPath)} keeps legacy kebab $def`,
    );
  }
});

test("validateCatalogSummary rejects stale catalogUpdatedAt dates", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "catalog-stale-"));
  try {
    const staleCatalog = JSON.parse(await readFile(DEFAULT_CATALOG_PATH, "utf8"));
    staleCatalog.catalogUpdatedAt = "2025-01-01";
    const staleFile = path.join(dir, "catalog.json");
    await writeFile(staleFile, JSON.stringify(staleCatalog));

    await assert.rejects(
      validateCatalogSummary(staleFile, {
        today: "2025-06-01",
        maxAgeDays: 90,
        switchesPath: DEFAULT_SWITCHES_PATH,
      }),
      /stale/u,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("committed catalog-data.ts matches catalog.json, stays <= 80 cols with zero imports, and omits deprecated models", async () => {
  const [catalog, committed] = await Promise.all([
    loadCatalog(DEFAULT_CATALOG_PATH, DEFAULT_SWITCHES_PATH),
    readFile(DEFAULT_OUTPUT_PATH, "utf8"),
  ]);
  const expected = renderCatalogData(catalog);
  assert.equal(committed, expected);
  assert.equal(/^\s*import\b/mu.test(committed), false, "catalog-data.ts must stay zero-import");
  for (const [index, line] of committed.trimEnd().split("\n").entries()) {
    assert.ok(
      line.length <= MAX_GENERATED_LINE_LENGTH,
      `catalog-data.ts line ${index + 1} exceeds ${MAX_GENERATED_LINE_LENGTH} columns (${line.length})`,
    );
  }

  const withDeprecated = structuredClone(catalog);
  withDeprecated.models.push({
    id: "claude-legacy-retired",
    provider: "anthropic",
    capabilityTier: "fast",
    openWeights: false,
    status: "deprecated",
    supportsWorkloads: ["fast-triage"],
    supportsEffort: false,
    contextWindowTokens: 200000,
  });
  const renderedWithDeprecated = renderCatalogData(withDeprecated);
  assert.equal(renderedWithDeprecated.includes("claude-legacy-retired"), false);
});
