import assert from "node:assert/strict";
import test from "node:test";

import { auditRepository, ConfigurationError } from "./dependabot-policy.mjs";
import {
  auditWithPolicy,
  CONFORMANT,
  COOLDOWN,
  dependabot,
  minimalPolicy,
  repository,
  rules,
  withCooldown,
} from "./test-helpers.mjs";

test("a longer cooldown than the floor passes", async () => {
  const entry = CONFORMANT.replace("default-days: 7", "default-days: 14");
  const root = await repository({ dependabotYaml: dependabot(entry) });
  assert.deepEqual(await auditRepository({ root }), []);
});

test("a missing cooldown is flagged", async () => {
  const entry = CONFORMANT.replace(COOLDOWN, "");
  const root = await repository({ dependabotYaml: dependabot(entry) });
  assert.deepEqual(rules(await auditRepository({ root })), ["npm:/:cooldown-below-minimum"]);
});

test("a cooldown below the floor is flagged", async () => {
  const entry = CONFORMANT.replace("default-days: 7", "default-days: 6");
  const root = await repository({ dependabotYaml: dependabot(entry) });
  assert.deepEqual(rules(await auditRepository({ root })), ["npm:/:cooldown-below-minimum"]);
});

test("a match-all cooldown exclude bypasses the soak and is flagged", async () => {
  const entry = withCooldown('      exclude:\n        - "*"\n');
  const root = await repository({ dependabotYaml: dependabot(entry) });
  assert.deepEqual(rules(await auditRepository({ root })), [
    "npm:/:cooldown-exclude-outside-fast-track",
    "npm:/:cooldown-soak-bypassed",
  ]);
});

test("a cooldown include restricts the soak and is flagged", async () => {
  const entry = withCooldown('      include:\n        - "some-dep"\n');
  const root = await repository({ dependabotYaml: dependabot(entry) });
  assert.deepEqual(rules(await auditRepository({ root })), ["npm:/:cooldown-soak-bypassed"]);
});

test("a cooldown exclude outside the ecosystem fast track is flagged", async () => {
  const entry = withCooldown('      exclude:\n        - "lodash"\n');
  const root = await repository({ dependabotYaml: dependabot(entry) });
  assert.deepEqual(rules(await auditRepository({ root })), [
    "npm:/:cooldown-exclude-outside-fast-track",
  ]);
});

test("a github-actions cooldown exclude allows anthropics/* and own fast-track entries", async () => {
  const entry = `  - package-ecosystem: github-actions
    directory: /
    open-pull-requests-limit: 5
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
      exclude:
        - "anthropics/*"
        - "melodic-software/*"
    groups:
      github-actions:
        patterns:
          - "*"
`;
  const root = await repository({ dependabotYaml: dependabot(entry) });
  assert.deepEqual(await auditRepository({ root }), []);
});

test("semver-*-days cooldown keys are rejected on github-actions and cannot be waived", async () => {
  for (const key of ["semver-major-days", "semver-minor-days", "semver-patch-days"]) {
    const entry = `  - package-ecosystem: github-actions
    directory: /
    open-pull-requests-limit: 5
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
      ${key}: 7
    groups:
      github-actions:
        patterns:
          - "*"
`;
    const root = await repository({ dependabotYaml: dependabot(entry) });
    const findings = await auditRepository({ root });
    assert.deepEqual(
      rules(findings),
      ["github-actions:/:cooldown-semver-days-unsupported"],
      `github-actions must reject ${key}`,
    );
    assert.ok(findings[0].message.includes(key));
  }

  const belowFloorEntry = `  - package-ecosystem: github-actions
    directory: /
    open-pull-requests-limit: 5
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
      semver-major-days: 5
      semver-patch-days: 0
    groups:
      github-actions:
        patterns:
          - "*"
`;
  const belowFloorRoot = await repository({ dependabotYaml: dependabot(belowFloorEntry) });
  const belowFloorFindings = await auditRepository({ root: belowFloorRoot });
  assert.deepEqual(rules(belowFloorFindings), [
    "github-actions:/:cooldown-semver-days-unsupported",
  ]);
  assert.ok(belowFloorFindings[0].message.includes("semver-major-days"));
  assert.ok(belowFloorFindings[0].message.includes("semver-patch-days"));

  const waivedRoot = await repository({
    dependabotYaml: dependabot(belowFloorEntry),
    config: {
      schemaVersion: 1,
      exceptions: {
        "github-actions:/": {
          reason: "tracks-upstream-release",
          justification: "Schema errors cannot be waived.",
          waives: ["cooldown"],
        },
      },
    },
  });
  assert.deepEqual(rules(await auditRepository({ root: waivedRoot })), [
    "github-actions:/:cooldown-semver-days-unsupported",
    "github-actions:/:exception-inventory-drift",
  ]);
});

