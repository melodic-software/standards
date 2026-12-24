import assert from "node:assert/strict";
import test from "node:test";

import {
  ACTIONS_ENTRY,
  auditEntries,
  auditWithPolicy,
  CONFORMANT,
  COOLDOWN,
  configurationError,
  exception,
  minimalPolicy,
  rules,
  withCooldown,
} from "./test-helpers.mjs";

test("a longer cooldown than the floor passes", async () => {
  const entry = CONFORMANT.replace("default-days: 7", "default-days: 14");
  assert.deepEqual(await auditEntries(entry), []);
});

test("a missing cooldown is flagged", async () => {
  const entry = CONFORMANT.replace(COOLDOWN, "");
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:cooldown-below-minimum"]);
});

test("a cooldown below the floor is flagged", async () => {
  const entry = CONFORMANT.replace("default-days: 7", "default-days: 6");
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:cooldown-below-minimum"]);
});

test("a match-all cooldown exclude bypasses the soak and is flagged", async () => {
  const entry = withCooldown('      exclude:\n        - "*"\n');
  assert.deepEqual(rules(await auditEntries(entry)), [
    "npm:/:cooldown-exclude-outside-fast-track",
    "npm:/:cooldown-soak-bypassed",
  ]);
});

test("a cooldown include restricts the soak and is flagged", async () => {
  const entry = withCooldown('      include:\n        - "some-dep"\n');
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:cooldown-soak-bypassed"]);
});

test("a cooldown exclude outside the ecosystem fast track is flagged", async () => {
  const entry = withCooldown('      exclude:\n        - "lodash"\n');
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:cooldown-exclude-outside-fast-track"]);
});

test("a github-actions cooldown exclude allows anthropics/* and own fast-track entries", async () => {
  const entry = withCooldown(
    '      exclude:\n        - "anthropics/*"\n        - "melodic-software/*"\n',
    ACTIONS_ENTRY,
  );
  assert.deepEqual(await auditEntries(entry), []);
});

test("semver-*-days cooldown keys are rejected on github-actions and cannot be waived", async () => {
  for (const key of ["semver-major-days", "semver-minor-days", "semver-patch-days"]) {
    const entry = withCooldown(`      ${key}: 7\n`, ACTIONS_ENTRY);
    const findings = await auditEntries(entry);
    assert.deepEqual(
      rules(findings),
      ["github-actions:/:cooldown-semver-days-unsupported"],
      `github-actions must reject ${key}`,
    );
    assert.ok(findings[0].message.includes(key));
  }

  const belowFloorEntry = withCooldown(
    "      semver-major-days: 5\n      semver-patch-days: 0\n",
    ACTIONS_ENTRY,
  );
  const belowFloorFindings = await auditEntries(belowFloorEntry);
  assert.deepEqual(rules(belowFloorFindings), [
    "github-actions:/:cooldown-semver-days-unsupported",
  ]);
  assert.ok(belowFloorFindings[0].message.includes("semver-major-days"));
  assert.ok(belowFloorFindings[0].message.includes("semver-patch-days"));

  const waived = exception("github-actions:/", {
    reason: "tracks-upstream-release",
    justification: "Schema errors cannot be waived.",
    waives: ["cooldown"],
  });
  assert.deepEqual(rules(await auditEntries(belowFloorEntry, waived)), [
    "github-actions:/:cooldown-semver-days-unsupported",
    "github-actions:/:exception-inventory-drift",
  ]);
});

test("semver-*-days cooldown keys remain accepted on SemVer ecosystems", async () => {
  const entry = withCooldown("      semver-minor-days: 7\n      semver-patch-days: 7\n");
  assert.deepEqual(await auditEntries(entry), []);
});

test("a semver-major-days below the major class is flagged", async () => {
  const entry = CONFORMANT.replace("semver-major-days: 7", "semver-major-days: 5");
  assert.deepEqual(rules(await auditWithPolicy(minimalPolicy(), entry)), [
    "npm:/:cooldown-major-below-major-class",
  ]);
});

test("a missing semver-major-days is flagged where the ecosystem supports it and can be waived", async () => {
  const entry = CONFORMANT.replace("      semver-major-days: 7\n", "");
  const findings = await auditEntries(entry);
  assert.deepEqual(rules(findings), ["npm:/:cooldown-major-days-missing"]);
  assert.match(findings[0].message, />= 7 \(the major class\) for package-ecosystem "npm"/u);
  const waived = exception("npm:/", {
    reason: "tracks-upstream-release",
    justification: "This root tracks upstream majors.",
    waives: ["cooldown"],
  });
  assert.deepEqual(await auditEntries(entry, waived), []);
});

test("an ecosystem without SemVer cooldown support needs only default-days", async () => {
  for (const ecosystem of ["docker", "github-actions", "terraform"]) {
    const withMajor = CONFORMANT.replace("ecosystem: npm", `ecosystem: ${ecosystem}`);
    const withoutMajor = withMajor.replace("      semver-major-days: 7\n", "");
    assert.deepEqual(await auditEntries(withoutMajor), [], `${ecosystem} needs no major days`);
    assert.deepEqual(rules(await auditEntries(withMajor)), [
      `${ecosystem}:/:cooldown-semver-days-unsupported`,
    ]);
  }
});

test("a cooldown waiver also suppresses a bypassed soak", async () => {
  const entry = withCooldown('      exclude:\n        - "*"\n');
  const config = exception("npm:/", {
    reason: "tracks-upstream-release",
    justification: "This root intentionally opts out of the soak.",
    waives: ["cooldown"],
  });
  assert.deepEqual(await auditEntries(entry, config), []);
});

test("a semver-specific cooldown below the floor is flagged", async () => {
  const entry = withCooldown("      semver-patch-days: 0\n");
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:cooldown-below-minimum"]);
});

test("zero-cooldown trustTier patterns are accepted in cooldown.exclude while soaked tiers are rejected", async () => {
  const allowedEntry = withCooldown('      exclude:\n        - "@azure/*"\n');
  assert.deepEqual(await auditWithPolicy(minimalPolicy(), allowedEntry), []);
  const soakedEntry = withCooldown('      exclude:\n        - "zod"\n');
  assert.deepEqual(rules(await auditWithPolicy(minimalPolicy(), soakedEntry)), [
    "npm:/:cooldown-exclude-outside-fast-track",
  ]);
});

test("shipped policy accepts Microsoft gomod platform excludes and rejects ecosystem excludes", async () => {
  const gomodEntry = `  - package-ecosystem: gomod
    directory: /
    open-pull-requests-limit: 5
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
      semver-major-days: 7
      exclude:
        - "github.com/Microsoft/*"
        - "github.com/microsoft/*"
    groups:
      gomod-minor-patch:
        update-types:
          - minor
          - patch
`;
  assert.deepEqual(await auditEntries(gomodEntry), []);

  const axeEntry = withCooldown('      exclude:\n        - "@axe-core/*"\n');
  assert.deepEqual(rules(await auditEntries(axeEntry)), [
    "npm:/:cooldown-exclude-outside-fast-track",
  ]);
});

test("a floor that differs from the patch class fails closed", async () => {
  const policy = minimalPolicy();
  policy.cooldownMinimumDays = 4;
  await assert.rejects(
    auditWithPolicy(policy),
    configurationError("must equal policy.cooldownDays.patch"),
  );
});
