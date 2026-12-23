import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  DEFAULT_RUNNER_ROLES_PATH,
  loadRunnerRolesManifest,
} from "../runner-roles/runner-roles.mjs";
import {
  DEFAULT_RUNNER_TIERS_PATH,
  loadRunnerTiersManifest,
  validateRunnerTiersManifest,
} from "./runner-tiers.mjs";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "../..");
const SCHEMA_PATH = path.join(HERE, "runner-tiers.schema.json");
const CLI_PATH = path.join(HERE, "runner-tiers.mjs");

async function loadSchemaValidator() {
  const schemaRaw = await readFile(SCHEMA_PATH, "utf8");
  const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
  return {
    ajv,
    validate: ajv.compile(JSON.parse(schemaRaw)),
  };
}

test("committed runner-tiers.json declares canonical 5-step spillover ladder aligned with ci-workflows#1955", async () => {
  const manifest = await loadRunnerTiersManifest(DEFAULT_RUNNER_TIERS_PATH);

  assert.deepEqual(
    manifest.tiers.map((tier) => tier.id),
    ["tier-0-ghec", "tier-1-blacksmith", "tier-2-aca-jobs", "tier-3-ubicloud", "pause"],
  );

  const [tier0, tier1, tier2, tier3, pause] = manifest.tiers;
  assert.equal(tier0.kind, "primary-budget");
  assert.equal(tier0.monthlyBudgetUsd, 300);
  assert.equal(tier0.tripPercent, 85);
  assert.equal(tier0.hardAlertPercent, 92);
  assert.equal(tier0.protectedReservePercent, 15);

  assert.equal(tier1.kind, "free-minutes");
  assert.equal(tier1.freeMinutesCap, 3000);
  assert.equal(tier1.tripMinutes, 2700);

  assert.equal(tier2.kind, "free-minutes");
  assert.equal(tier2.freeMinutesCap, 1500);
  assert.equal(tier2.tripMinutes, 1350);
  assert.equal(tier2.roleTargets.RUNNER_ROLE_LIGHT, "aca-ubuntu-24.04-light");

  assert.equal(tier3.kind, "paid-metered");
  assert.equal(tier3.ratePerMinuteUsd, 0.00125);
  assert.equal(tier3.softAlertUsd, 25);
  assert.equal(tier3.hardStopUsd, 45);

  assert.equal(pause.kind, "pause");
  assert.equal(pause.roleTargets.RUNNER_ROLE_LIGHT, "ci-budget-paused");
  assert.equal(pause.roleTargets.RUNNER_ROLE_BUILD, "ci-budget-paused");
  assert.equal(pause.roleTargets.RUNNER_ROLE_AGENT, "ci-budget-paused");
});

test("committed runner-tiers.json aligns with canonical runner-roles.json defaults and protected boundaries", async () => {
  const [tiersManifest, rolesManifest] = await Promise.all([
    loadRunnerTiersManifest(DEFAULT_RUNNER_TIERS_PATH),
    loadRunnerRolesManifest(DEFAULT_RUNNER_ROLES_PATH),
  ]);

  const expectedProtected = rolesManifest.roles
    .filter((entry) => !entry.spilloverEligible)
    .map((entry) => entry.variable);
  const expectedSpillover = rolesManifest.roles
    .filter((entry) => entry.spilloverEligible)
    .map((entry) => entry.variable);

  assert.deepEqual(tiersManifest.protectedRoles, expectedProtected);
  assert.deepEqual(tiersManifest.spilloverRoles, expectedSpillover);

  const tier0 = tiersManifest.tiers[0];
  for (const entry of rolesManifest.roles.filter((role) => role.spilloverEligible)) {
    assert.equal(tier0.roleTargets[entry.variable], entry.defaultRunner);
  }
});

