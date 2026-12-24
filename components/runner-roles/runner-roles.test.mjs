import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  DEFAULT_RUNNER_ROLES_PATH,
  loadRunnerRolesManifest,
  REQUIRED_RUNNER_ROLES,
  validateRunnerRolesManifest,
} from "./runner-roles.mjs";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "../..");
const SCHEMA_PATH = path.join(HERE, "runner-roles.schema.json");
const CLI_PATH = path.join(HERE, "runner-roles.mjs");

async function loadSchemaValidator() {
  const schemaRaw = await readFile(SCHEMA_PATH, "utf8");
  const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
  return {
    ajv,
    validate: ajv.compile(JSON.parse(schemaRaw)),
  };
}

test("committed runner-roles.json declares canonical role defaults and spillover separation", async () => {
  const manifest = await loadRunnerRolesManifest(DEFAULT_RUNNER_ROLES_PATH);
  const byRole = new Map(manifest.roles.map((entry) => [entry.role, entry]));

  assert.equal(byRole.size, REQUIRED_RUNNER_ROLES.length);
  for (const role of REQUIRED_RUNNER_ROLES) {
    assert.ok(byRole.has(role), `missing role ${role}`);
  }

  assert.equal(byRole.get("LIGHT").defaultRunner, "ubuntu-slim");
  assert.equal(byRole.get("LIGHT").variable, "RUNNER_ROLE_LIGHT");
  assert.equal(byRole.get("LIGHT").spilloverEligible, true);
  assert.equal(byRole.get("LIGHT").credentialsAllowed, false);

  assert.equal(byRole.get("BUILD").defaultRunner, "ubuntu-24.04");
  assert.equal(byRole.get("BUILD").variable, "RUNNER_ROLE_BUILD");
  assert.equal(byRole.get("BUILD").spilloverEligible, true);
  assert.equal(byRole.get("BUILD").credentialsAllowed, false);

  assert.equal(byRole.get("AGENT").defaultRunner, "ubuntu-24.04");
  assert.equal(byRole.get("AGENT").variable, "RUNNER_ROLE_AGENT");
  assert.equal(byRole.get("AGENT").spilloverEligible, true);
  assert.equal(byRole.get("AGENT").credentialsAllowed, false);

  assert.equal(byRole.get("HOSTED_LIGHT").defaultRunner, "ubuntu-slim");
  assert.equal(byRole.get("HOSTED_LIGHT").variable, "RUNNER_ROLE_HOSTED_LIGHT");
  assert.equal(byRole.get("HOSTED_LIGHT").spilloverEligible, false);
  assert.equal(byRole.get("HOSTED_LIGHT").credentialsAllowed, true);

  assert.equal(byRole.get("HOSTED_BUILD").defaultRunner, "ubuntu-24.04");
  assert.equal(byRole.get("HOSTED_BUILD").variable, "RUNNER_ROLE_HOSTED_BUILD");
  assert.equal(byRole.get("HOSTED_BUILD").spilloverEligible, false);
  assert.equal(byRole.get("HOSTED_BUILD").credentialsAllowed, true);
  assert.deepEqual(byRole.get("HOSTED_BUILD").capabilities, {
    compute: "standard",
    containers: true,
    trustBoundary: "immutable-hosted",
    spilloverEligible: false,
  });
  assert.deepEqual(byRole.get("LIGHT").capabilities, {
    compute: "light",
    containers: false,
    trustBoundary: "untrusted-spillover",
    spilloverEligible: true,
  });

  assert.ok(manifest.secretGroups.modelCredentials.secrets.includes("ANTHROPIC_API_KEY"));
  assert.equal(manifest.secretGroups.modelCredentials.requireHostedRole, true);
  assert.equal(manifest.secretGroups.controlPlaneCredentials.requireHostedRole, true);
});

test("committed runner-roles.json conforms to runner-roles.schema.json and schema rejects invariant violations", async () => {
  const [{ ajv, validate }, manifest] = await Promise.all([
    loadSchemaValidator(),
    loadRunnerRolesManifest(DEFAULT_RUNNER_ROLES_PATH),
  ]);
  assert.equal(validate(manifest), true, ajv.errorsText(validate.errors));

  const extraProperty = structuredClone(manifest);
  extraProperty.roles[0].unexpected = true;
  assert.equal(validate(extraProperty), false);

  const hostedSpillover = structuredClone(manifest);
  hostedSpillover.roles.find((item) => item.role === "HOSTED_LIGHT").spilloverEligible = true;
  assert.equal(validate(hostedSpillover), false);

  const nonHostedCreds = structuredClone(manifest);
  nonHostedCreds.roles.find((item) => item.role === "BUILD").credentialsAllowed = true;
  assert.equal(validate(nonHostedCreds), false);

  const floatingLatest = structuredClone(manifest);
  floatingLatest.roles.find((item) => item.role === "LIGHT").defaultRunner = "ubuntu-latest";
  assert.equal(validate(floatingLatest), false);
});

