import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  DEFAULT_RUNNER_ROLES_PATH,
  loadRunnerRolesManifest,
  validateRunnerRolesManifest,
} from "./runner-roles.mjs";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "../..");
const SCHEMA_PATH = path.join(HERE, "runner-roles.schema.json");
const CLI_PATH = path.join(HERE, "runner-roles.mjs");

async function loadSchemaValidator() {
  const schemaRaw = await readFile(SCHEMA_PATH, "utf8");
  const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
  return { ajv, validate: ajv.compile(JSON.parse(schemaRaw)) };
}

function withRole(manifest, role, edit) {
  const copy = structuredClone(manifest);
  edit(copy.roles.find((item) => item.role === role));
  return copy;
}

function runCli(...args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: "utf8" });
}

test("committed runner-roles.json conforms to runner-roles.schema.json and schema rejects invariant violations", async () => {
  const [{ ajv, validate }, manifest] = await Promise.all([
    loadSchemaValidator(),
    loadRunnerRolesManifest(DEFAULT_RUNNER_ROLES_PATH),
  ]);
  assert.equal(validate(manifest), true, ajv.errorsText(validate.errors));

  const extraProperty = structuredClone(manifest);
  extraProperty.roles[0].unexpected = true;
  assert.equal(validate(extraProperty), false);

  const hostedSpillover = withRole(manifest, "HOSTED_LIGHT", (entry) => {
    entry.spilloverEligible = true;
  });
  assert.equal(validate(hostedSpillover), false);

  const nonHostedCreds = withRole(manifest, "BUILD", (entry) => {
    entry.credentialsAllowed = true;
  });
  assert.equal(validate(nonHostedCreds), false);

  const floatingLatest = withRole(manifest, "LIGHT", (entry) => {
    entry.defaultRunner = "ubuntu-latest";
  });
  assert.equal(validate(floatingLatest), false);

  const agentGeneralCreds = withRole(manifest, "AGENT", (entry) => {
    entry.credentialsAllowed = true;
  });
  assert.equal(validate(agentGeneralCreds), false);

  const agentExtraSecretGroup = withRole(manifest, "AGENT", (entry) => {
    entry.allowedSecretGroups = ["modelCredentials", "controlPlaneCredentials"];
  });
  assert.equal(validate(agentExtraSecretGroup), false);

  const agentMissingSecretGroups = withRole(manifest, "AGENT", (entry) => {
    delete entry.allowedSecretGroups;
  });
  assert.equal(validate(agentMissingSecretGroups), false);

  const selfHostedAgentAmbientOnly = withRole(manifest, "SELF_HOSTED_AGENT", (entry) => {
    delete entry.allowedSecretGroups;
  });
  assert.equal(validate(selfHostedAgentAmbientOnly), true);

  const selfHostedAgentSpillover = withRole(manifest, "SELF_HOSTED_AGENT", (entry) => {
    entry.spilloverEligible = true;
    entry.capabilities.spilloverEligible = true;
  });
  assert.equal(validate(selfHostedAgentSpillover), false);

  const selfHostedAgentGeneralCreds = withRole(manifest, "SELF_HOSTED_AGENT", (entry) => {
    entry.credentialsAllowed = true;
  });
  assert.equal(validate(selfHostedAgentGeneralCreds), false);

  const selfHostedAgentControlPlane = withRole(manifest, "SELF_HOSTED_AGENT", (entry) => {
    entry.allowedSecretGroups = ["controlPlaneCredentials"];
  });
  assert.equal(validate(selfHostedAgentControlPlane), false);

  const selfHostedAgentWrongBoundary = withRole(manifest, "SELF_HOSTED_AGENT", (entry) => {
    entry.capabilities.trustBoundary = "soc2-ephemeral-vm-spillover";
  });
  assert.equal(validate(selfHostedAgentWrongBoundary), false);

  const buildWithSecretGroups = withRole(manifest, "BUILD", (entry) => {
    entry.allowedSecretGroups = ["modelCredentials"];
  });
  assert.equal(validate(buildWithSecretGroups), false);

  const downgradedControlPlane = structuredClone(manifest);
  downgradedControlPlane.secretGroups.controlPlaneCredentials.requiredTrustBoundary =
    "soc2-ephemeral-vm-spillover";
  downgradedControlPlane.secretGroups.controlPlaneCredentials.requireHostedRole = false;
  assert.equal(validate(downgradedControlPlane), false);

  const missingControlPlane = structuredClone(manifest);
  delete missingControlPlane.secretGroups.controlPlaneCredentials;
  assert.equal(validate(missingControlPlane), false);

  const mismatchedModelGroup = structuredClone(manifest);
  mismatchedModelGroup.secretGroups.modelCredentials.requiredTrustBoundary = "immutable-hosted";
  mismatchedModelGroup.secretGroups.modelCredentials.requireHostedRole = false;
  assert.equal(validate(mismatchedModelGroup), false);
});

