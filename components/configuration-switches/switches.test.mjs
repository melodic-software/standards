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

function withSwitch(manifest, name, overrides) {
  const copy = structuredClone(manifest);
  Object.assign(
    copy.switches.find((item) => item.name === name),
    overrides,
  );
  return copy;
}

test("committed switches.json validates and declares canonical vendor-neutral and provider-aligned switches", async () => {
  const manifest = await loadSwitchesManifest(DEFAULT_SWITCHES_PATH);
  const byName = new Map(manifest.switches.map((entry) => [entry.name, entry]));

  for (const name of REQUIRED_CANONICAL_SWITCHES) {
    assert.ok(byName.has(name), `missing switch ${name}`);
  }
  assert.equal(byName.size, REQUIRED_CANONICAL_SWITCHES.length);

  assert.equal(byName.get("AUTOMATION_LANES_ENABLED").scope, "organization");
  assert.equal(byName.get("AUTOMATION_LANES_REPO_ENABLED").scope, "repository");

  const meteredKeys = byName.get("METERED_API_KEYS_ENABLED");
  assert.equal(meteredKeys.scope, "organization");
  assert.equal(meteredKeys.kind, "cost-gate");
  assert.equal(meteredKeys.failClosed, true);
  assert.equal(meteredKeys.unsetState, "disabled");
  assert.equal(meteredKeys.overrideScopes, undefined);

  const dependabotReview = byName.get("DEPENDABOT_REVIEW_ENABLED");
  assert.equal(dependabotReview.scope, "organization");
  assert.equal(dependabotReview.kind, "capability-opt-in");
  assert.equal(dependabotReview.unsetState, "disabled");
  assert.deepEqual(dependabotReview.overrideScopes, ["repository"]);

  assert.equal(byName.get("PR_REVIEW_DISABLED").scope, "repository");
  assert.equal(byName.get("PR_REVIEW_DISABLED").unsetState, "enabled");
  assert.equal(byName.get("SECURITY_REVIEW_DISABLED").scope, "repository");

  assert.equal(byName.get("ANTHROPIC_PROVIDER_DISABLED").scope, "organization");
  assert.equal(byName.get("OPENAI_PROVIDER_DISABLED").scope, "organization");
  const googleKillSwitch = byName.get("GOOGLE_PROVIDER_DISABLED");
  assert.equal(googleKillSwitch.scope, "organization");
  assert.deepEqual(googleKillSwitch.overrideScopes, ["repository"]);
  assert.equal(googleKillSwitch.kind, "kill-switch");
  assert.equal(googleKillSwitch.failClosed, false);
  assert.equal(googleKillSwitch.unsetState, "enabled");
});

test("committed switches.json conforms to switches.schema.json with domain-enums and schema enforces invariants", async () => {
  const [{ ajv, validate, domainEnums }, manifest] = await Promise.all([
    loadSchemaValidator(),
    loadSwitchesManifest(DEFAULT_SWITCHES_PATH),
  ]);
  assert.equal(validate(manifest), true, ajv.errorsText(validate.errors));

  assert.deepEqual(domainEnums.$defs.scope.enum, [
    "enterprise",
    "organization",
    "repository",
    "user",
  ]);
  for (const entry of manifest.switches) {
    assert.ok(domainEnums.$defs.scope.enum.includes(entry.scope));
    assert.ok(domainEnums.$defs.switchKind.enum.includes(entry.kind));
    assert.ok(domainEnums.$defs.polarity.enum.includes(entry.polarity));
    assert.ok(domainEnums.$defs.unsetState.enum.includes(entry.unsetState));
  }

  const badSchema = structuredClone(manifest);
  badSchema.switches[0].unexpectedKey = "invalid";
  assert.equal(validate(badSchema), false);

  const schemaFailOpen = withSwitch(manifest, "METERED_API_KEYS_ENABLED", { failClosed: false });
  assert.equal(validate(schemaFailOpen), false);

  for (const name of ["AUTOMATION_LANES_ENABLED", "METERED_API_KEYS_ENABLED"]) {
    const schemaOrgOnlyOverride = withSwitch(manifest, name, { overrideScopes: ["repository"] });
    assert.equal(validate(schemaOrgOnlyOverride), false);
  }

  const schemaSameScopeOverride = withSwitch(manifest, "PR_REVIEW_DISABLED", {
    overrideScopes: ["repository"],
  });
  assert.equal(validate(schemaSameScopeOverride), false);

  const schemaOptOutFailClosed = withSwitch(manifest, "PR_REVIEW_DISABLED", {
    unsetState: "disabled",
  });
  assert.equal(validate(schemaOptOutFailClosed), false);
});