test("validateRunnerRolesManifest enforces variable derivation, role completeness, and immutability invariants", async () => {
  const base = JSON.parse(await readFile(DEFAULT_RUNNER_ROLES_PATH, "utf8"));

  const driftedVariable = structuredClone(base);
  driftedVariable.roles.find((item) => item.role === "LIGHT").variable = "RUNNER_ROLE_BUILD";
  assert.throws(
    () => validateRunnerRolesManifest(driftedVariable),
    /variable must be RUNNER_ROLE_LIGHT/u,
  );

  const hostedSpillover = structuredClone(base);
  hostedSpillover.roles.find((item) => item.role === "HOSTED_BUILD").spilloverEligible = true;
  assert.throws(() => validateRunnerRolesManifest(hostedSpillover), /spilloverEligible: false/u);

  const spilloverDisabled = structuredClone(base);
  spilloverDisabled.roles.find((item) => item.role === "AGENT").spilloverEligible = false;
  assert.throws(() => validateRunnerRolesManifest(spilloverDisabled), /spilloverEligible: true/u);

  const missingRole = structuredClone(base);
  missingRole.roles = missingRole.roles.filter((item) => item.role !== "HOSTED_LIGHT");
  assert.throws(
    () => validateRunnerRolesManifest(missingRole),
    /missing canonical role HOSTED_LIGHT/u,
  );

  const duplicateRole = structuredClone(base);
  duplicateRole.roles.push(structuredClone(duplicateRole.roles[0]));
  assert.throws(() => validateRunnerRolesManifest(duplicateRole), /Duplicate runner role/u);

  const floatingRunner = structuredClone(base);
  floatingRunner.roles.find((item) => item.role === "BUILD").defaultRunner = "ubuntu-latest";
  assert.throws(() => validateRunnerRolesManifest(floatingRunner), /invalid defaultRunner/u);

  const mismatchedBoundary = structuredClone(base);
  mismatchedBoundary.roles.find((item) => item.role === "LIGHT").capabilities.trustBoundary =
    "immutable-hosted";
  assert.throws(
    () => validateRunnerRolesManifest(mismatchedBoundary),
    /capabilities\.trustBoundary must be untrusted-spillover/u,
  );

  const mismatchedSpillover = structuredClone(base);
  mismatchedSpillover.roles.find((item) => item.role === "BUILD").capabilities.spilloverEligible =
    false;
  assert.throws(
    () => validateRunnerRolesManifest(mismatchedSpillover),
    /capabilities\.spilloverEligible must match spilloverEligible/u,
  );

  const missingSecretGroups = structuredClone(base);
  delete missingSecretGroups.secretGroups;
  assert.throws(() => validateRunnerRolesManifest(missingSecretGroups), /secretGroups/u);

  const nonHostedSecretGroup = structuredClone(base);
  nonHostedSecretGroup.secretGroups.modelCredentials.requireHostedRole = false;
  assert.throws(
    () => validateRunnerRolesManifest(nonHostedSecretGroup),
    /must set requireHostedRole: true/u,
  );
});

test("runner-roles.mjs CLI supports --root and fails cleanly on invalid arguments", () => {
  const rootRun = spawnSync(process.execPath, [CLI_PATH, "--root", ROOT], { encoding: "utf8" });
  assert.equal(rootRun.status, 0, rootRun.stderr || rootRun.stdout);
  assert.match(rootRun.stdout, /5 role\(s\) valid/u);

  const missingArg = spawnSync(process.execPath, [CLI_PATH, "--manifest"], { encoding: "utf8" });
  assert.notEqual(missingArg.status, 0);

  const emptyRoot = spawnSync(
    process.execPath,
    [CLI_PATH, "--root", "", "--manifest", DEFAULT_RUNNER_ROLES_PATH],
    { encoding: "utf8" },
  );
  assert.notEqual(emptyRoot.status, 0);

  const unknownArg = spawnSync(process.execPath, [CLI_PATH, "--unknown"], { encoding: "utf8" });
  assert.notEqual(unknownArg.status, 0);
});