test("validateRunnerRolesManifest enforces variable derivation, role completeness, and immutability invariants", async () => {
  const base = JSON.parse(await readFile(DEFAULT_RUNNER_ROLES_PATH, "utf8"));

  const driftedVariable = withRole(base, "LIGHT", (entry) => {
    entry.variable = "RUNNER_ROLE_BUILD";
  });
  assert.throws(
    () => validateRunnerRolesManifest(driftedVariable),
    /variable must be RUNNER_ROLE_LIGHT/u,
  );

  const hostedSpillover = withRole(base, "HOSTED_BUILD", (entry) => {
    entry.spilloverEligible = true;
  });
  assert.throws(() => validateRunnerRolesManifest(hostedSpillover), /spilloverEligible: false/u);

  const spilloverDisabled = withRole(base, "AGENT", (entry) => {
    entry.spilloverEligible = false;
  });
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

  const floatingRunner = withRole(base, "BUILD", (entry) => {
    entry.defaultRunner = "ubuntu-latest";
  });
  assert.throws(() => validateRunnerRolesManifest(floatingRunner), /invalid defaultRunner/u);

  const mismatchedBoundary = withRole(base, "LIGHT", (entry) => {
    entry.capabilities.trustBoundary = "immutable-hosted";
  });
  assert.throws(
    () => validateRunnerRolesManifest(mismatchedBoundary),
    /capabilities\.trustBoundary must be untrusted-spillover/u,
  );

  const mismatchedSpillover = withRole(base, "BUILD", (entry) => {
    entry.capabilities.spilloverEligible = false;
  });
  assert.throws(
    () => validateRunnerRolesManifest(mismatchedSpillover),
    /capabilities\.spilloverEligible must match spilloverEligible/u,
  );

  const missingSecretGroups = structuredClone(base);
  delete missingSecretGroups.secretGroups;
  assert.throws(() => validateRunnerRolesManifest(missingSecretGroups), /secretGroups/u);

  const nonHostedSecretGroup = structuredClone(base);
  nonHostedSecretGroup.secretGroups.controlPlaneCredentials.requireHostedRole = false;
  assert.throws(
    () => validateRunnerRolesManifest(nonHostedSecretGroup),
    /requireHostedRole must equal true/u,
  );

  const widenedAgentSecrets = withRole(base, "AGENT", (entry) => {
    entry.allowedSecretGroups = ["modelCredentials", "controlPlaneCredentials"];
  });
  assert.throws(
    () => validateRunnerRolesManifest(widenedAgentSecrets),
    /allowedSecretGroups strictly to \['modelCredentials'\]/u,
  );

  const buildWithSecretGroup = withRole(base, "BUILD", (entry) => {
    entry.allowedSecretGroups = ["modelCredentials"];
  });
  assert.throws(
    () => validateRunnerRolesManifest(buildWithSecretGroup),
    /must not declare allowedSecretGroups/u,
  );

  const movedControlSecret = structuredClone(base);
  movedControlSecret.secretGroups.modelCredentials.secrets.push("APP_PRIVATE_KEY");
  movedControlSecret.secretGroups.controlPlaneCredentials.secrets =
    movedControlSecret.secretGroups.controlPlaneCredentials.secrets.filter(
      (s) => s !== "APP_PRIVATE_KEY",
    );
  assert.throws(
    () => validateRunnerRolesManifest(movedControlSecret),
    /not in the reviewed modelCredentials allowlist/u,
  );

  const unreviewedModelSecret = structuredClone(base);
  unreviewedModelSecret.secretGroups.modelCredentials.secrets.push("DEPLOY_TOKEN");
  assert.throws(
    () => validateRunnerRolesManifest(unreviewedModelSecret),
    /not in the reviewed modelCredentials allowlist/u,
  );

  const agentGeneralCreds = withRole(base, "AGENT", (entry) => {
    entry.credentialsAllowed = true;
  });
  assert.throws(
    () => validateRunnerRolesManifest(agentGeneralCreds),
    /AGENT role must declare credentialsAllowed: false/u,
  );

  const selfHostedAgentAmbientOnly = withRole(base, "SELF_HOSTED_AGENT", (entry) => {
    delete entry.allowedSecretGroups;
  });
  assert.doesNotThrow(() => validateRunnerRolesManifest(selfHostedAgentAmbientOnly));

  const selfHostedAgentSpillover = withRole(base, "SELF_HOSTED_AGENT", (entry) => {
    entry.spilloverEligible = true;
    entry.capabilities.spilloverEligible = true;
  });
  assert.throws(
    () => validateRunnerRolesManifest(selfHostedAgentSpillover),
    /SELF_HOSTED_AGENT role must declare spilloverEligible: false/u,
  );

  const selfHostedAgentGeneralCreds = withRole(base, "SELF_HOSTED_AGENT", (entry) => {
    entry.credentialsAllowed = true;
  });
  assert.throws(
    () => validateRunnerRolesManifest(selfHostedAgentGeneralCreds),
    /SELF_HOSTED_AGENT role must declare credentialsAllowed: false/u,
  );

  const selfHostedAgentControlPlane = withRole(base, "SELF_HOSTED_AGENT", (entry) => {
    entry.allowedSecretGroups = ["controlPlaneCredentials"];
  });
  assert.throws(
    () => validateRunnerRolesManifest(selfHostedAgentControlPlane),
    /SELF_HOSTED_AGENT role must restrict allowedSecretGroups strictly to \['modelCredentials'\]/u,
  );

  const selfHostedAgentWrongBoundary = withRole(base, "SELF_HOSTED_AGENT", (entry) => {
    entry.capabilities.trustBoundary = "immutable-hosted";
  });
  assert.throws(
    () => validateRunnerRolesManifest(selfHostedAgentWrongBoundary),
    /capabilities\.trustBoundary must be dedicated-self-hosted/u,
  );

  const missingSelfHostedAgent = structuredClone(base);
  missingSelfHostedAgent.roles = missingSelfHostedAgent.roles.filter(
    (item) => item.role !== "SELF_HOSTED_AGENT",
  );
  assert.throws(
    () => validateRunnerRolesManifest(missingSelfHostedAgent),
    /missing canonical role SELF_HOSTED_AGENT/u,
  );

  const duplicatedAcrossGroups = structuredClone(base);
  duplicatedAcrossGroups.secretGroups.controlPlaneCredentials.secrets.push("ANTHROPIC_API_KEY");
  assert.throws(
    () => validateRunnerRolesManifest(duplicatedAcrossGroups),
    /duplicated across secret groups/u,
  );

  const contradictoryGroup = structuredClone(base);
  contradictoryGroup.secretGroups.modelCredentials.requiredTrustBoundary = "immutable-hosted";
  contradictoryGroup.secretGroups.modelCredentials.requireHostedRole = true;
  assert.throws(
    () => validateRunnerRolesManifest(contradictoryGroup),
    /does not satisfy secret group modelCredentials/u,
  );

  const missingControlPlaneGroup = structuredClone(base);
  delete missingControlPlaneGroup.secretGroups.controlPlaneCredentials;
  assert.throws(
    () => validateRunnerRolesManifest(missingControlPlaneGroup),
    /must declare controlPlaneCredentials/u,
  );
});

test("runner-roles.mjs CLI supports --root and fails cleanly on invalid arguments", () => {
  const rootRun = runCli("--root", ROOT);
  assert.equal(rootRun.status, 0, rootRun.stderr || rootRun.stdout);
  assert.match(rootRun.stdout, /6 role\(s\) valid/u);

  const missingArg = runCli("--manifest");
  assert.notEqual(missingArg.status, 0);

  const emptyRoot = runCli("--root", "", "--manifest", DEFAULT_RUNNER_ROLES_PATH);
  assert.notEqual(emptyRoot.status, 0);

  const unknownArg = runCli("--unknown");
  assert.notEqual(unknownArg.status, 0);
});
