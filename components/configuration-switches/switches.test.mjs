import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  DEFAULT_SWITCHES_PATH,
  loadSwitchesManifest,
  REQUIRED_CANONICAL_SWITCHES,
  validateSwitchesManifest,
} from "./switches.mjs";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "../..");
const SCHEMA_PATH = path.join(HERE, "switches.schema.json");
const DOMAIN_ENUMS_PATH = path.join(ROOT, "schemas/v1/domain-enums.schema.json");
const CLI_PATH = path.join(HERE, "switches.mjs");

async function loadSchemaValidator() {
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

test("committed switches.json validates and declares canonical vendor-neutral and provider-aligned switches", async () => {
  const manifest = await loadSwitchesManifest(DEFAULT_SWITCHES_PATH);
  const byName = new Map(manifest.switches.map((entry) => [entry.name, entry]));

  for (const name of REQUIRED_CANONICAL_SWITCHES) {
    assert.ok(byName.has(name), `missing switch ${name}`);
  }
  assert.equal(byName.has("CLAUDE_API_KEYS_ENABLED"), false);
  assert.equal(byName.has("CLAUDE_PROVIDER_DISABLED"), false);
  assert.equal(byName.has("CODEX_PROVIDER_DISABLED"), false);
  assert.equal(byName.has("GEMINI_PROVIDER_DISABLED"), false);

  assert.equal(byName.get("AUTOMATION_LANES_ENABLED").scope, "organization");
  assert.equal(byName.get("AUTOMATION_LANES_REPO_ENABLED").scope, "repository");

  const meteredKeys = byName.get("METERED_API_KEYS_ENABLED");
  assert.equal(meteredKeys.scope, "organization");
  assert.equal(meteredKeys.kind, "cost-gate");
  assert.equal(meteredKeys.failClosed, true);
  assert.equal(meteredKeys.unsetState, "disabled");
  assert.equal(meteredKeys.overrideScopes, undefined);
  assert.equal(meteredKeys.legacyAliases, undefined);
  assert.deepEqual(meteredKeys.invertedLegacyAliases, ["CLAUDE_API_KEYS_DISABLED"]);

  assert.equal(byName.get("LOCAL_CODEX_RUNNER_ENABLED").scope, "repository");
  assert.equal(byName.get("LOCAL_GEMINI_RUNNER_ENABLED").scope, "repository");
  assert.equal(byName.get("PR_REVIEW_DISABLED").scope, "repository");
  assert.equal(byName.get("PR_REVIEW_DISABLED").unsetState, "enabled");
  assert.equal(byName.get("SECURITY_REVIEW_DISABLED").scope, "repository");

  assert.equal(byName.get("ANTHROPIC_PROVIDER_DISABLED").scope, "organization");
  assert.deepEqual(byName.get("ANTHROPIC_PROVIDER_DISABLED").legacyAliases, [
    "CLAUDE_PROVIDER_DISABLED",
  ]);
  assert.equal(byName.get("OPENAI_PROVIDER_DISABLED").scope, "organization");
  assert.deepEqual(byName.get("OPENAI_PROVIDER_DISABLED").legacyAliases, [
    "CODEX_PROVIDER_DISABLED",
  ]);
  assert.equal(byName.get("GOOGLE_PROVIDER_DISABLED").scope, "organization");
  assert.deepEqual(byName.get("GOOGLE_PROVIDER_DISABLED").legacyAliases, [
    "GEMINI_PROVIDER_DISABLED",
  ]);
});

test("committed switches.json conforms to switches.schema.json with domain-enums and schema enforces invariants", async () => {
  const [{ ajv, validate, domainEnums }, manifest] = await Promise.all([
    loadSchemaValidator(),
    loadSwitchesManifest(DEFAULT_SWITCHES_PATH),
  ]);
  assert.equal(validate(manifest), true, ajv.errorsText(validate.errors));

  for (const entry of manifest.switches) {
    assert.ok(domainEnums.$defs.scope.enum.includes(entry.scope));
    assert.ok(domainEnums.$defs.switchKind.enum.includes(entry.kind));
    assert.ok(domainEnums.$defs.polarity.enum.includes(entry.polarity));
    assert.ok(domainEnums.$defs.unsetState.enum.includes(entry.unsetState));
  }

  const badSchema = structuredClone(manifest);
  badSchema.switches[0].unexpectedKey = "invalid";
  assert.equal(validate(badSchema), false);

  const schemaFailOpen = structuredClone(manifest);
  schemaFailOpen.switches.find((item) => item.name === "METERED_API_KEYS_ENABLED").failClosed =
    false;
  assert.equal(validate(schemaFailOpen), false);

  for (const name of ["AUTOMATION_LANES_ENABLED", "METERED_API_KEYS_ENABLED"]) {
    const schemaOrgOnlyOverride = structuredClone(manifest);
    schemaOrgOnlyOverride.switches.find((item) => item.name === name).overrideScopes = [
      "repository",
    ];
    assert.equal(validate(schemaOrgOnlyOverride), false);
  }

  const schemaSameScopeOverride = structuredClone(manifest);
  schemaSameScopeOverride.switches.find(
    (item) => item.name === "PR_REVIEW_DISABLED",
  ).overrideScopes = ["repository"];
  assert.equal(validate(schemaSameScopeOverride), false);

  const schemaWrongAliasPolarity = structuredClone(manifest);
  schemaWrongAliasPolarity.switches.find(
    (item) => item.name === "METERED_API_KEYS_ENABLED",
  ).legacyAliases = ["CLAUDE_API_KEYS_DISABLED"];
  assert.equal(validate(schemaWrongAliasPolarity), false);
});

test("validateSwitchesManifest enforces polarity, inverted aliases, canonical collisions, and no overrideScopes on organization-only switches", async () => {
  const base = JSON.parse(await readFile(DEFAULT_SWITCHES_PATH, "utf8"));

  const failOpen = structuredClone(base);
  failOpen.switches.find((item) => item.name === "METERED_API_KEYS_ENABLED").failClosed = false;
  assert.throws(() => validateSwitchesManifest(failOpen), /failClosed: true/u);

  const badDefault = structuredClone(base);
  badDefault.switches.find((item) => item.name === "PR_REVIEW_DISABLED").unsetState = "disabled";
  assert.throws(() => validateSwitchesManifest(badDefault), /unsetState: "enabled"/u);

  const missingSwitch = structuredClone(base);
  missingSwitch.switches = missingSwitch.switches.filter(
    (item) => item.name !== "AUTOMATION_LANES_ENABLED",
  );
  assert.throws(() => validateSwitchesManifest(missingSwitch), /AUTOMATION_LANES_ENABLED/u);

  const wrongPolarityAlias = structuredClone(base);
  wrongPolarityAlias.switches.find(
    (item) => item.name === "METERED_API_KEYS_ENABLED",
  ).legacyAliases = ["CLAUDE_API_KEYS_DISABLED"];
  assert.throws(() => validateSwitchesManifest(wrongPolarityAlias), /invertedLegacyAliases/u);

  const wrongInvertedAlias = structuredClone(base);
  wrongInvertedAlias.switches.find(
    (item) => item.name === "METERED_API_KEYS_ENABLED",
  ).invertedLegacyAliases = ["CLAUDE_API_KEYS_ENABLED"];
  assert.throws(() => validateSwitchesManifest(wrongInvertedAlias), /_DISABLED/u);

  const canonicalCollision = structuredClone(base);
  canonicalCollision.switches.find(
    (item) => item.name === "METERED_API_KEYS_ENABLED",
  ).legacyAliases = ["AUTOMATION_LANES_ENABLED"];
  assert.throws(() => validateSwitchesManifest(canonicalCollision), /canonical switch/u);

  const selfScopeOverride = structuredClone(base);
  selfScopeOverride.switches.find((item) => item.name === "PR_REVIEW_DISABLED").overrideScopes = [
    "repository",
  ];
  assert.throws(() => validateSwitchesManifest(selfScopeOverride), /overrideScopes/u);

  for (const name of ["AUTOMATION_LANES_ENABLED", "METERED_API_KEYS_ENABLED"]) {
    const orgOnlyOverride = structuredClone(base);
    orgOnlyOverride.switches.find((item) => item.name === name).overrideScopes = ["repository"];
    assert.throws(() => validateSwitchesManifest(orgOnlyOverride), /only by the organization/u);
  }
});

test("switches.mjs CLI supports --root and fails cleanly on missing option arguments", () => {
  const rootRun = spawnSync(process.execPath, [CLI_PATH, "--root", ROOT], { encoding: "utf8" });
  assert.equal(rootRun.status, 0, rootRun.stderr || rootRun.stdout);
  assert.match(rootRun.stdout, /10 switch\(es\) valid/u);

  const missingArg = spawnSync(process.execPath, [CLI_PATH, "--manifest"], { encoding: "utf8" });
  assert.notEqual(missingArg.status, 0);

  const emptyRoot = spawnSync(
    process.execPath,
    [CLI_PATH, "--root", "", "--manifest", DEFAULT_SWITCHES_PATH],
    { encoding: "utf8" },
  );
  assert.notEqual(emptyRoot.status, 0);

  const unknownArg = spawnSync(process.execPath, [CLI_PATH, "--unknown"], { encoding: "utf8" });
  assert.notEqual(unknownArg.status, 0);
});