test("semver-*-days cooldown keys remain accepted on SemVer ecosystems", async () => {
  const entry = withCooldown("      semver-minor-days: 7\n      semver-patch-days: 7\n");
  const root = await repository({ dependabotYaml: dependabot(entry) });
  assert.deepEqual(await auditRepository({ root }), []);
});

test("a semver-major-days below the major class is flagged", async () => {
  const entry = CONFORMANT.replace("semver-major-days: 7", "semver-major-days: 5");
  assert.deepEqual(rules(await auditWithPolicy(minimalPolicy(), entry)), [
    "npm:/:cooldown-major-below-major-class",
  ]);
});

test("a missing semver-major-days is flagged where the ecosystem supports it and can be waived", async () => {
  const entry = CONFORMANT.replace("      semver-major-days: 7\n", "");
  const root = await repository({ dependabotYaml: dependabot(entry) });
  const findings = await auditRepository({ root });
  assert.deepEqual(rules(findings), ["npm:/:cooldown-major-days-missing"]);
  assert.match(findings[0].message, />= 7 \(the major class\) for package-ecosystem "npm"/u);
  const waivedRoot = await repository({
    dependabotYaml: dependabot(entry),
    config: {
      schemaVersion: 1,
      exceptions: {
        "npm:/": {
          reason: "tracks-upstream-release",
          justification: "This root tracks upstream majors.",
          waives: ["cooldown"],
        },
      },
    },
  });
  assert.deepEqual(await auditRepository({ root: waivedRoot }), []);
});

test("an ecosystem without SemVer cooldown support needs only default-days", async () => {
  for (const ecosystem of ["docker", "github-actions", "terraform"]) {
    const withMajor = CONFORMANT.replace("ecosystem: npm", `ecosystem: ${ecosystem}`);
    const withoutMajor = withMajor.replace("      semver-major-days: 7\n", "");
    const root = await repository({ dependabotYaml: dependabot(withoutMajor) });
    assert.deepEqual(await auditRepository({ root }), [], `${ecosystem} needs no major days`);
    const rejected = await repository({ dependabotYaml: dependabot(withMajor) });
    assert.deepEqual(rules(await auditRepository({ root: rejected })), [
      `${ecosystem}:/:cooldown-semver-days-unsupported`,
    ]);
  }
});

test("a cooldown waiver also suppresses a bypassed soak", async () => {
  const entry = withCooldown('      exclude:\n        - "*"\n');
  const root = await repository({
    dependabotYaml: dependabot(entry),
    config: {
      schemaVersion: 1,
      exceptions: {
        "npm:/": {
          reason: "tracks-upstream-release",
          justification: "This root intentionally opts out of the soak.",
          waives: ["cooldown"],
        },
      },
    },
  });
  assert.deepEqual(await auditRepository({ root }), []);
});

test("a semver-specific cooldown below the floor is flagged", async () => {
  const entry = withCooldown("      semver-patch-days: 0\n");
  const root = await repository({ dependabotYaml: dependabot(entry) });
  assert.deepEqual(rules(await auditRepository({ root })), ["npm:/:cooldown-below-minimum"]);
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
  const gomodRoot = await repository({ dependabotYaml: dependabot(gomodEntry) });
  assert.deepEqual(await auditRepository({ root: gomodRoot }), []);

  const axeEntry = withCooldown('      exclude:\n        - "@axe-core/*"\n');
  const axeRoot = await repository({ dependabotYaml: dependabot(axeEntry) });
  assert.deepEqual(rules(await auditRepository({ root: axeRoot })), [
    "npm:/:cooldown-exclude-outside-fast-track",
  ]);
});

test("a floor that differs from the patch class fails closed", async () => {
  const policy = minimalPolicy();
  policy.cooldownMinimumDays = 4;
  await assert.rejects(
    auditWithPolicy(policy),
    (error) =>
      error instanceof ConfigurationError &&
      error.message.includes("must equal policy.cooldownDays.patch"),
  );
});