test("committed runner-tiers.json conforms to runner-tiers.schema.json and rejects malformed tiers", async () => {
  const [{ ajv, validate }, manifest] = await Promise.all([
    loadSchemaValidator(),
    loadRunnerTiersManifest(DEFAULT_RUNNER_TIERS_PATH),
  ]);
  assert.equal(validate(manifest), true, ajv.errorsText(validate.errors));

  const hostedTarget = structuredClone(manifest);
  hostedTarget.tiers[0].roleTargets.RUNNER_ROLE_HOSTED_LIGHT = "blacksmith-2vcpu-ubuntu-2404";
  assert.equal(validate(hostedTarget), false);

  const hostedSpillover = structuredClone(manifest);
  hostedSpillover.spilloverRoles[0] = "RUNNER_ROLE_HOSTED_LIGHT";
  assert.equal(validate(hostedSpillover), false);

  const extraField = structuredClone(manifest);
  extraField.tiers[1].unexpected = 123;
  assert.equal(validate(extraField), false);
});

test("validateRunnerTiersManifest enforces threshold ordering, protected-role isolation, and ladder bookends", async () => {
  const base = JSON.parse(await readFile(DEFAULT_RUNNER_TIERS_PATH, "utf8"));

  const invertedLag = structuredClone(base);
  invertedLag.billingLagNoticeHours = { min: 4, max: 2 };
  assert.throws(() => validateRunnerTiersManifest(invertedLag), /billingLagNoticeHours\.min/u);

  const overflowReserve = structuredClone(base);
  overflowReserve.tiers[0].protectedReservePercent = 20;
  assert.throws(
    () => validateRunnerTiersManifest(overflowReserve),
    /tripPercent \+ protectedReservePercent/u,
  );

  const badHardAlert = structuredClone(base);
  badHardAlert.tiers[0].hardAlertPercent = 80;
  assert.throws(() => validateRunnerTiersManifest(badHardAlert), /hardAlertPercent/u);

  const badFreeTrip = structuredClone(base);
  badFreeTrip.tiers[1].tripMinutes = 3500;
  assert.throws(() => validateRunnerTiersManifest(badFreeTrip), /tripMinutes/u);

  const badMeteredBounds = structuredClone(base);
  badMeteredBounds.tiers[3].softAlertUsd = 50;
  assert.throws(() => validateRunnerTiersManifest(badMeteredBounds), /softAlertUsd/u);

  const hostedPatchAttempt = structuredClone(base);
  hostedPatchAttempt.tiers[1].roleTargets.RUNNER_ROLE_HOSTED_BUILD = "blacksmith-4vcpu-ubuntu-2404";
  assert.throws(() => validateRunnerTiersManifest(hostedPatchAttempt), /protected role/u);

  const missingPauseTail = structuredClone(base);
  missingPauseTail.tiers.pop();
  assert.throws(
    () => validateRunnerTiersManifest(missingPauseTail),
    /Final tier must be kind pause/u,
  );

  const duplicateTier = structuredClone(base);
  duplicateTier.tiers.splice(2, 0, structuredClone(duplicateTier.tiers[1]));
  assert.throws(() => validateRunnerTiersManifest(duplicateTier), /Duplicate tier id/u);
});

test("runner-tiers.mjs CLI supports --root and fails cleanly on invalid arguments", () => {
  const rootRun = spawnSync(process.execPath, [CLI_PATH, "--root", ROOT], { encoding: "utf8" });
  assert.equal(rootRun.status, 0, rootRun.stderr || rootRun.stdout);
  assert.match(rootRun.stdout, /5 tier\(s\) valid/u);

  const missingArg = spawnSync(process.execPath, [CLI_PATH, "--manifest"], { encoding: "utf8" });
  assert.notEqual(missingArg.status, 0);

  const emptyRoot = spawnSync(
    process.execPath,
    [CLI_PATH, "--root", "", "--manifest", DEFAULT_RUNNER_TIERS_PATH],
    { encoding: "utf8" },
  );
  assert.notEqual(emptyRoot.status, 0);

  const unknownArg = spawnSync(process.execPath, [CLI_PATH, "--unknown"], { encoding: "utf8" });
  assert.notEqual(unknownArg.status, 0);
});