test("validateSwitchesManifest enforces polarity, unsetState invariants, canonical switch presence, and no overrideScopes on organization-only switches", async () => {
  const base = JSON.parse(await readFile(DEFAULT_SWITCHES_PATH, "utf8"));

  const failOpen = withSwitch(base, "METERED_API_KEYS_ENABLED", { failClosed: false });
  assert.throws(() => validateSwitchesManifest(failOpen), /failClosed: true/u);

  const badDefault = withSwitch(base, "PR_REVIEW_DISABLED", { unsetState: "disabled" });
  assert.throws(() => validateSwitchesManifest(badDefault), /unsetState: "enabled"/u);

  const missingSwitch = structuredClone(base);
  missingSwitch.switches = missingSwitch.switches.filter(
    (item) => item.name !== "AUTOMATION_LANES_ENABLED",
  );
  assert.throws(() => validateSwitchesManifest(missingSwitch), /AUTOMATION_LANES_ENABLED/u);

  const duplicateSwitch = structuredClone(base);
  duplicateSwitch.switches.push(structuredClone(duplicateSwitch.switches[0]));
  assert.throws(() => validateSwitchesManifest(duplicateSwitch), /Duplicate switch name/u);

  const badActivationValue = withSwitch(base, "PR_REVIEW_DISABLED", { activationValue: "1" });
  assert.throws(
    () => validateSwitchesManifest(badActivationValue),
    /activationValue must be "true"/u,
  );

  const selfScopeOverride = withSwitch(base, "PR_REVIEW_DISABLED", {
    overrideScopes: ["repository"],
  });
  assert.throws(() => validateSwitchesManifest(selfScopeOverride), /overrideScopes/u);

  for (const name of ["AUTOMATION_LANES_ENABLED", "METERED_API_KEYS_ENABLED"]) {
    const orgOnlyOverride = withSwitch(base, name, { overrideScopes: ["repository"] });
    assert.throws(() => validateSwitchesManifest(orgOnlyOverride), /only by the organization/u);
  }
});

test("validateSwitchesManifest names the field of an invalid switch entry", async () => {
  const base = JSON.parse(await readFile(DEFAULT_SWITCHES_PATH, "utf8"));
  const name = "PR_REVIEW_DISABLED";
  for (const [overrides, message] of [
    [{ name: "PrReview" }, /^Invalid switch name: "PrReview"$/u],
    [{ scope: "team" }, /^Switch PR_REVIEW_DISABLED has invalid scope: team$/u],
    [{ kind: "toggle" }, /^Switch PR_REVIEW_DISABLED has invalid kind: toggle$/u],
    [{ overrideScopes: [] }, /has invalid overrideScopes$/u],
    [{ overrideScopes: "organization" }, /has invalid overrideScopes$/u],
    [{ overrideScopes: ["organization", "organization"] }, /has invalid overrideScopes$/u],
    [{ overrideScopes: ["team"] }, /has invalid overrideScopes$/u],
    [{ description: " " }, /requires a non-empty description$/u],
    [{ failClosed: "no" }, /failClosed must be a boolean$/u],
    [{ polarity: "enabled" }, /ends with _DISABLED and must be failClosed: false/u],
  ]) {
    assert.throws(() => validateSwitchesManifest(withSwitch(base, name, overrides)), { message });
  }
  for (const entry of [null, [], "switch"]) {
    const manifest = { ...base, switches: [entry] };
    assert.throws(() => validateSwitchesManifest(manifest), /must be an object$/u);
  }
  const allowed = withSwitch(base, name, { overrideScopes: ["organization"] });
  assert.equal(validateSwitchesManifest(allowed), allowed);
});

test("switches.mjs CLI supports --root and fails cleanly on missing option arguments", () => {
  const rootRun = spawnSync(process.execPath, [CLI_PATH, "--root", ROOT], { encoding: "utf8" });
  assert.equal(rootRun.status, 0, rootRun.stderr || rootRun.stdout);
  assert.match(
    rootRun.stdout,
    new RegExp(`${REQUIRED_CANONICAL_SWITCHES.length} switch\\(es\\) valid`, "u"),
  );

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
