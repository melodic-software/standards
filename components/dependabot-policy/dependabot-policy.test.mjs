import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  auditRepository,
  ConfigurationError,
  parseArguments,
  parseUniqueJson,
} from "./dependabot-policy.mjs";
import {
  ACTIONS_ENTRY,
  actionsEntry,
  auditEntries,
  auditWithPolicy,
  CONFORMANT,
  COOLDOWN,
  configurationError,
  dependabot,
  exception,
  minimalPolicy,
  repository,
  rules,
} from "./policy-test-fixtures.mjs";

function withGroups(groups) {
  return CONFORMANT.replace(/ {4}groups:\n[\s\S]*$/u, `    groups:\n${groups}`);
}

function rejectsConfiguration(promise, message) {
  return assert.rejects(promise, configurationError(), message);
}

test("command-line parsing preserves defaults and follows strict Node syntax", () => {
  assert.deepEqual(parseArguments(["--"]), {
    root: process.cwd(),
    configPath: ".github/dependabot-policy.json",
    dependabotPath: ".github/dependabot.yml",
    policyPath: fileURLToPath(new URL("./policy.json", import.meta.url)),
    repository: undefined,
    json: false,
  });
  assert.deepEqual(
    parseArguments([
      "--json",
      "--root=repo",
      "--config=config.json",
      "--dependabot=custom-dependabot.yml",
      "--policy=policy.json",
      "--repository=melodic-software/sample",
    ]),
    {
      root: "repo",
      configPath: "config.json",
      dependabotPath: "custom-dependabot.yml",
      policyPath: "policy.json",
      repository: "melodic-software/sample",
      json: true,
    },
  );
  assert.equal(parseArguments(["--policy=-policy.json"]).policyPath, "-policy.json");

  for (const [argv, pattern] of [
    [["--unknown"], /Unknown option/u],
    [["--policy", "-policy.json"], /ambiguous/u],
    [["repo"], /Unexpected argument/u],
    [["--repository=sample"], /Fix: pass the full name/u],
    [["--repository="], /Fix: pass the full name/u],
  ]) {
    assert.throws(
      () => parseArguments(argv),
      (error) => error instanceof ConfigurationError && pattern.test(error.message),
    );
  }
});

test("a fully conformant config passes", async () => {
  assert.deepEqual(await auditEntries(CONFORMANT), []);
});

test("multiple conformant entries including the directories plural form pass", async () => {
  const entries = `${CONFORMANT}${ACTIONS_ENTRY.replace(
    "    directory: /",
    "    directories:\n      - /\n      - /.github/actions/*",
  )}`;
  assert.deepEqual(await auditEntries(entries), []);
});

test("an entry with directories is held to the cooldown and groups rules", async () => {
  const entry = CONFORMANT.replace("directory: /", "directories: [/, /tools]")
    .replace("default-days: 7", "default-days: 1")
    .replace(/ {4}groups:\n[\s\S]*$/u, "");
  assert.deepEqual(rules(await auditEntries(entry)), [
    "npm:/,/tools:cooldown-below-minimum",
    "npm:/,/tools:groups-missing",
  ]);
});

test("a missing dependabot config is flagged at the path that was read", async () => {
  const root = await repository({});
  const missing = rules(await auditRepository({ root }));
  assert.deepEqual(missing, [".github/dependabot.yml:dependabot-config-missing"]);
  const custom = rules(await auditRepository({ root, dependabotPath: "custom.yml" }));
  assert.deepEqual(custom, ["custom.yml:dependabot-config-missing"]);
});

test("only a named repository whose actions the standards sync all moves needs no config", async () => {
  const step = (ref) => ({ steps: [{ uses: ref }] });
  const synced = {
    check: step("actions/checkout@v7"),
    own: step("$/.github/actions/own"),
    review: { uses: "melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1" },
  };
  const audit = async (jobs, name = ".github") =>
    auditRepository({
      root: await repository({ workflow: JSON.stringify({ jobs }) }),
      repository: `melodic-software/${name}`,
    });
  const missing = [".github/dependabot.yml:dependabot-config-missing"];
  assert.deepEqual(await audit(synced), []);
  assert.deepEqual(rules(await audit(synced, "tools")), missing);
  assert.deepEqual(rules(await audit({})), missing);

  const sha = "45bfe0192ca1faeb007ade9deae92b16b8254a0d";
  for (const [other, job] of [
    ["astral-sh/setup-uv@v7", step("astral-sh/setup-uv@v7")],
    [`actions/configure-pages@${sha}`, step(`actions/configure-pages@${sha}`)],
    [
      "someone/shared/.github/workflows/a.yml@v1",
      { uses: "someone/shared/.github/workflows/a.yml@v1" },
    ],
    ["a/b@v1\n::error::forged", step("a/b@v1\n::error::forged")],
  ]) {
    const [found, ...rest] = await audit({ ...synced, other: job });
    assert.deepEqual([found.rule, rest], ["dependabot-config-missing", []]);
    assert.ok(found.message.includes(`does not move ${JSON.stringify(other)}.`), found.message);
  }
});

test("a non-weekly schedule is flagged", async () => {
  const entry = CONFORMANT.replace("interval: weekly", "interval: daily");
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:schedule-not-standard"]);
});

test("the shipped policy rejects a daily github-actions schedule", async () => {
  const entry = actionsEntry("daily");
  assert.deepEqual(rules(await auditEntries(entry)), ["github-actions:/:schedule-not-standard"]);
});

test("a version 2 config with no updates entries fails closed", async () => {
  const noUpdates = await repository({ dependabotYaml: "version: 2\n" });
  assert.deepEqual(rules(await auditRepository({ root: noUpdates })), [
    ".github/dependabot.yml:updates-missing",
  ]);
  const nonArray = await repository({ dependabotYaml: "version: 2\nupdates:\n  foo: bar\n" });
  assert.deepEqual(rules(await auditRepository({ root: nonArray })), [
    ".github/dependabot.yml:updates-missing",
  ]);
});

test("a missing groups block is flagged", async () => {
  const entry = `  - package-ecosystem: npm
    directory: /
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
      semver-major-days: 7
`;
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:groups-missing"]);
});

test("an open-pull-requests-limit above the maximum is flagged", async () => {
  const entry = CONFORMANT.replace("open-pull-requests-limit: 5", "open-pull-requests-limit: 10");
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:pr-limit-too-high"]);
});

test("a zero open-pull-requests-limit disables updates and is flagged", async () => {
  const entry = CONFORMANT.replace("open-pull-requests-limit: 5", "open-pull-requests-limit: 0");
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:pr-limit-disables-updates"]);
});

test("a groups block that only applies to security updates is flagged", async () => {
  const entry = withGroups(`      security-only:
        applies-to: security-updates
        patterns:
          - "*"
`);
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:groups-missing"]);
});

test("a groups block that explicitly applies to version updates passes", async () => {
  const entry = withGroups(`      versions:
        applies-to: version-updates
        patterns:
          - "*"
`);
  assert.deepEqual(await auditEntries(entry), []);
});

test("a version group that excludes every pattern is flagged", async () => {
  const entry = withGroups(`      versions:
        patterns:
          - "*"
        exclude-patterns:
          - "*"
`);
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:groups-missing"]);
});

test("a group that is not a mapping covers no version updates", async () => {
  assert.deepEqual(rules(await auditEntries(withGroups("      versions: all\n"))), [
    "npm:/:groups-missing",
  ]);
});

test("a match-all ignore rule disables updates and is flagged", async () => {
  const entry = `${CONFORMANT}    ignore:\n      - dependency-name: "*"\n`;
  assert.deepEqual(rules(await auditEntries(entry)), ["npm:/:ignore-disables-updates"]);
});

test("a narrow ignore rule still passes", async () => {
  const entry = `${CONFORMANT}    ignore:\n      - dependency-name: "melodic-software/ci-workflows/*"\n`;
  assert.deepEqual(await auditEntries(entry), []);
});

test("an omitted open-pull-requests-limit is accepted (GitHub default is the maximum)", async () => {
  const entry = CONFORMANT.replace("    open-pull-requests-limit: 5\n", "");
  assert.deepEqual(await auditEntries(entry), []);
});

test("an unsupported version is flagged", async () => {
  const root = await repository({ dependabotYaml: `version: 1\nupdates:\n${CONFORMANT}` });
  assert.deepEqual(rules(await auditRepository({ root })), [
    ".github/dependabot.yml:unsupported-version",
  ]);
});

test("tracks-upstream-release waives schedule and cooldown for a fast-tracked entry", async () => {
  const entry = CONFORMANT.replace("interval: weekly", "interval: daily").replace(COOLDOWN, "");
  const config = exception("npm:/", {
    reason: "tracks-upstream-release",
    justification: "This root tracks the latest upstream release deliberately.",
    waives: ["schedule", "cooldown"],
  });
  assert.deepEqual(await auditEntries(entry, config), []);
});

test("single-tool-ecosystem waives the groups requirement", async () => {
  const entry = `  - package-ecosystem: pip
    directory: /.github
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
      semver-major-days: 7
`;
  const config = exception("pip:/.github", {
    reason: "single-tool-ecosystem",
    justification: "One pinned tool; grouping is a no-op.",
    waives: ["groups"],
  });
  assert.deepEqual(await auditEntries(entry, config), []);
});

test("an exception on a non-existent entry is drift", async () => {
  const config = exception("gomod:/", {
    reason: "single-tool-ecosystem",
    justification: "No such entry.",
    waives: ["groups"],
  });
  assert.deepEqual(rules(await auditEntries(CONFORMANT, config)), [
    "gomod:/:exception-inventory-drift",
  ]);
});

test("a waiver for an already-satisfied rule is drift", async () => {
  const config = exception("npm:/", {
    reason: "single-tool-ecosystem",
    justification: "Groups are actually present, so this waiver is unused.",
    waives: ["groups"],
  });
  assert.deepEqual(rules(await auditEntries(CONFORMANT, config)), [
    "npm:/:exception-inventory-drift",
  ]);
});

test("an unknown reason, unknown waiver, or missing justification fails closed", async () => {
  const badReason = exception("npm:/", {
    reason: "because",
    justification: "x",
    waives: ["groups"],
  });
  await rejectsConfiguration(auditEntries(CONFORMANT, badReason));
  const badWaive = exception("npm:/", {
    reason: "single-tool-ecosystem",
    justification: "x",
    waives: ["limit"],
  });
  await rejectsConfiguration(auditEntries(CONFORMANT, badWaive));
  const noJustification = exception("npm:/", {
    reason: "single-tool-ecosystem",
    waives: ["groups"],
  });
  await rejectsConfiguration(auditEntries(CONFORMANT, noJustification));
});

test("an unknown config key fails closed", async () => {
  const config = { schemaVersion: 1, exceptions: {}, extra: true };
  await rejectsConfiguration(auditEntries(CONFORMANT, config));
});

test("a malformed dependabot.yml fails closed", async () => {
  const root = await repository({ dependabotYaml: "version: 2\nupdates: : :\n" });
  await rejectsConfiguration(auditRepository({ root }));
});

test("a dependabot.yml with an alias fails closed", async () => {
  const dependabotYaml = dependabot(CONFORMANT)
    .replace("directory: /", "directory: &root /")
    .replace("interval: weekly", "interval: weekly\n      timezone: *root");
  const root = await repository({ dependabotYaml });
  await assert.rejects(auditRepository({ root }), /alias/iu);
});

test("a scalar or null update entry is flagged", async () => {
  const scalar = await repository({ dependabotYaml: "version: 2\nupdates:\n  - just-a-string\n" });
  assert.deepEqual(rules(await auditRepository({ root: scalar })), [
    "updates[0]:malformed-update-entry",
  ]);
  const nullEntry = await repository({ dependabotYaml: "version: 2\nupdates:\n  - null\n" });
  assert.deepEqual(rules(await auditRepository({ root: nullEntry })), [
    "updates[0]:malformed-update-entry",
  ]);
});

test("an update entry missing identity keys is flagged", async () => {
  const noEcosystem = await repository({
    dependabotYaml:
      "version: 2\nupdates:\n  - directory: /\n    schedule:\n      interval: weekly\n",
  });
  assert.deepEqual(rules(await auditRepository({ root: noEcosystem })), [
    "updates[0]:incomplete-update-entry",
  ]);
  const noDirectory = await repository({
    dependabotYaml:
      "version: 2\nupdates:\n  - package-ecosystem: npm\n    schedule:\n      interval: weekly\n",
  });
  assert.deepEqual(rules(await auditRepository({ root: noDirectory })), [
    "updates[0]:incomplete-update-entry",
  ]);
});

test("a waiver outside the reason's scope fails closed", async () => {
  const single = exception("npm:/", {
    reason: "single-tool-ecosystem",
    justification: "x",
    waives: ["cooldown"],
  });
  await rejectsConfiguration(auditEntries(CONFORMANT, single));
  const tracks = exception("npm:/", {
    reason: "tracks-upstream-release",
    justification: "x",
    waives: ["groups"],
  });
  await rejectsConfiguration(auditEntries(CONFORMANT, tracks));
});

test("duplicate JSON members in the config fail closed", () => {
  assert.throws(
    () => parseUniqueJson('{"schemaVersion":1,"schemaVersion":1}', "config at /tmp/c.json"),
    configurationError("duplicate"),
  );
});

test("every package update of the infrastructure repository waits for the AI review", async () => {
  const { autoMerge } = JSON.parse(await readFile(new URL("policy.json", import.meta.url), "utf8"));
  assert.deepEqual(
    autoMerge.reviewOnly
      .filter(({ repository }) => repository === "melodic-software/azure-iac")
      .map(({ ecosystem, directory, dependency }) => [ecosystem, directory, dependency]),
    [
      ["npm", "/src/lanes-token-broker", "*"],
      ["nuget", "/", "*"],
      ["dotnet-sdk", "/", "*"],
    ],
  );
});

test("the shipped policy records v3 trustTiers, expanded ecosystems, and updated reviewOnly", async () => {
  const policy = parseUniqueJson(
    await readFile(new URL("./policy.json", import.meta.url), "utf8"),
    "policy.json",
  );
  assert.equal(policy.schemaVersion, 3);
  assert.ok(
    policy.autoMerge.reviewOnly.some(
      (entry) =>
        entry.repository === "melodic-software/standards" &&
        entry.ecosystem === "npm" &&
        entry.dependency === "yaml" &&
        entry.directory === "/",
    ),
    "the fleet must require review for yaml throughout standards",
  );
  assert.deepEqual(policy.cooldownDays, { own: 0, patch: 7, minor: 7, major: 7 });
  assert.equal(policy.cooldownMinimumDays, 7, "the analyzer floor stays the patch class");
  assert.deepEqual(policy.fastTrack["github-actions"], ["anthropics/*"]);
  assert.deepEqual(policy.fastTrack.own, ["melodic-software/*"]);
  assert.deepEqual(Object.keys(policy.trustTiers), ["own", "platform", "ecosystem", "community"]);
  assert.equal(policy.trustTiers.own.cooldownDays, 0);
  assert.equal(policy.trustTiers.platform.cooldownDays, 0);
  assert.ok(!Object.hasOwn(policy.trustTiers.ecosystem, "cooldownDays"));
  assert.ok(!Object.hasOwn(policy.trustTiers.community, "cooldownDays"));
  assert.equal(policy.trustTiers.community.skipAiReview, false);
  const { own, ...others } = policy.trustTiers;
  assert.ok(own.autoMergeUpdates.includes("zero-minor"));
  for (const [name, tier] of Object.entries(others)) {
    assert.ok(!tier.autoMergeUpdates.includes("zero-minor"), `${name} reviews a minor below 1.0`);
    assert.equal(tier.nonMajorGate, "ai-review", `${name} waits for the AI review`);
  }
  assert.deepEqual(policy.trustTiers.platform.ecosystems["dotnet-sdk"], ["*"]);
  assert.ok(policy.trustTiers.platform.ecosystems.gomod.includes("github.com/Microsoft/*"));
  assert.ok(policy.trustTiers.platform.ecosystems.gomod.includes("github.com/microsoft/*"));
  assert.ok(policy.trustTiers.ecosystem.ecosystems.npm.includes("@axe-core/*"));
  assert.deepEqual(
    policy.trustTiers.ecosystem.ecosystems.pip,
    policy.trustTiers.ecosystem.ecosystems.uv,
    "ecosystem pip and uv trust-tier lists stay in lockstep",
  );
  for (const pkg of [
    "packaging",
    "typing-extensions",
    "attrs",
    "certifi",
    "charset-normalizer",
    "idna",
    "pluggy",
    "iniconfig",
    "pathspec",
    "referencing",
    "rpds-py",
    "jsonschema-specifications",
    "multidict",
    "yarl",
    "frozenlist",
    "propcache",
    "aiosignal",
    "aiohappyeyeballs",
    "markdown-it-py",
    "soupsieve",
    "greenlet",
  ]) {
    assert.ok(
      policy.trustTiers.ecosystem.ecosystems.pip.includes(pkg),
      `shipped ecosystem.pip must include ${pkg}`,
    );
  }
  for (const excluded of ["colorama", "mdurl"]) {
    assert.ok(
      !policy.trustTiers.ecosystem.ecosystems.pip.includes(excluded),
      `shipped ecosystem.pip must keep dormant ${excluded} in community`,
    );
  }
  assert.deepEqual(policy.autoMerge.ecosystems, [
    "github-actions",
    "npm",
    "pip",
    "uv",
    "nuget",
    "dotnet-sdk",
    "gomod",
    "docker",
  ]);
});

test("a v3 policy with trustTiers validates and audits clean", async () => {
  assert.deepEqual(await auditWithPolicy(minimalPolicy()), []);
});

function dailyActionsPolicy() {
  return {
    ...minimalPolicy(),
    scheduleIntervalByEcosystem: {
      "github-actions": { accepted: ["daily", "weekly"], reviewed: "2026-11-16", basis: "test" },
    },
  };
}

test("a github-actions entry may schedule daily or weekly when its ecosystem accepts both", async () => {
  for (const interval of ["daily", "weekly"]) {
    assert.deepEqual(
      await auditWithPolicy(dailyActionsPolicy(), actionsEntry(interval)),
      [],
      `github-actions ${interval} must pass`,
    );
  }
});

test("a github-actions interval outside its accepted list names the accepted values", async () => {
  const findings = await auditWithPolicy(dailyActionsPolicy(), actionsEntry("monthly"));
  assert.deepEqual(rules(findings), ["github-actions:/:schedule-not-standard"]);
  assert.equal(
    findings[0].message,
    'schedule.interval must be one of ["daily","weekly"] for github-actions, found "monthly"',
  );
});

test("an override that accepts one interval rejects the standard interval for that ecosystem", async () => {
  const policy = dailyActionsPolicy();
  policy.scheduleIntervalByEcosystem["github-actions"].accepted = ["daily"];
  assert.deepEqual(await auditWithPolicy(policy, actionsEntry("daily")), []);
  const findings = await auditWithPolicy(policy, actionsEntry("weekly"));
  assert.deepEqual(rules(findings), ["github-actions:/:schedule-not-standard"]);
  assert.equal(findings[0].message, 'schedule.interval must be "daily", found "weekly"');
});

test("an ecosystem with no interval override still accepts only the standard interval", async () => {
  const findings = await auditWithPolicy(
    dailyActionsPolicy(),
    CONFORMANT.replace("interval: weekly", "interval: daily"),
  );
  assert.deepEqual(rules(findings), ["npm:/:schedule-not-standard"]);
  assert.equal(findings[0].message, 'schedule.interval must be "weekly", found "daily"');
});

test("a policy with no interval overrides holds github-actions to the standard interval", async () => {
  assert.deepEqual(await auditWithPolicy(minimalPolicy(), actionsEntry("weekly")), []);
  const findings = await auditWithPolicy(minimalPolicy(), actionsEntry("daily"));
  assert.deepEqual(rules(findings), ["github-actions:/:schedule-not-standard"]);
  assert.equal(findings[0].message, 'schedule.interval must be "weekly", found "daily"');
});

test("a schedule waiver on an entry its accepted intervals already cover is drift", async () => {
  const findings = await auditWithPolicy(
    dailyActionsPolicy(),
    actionsEntry("daily"),
    exception("github-actions:/", {
      reason: "tracks-upstream-release",
      justification: "Daily is already accepted for this ecosystem.",
      waives: ["schedule"],
    }),
  );
  assert.deepEqual(rules(findings), ["github-actions:/:exception-inventory-drift"]);
});

test("a malformed interval override fails closed", async () => {
  const cases = [
    ["unknown interval", (override) => (override.accepted = ["hourly"])],
    ["empty accepted list", (override) => (override.accepted = [])],
    ["duplicate interval", (override) => (override.accepted = ["daily", "daily"])],
    ["missing basis", (override) => delete override.basis],
    ["unknown key", (override) => (override.extra = true)],
  ];
  for (const [name, mutate] of cases) {
    const policy = dailyActionsPolicy();
    mutate(policy.scheduleIntervalByEcosystem["github-actions"]);
    await rejectsConfiguration(auditWithPolicy(policy), `${name} must be rejected`);
  }
});

test("a malformed cooldown class or fast-track block fails closed", async () => {
  const cases = [
    ["missing cooldownDays", (policy) => delete policy.cooldownDays],
    ["missing fastTrack", (policy) => delete policy.fastTrack],
    ["negative own days", (policy) => (policy.cooldownDays.own = -1)],
    ["zero major days", (policy) => (policy.cooldownDays.major = 0)],
    ["unknown class", (policy) => (policy.cooldownDays.prerelease = 3)],
    [
      "action that is not a publisher glob",
      (policy) => (policy.fastTrack["github-actions"] = ["anthropics/claude-code-action"]),
    ],
    ["own that is not a publisher glob", (policy) => (policy.fastTrack.own = ["melodic-software"])],
    ["schema version 2", (policy) => (policy.schemaVersion = 2)],
    ["missing trustTiers", (policy) => delete policy.trustTiers],
    ["a tier wait that nothing reads", (policy) => (policy.trustTiers.ecosystem.cooldownDays = 7)],
    ["a community tier wait", (policy) => (policy.trustTiers.community.cooldownDays = 0)],
    ["missing community tier", (policy) => delete policy.trustTiers.community],
    ["invalid trustTier ecosystem", (policy) => (policy.trustTiers.own.ecosystems.cargo = ["*"])],
    [
      "invalid trustTier update kind",
      (policy) => (policy.trustTiers.own.autoMergeUpdates = ["premajor"]),
    ],
  ];
  for (const [name, mutate] of cases) {
    const policy = minimalPolicy();
    mutate(policy);
    await rejectsConfiguration(auditWithPolicy(policy), `${name} must be rejected`);
  }
});

test("an auto-merge publisher key that is not a whole publisher fails closed", async () => {
  const review = { tier: "auto", reviewed: "2026-10-08", basis: "test" };
  const policy = minimalPolicy();
  for (const publishers of [
    { "actions/checkout": review },
    { "actions/*": { ...review, tier: "unknown" } },
  ]) {
    policy.autoMerge.publishers = publishers;
    await assert.rejects(auditWithPolicy(policy), configurationError("publishers"));
  }
  policy.autoMerge.publishers = { "actions/*": review };
  assert.deepEqual(await auditWithPolicy(policy), []);
});

test("a review-only dependency entry needs its scope and the control it cites", async () => {
  const entry = {
    repository: "melodic-software/standards",
    ecosystem: "npm",
    directory: "/distribution",
    dependency: "yaml",
    reviewed: "2026-10-16",
    basis: "test",
    control: "distribution/THREAT-MODEL.md#npm-supply-chain-production-engine",
  };
  const policy = minimalPolicy();
  policy.autoMerge.reviewOnly = [entry];
  assert.deepEqual(await auditWithPolicy(policy), []);
  const { control: _control, ...withoutControl } = entry;
  for (const reviewOnly of [
    [withoutControl],
    [{ ...entry, directory: "distribution" }],
    undefined,
  ]) {
    policy.autoMerge.reviewOnly = reviewOnly;
    await rejectsConfiguration(auditWithPolicy(policy));
  }
});

test("a review-only entry of the audited repository needs an updates entry for its directory", async () => {
  const listed = (directory, overrides = {}) => ({
    repository: "melodic-software/sample",
    ecosystem: "npm",
    directory,
    dependency: "yaml",
    reviewed: "2026-12-24",
    basis: "test",
    control: "test",
    ...overrides,
  });
  const root = await repository({
    dependabotYaml: dependabot(
      CONFORMANT + CONFORMANT.replace("directory: /", "directories: [/tools, /packages/*]"),
    ),
  });
  const policyPath = path.join(root, "policy.json");
  const audit = async (reviewOnly) => {
    const policy = minimalPolicy();
    policy.autoMerge.reviewOnly = reviewOnly;
    await writeFile(policyPath, JSON.stringify(policy));
    return auditRepository({ root, policyPath, repository: "melodic-software/sample" });
  };
  assert.deepEqual(
    await audit([
      listed("/"),
      listed("/packages/a"),
      listed("/gone", { repository: "melodic-software/other" }),
    ]),
    [],
  );
  assert.deepEqual(rules(await audit([listed("/gone"), listed("/", { ecosystem: "pip" })])), [
    "npm:/gone:review-only-directory-unused",
    "pip:/:review-only-directory-unused",
  ]);
});

test("github-actions contract enforces required labels, canonical cooldown.exclude, and tiered groups", async () => {
  assert.deepEqual(await auditEntries(ACTIONS_ENTRY), []);

  const missingLabels = ACTIONS_ENTRY.replace('    labels: ["dependencies"]\n', "");
  assert.deepEqual(rules(await auditEntries(missingLabels)), [
    "github-actions:/:github-actions-labels-missing",
  ]);

  const missingExclude = ACTIONS_ENTRY.replace(/ {6}exclude:\n(?: {8}- .*\n)+/u, "");
  const missingExcludeFindings = await auditEntries(missingExclude);
  assert.deepEqual(rules(missingExcludeFindings), [
    "github-actions:/:github-actions-cooldown-exclude-incomplete",
  ]);
  assert.match(missingExcludeFindings[0].message, /actions\/\*/u);

  const partialExclude = ACTIONS_ENTRY.replace(
    / {6}exclude:\n(?: {8}- .*\n)+/u,
    '      exclude:\n        - "actions/*"\n        - "github/*"\n        - "dependabot/*"\n        - "anthropics/*"\n',
  );
  const partialFindings = await auditEntries(partialExclude);
  assert.deepEqual(rules(partialFindings), [
    "github-actions:/:github-actions-cooldown-exclude-incomplete",
  ]);
  assert.match(partialFindings[0].message, /melodic-software\/\*/u);
  assert.match(partialFindings[0].message, /microsoft\/\*/u);

  const missingEcosystemGroup = ACTIONS_ENTRY.replace(/ {6}ecosystem-actions:\n(?: {8}.*\n)+/u, "");
  const groupFindings = await auditEntries(missingEcosystemGroup);
  assert.deepEqual(rules(groupFindings), ["github-actions:/:github-actions-groups-incomplete"]);
  assert.match(groupFindings[0].message, /astral-sh\/\*/u);

  const catchAllFirst = `  - package-ecosystem: github-actions
    directory: /
    labels: ["dependencies"]
    open-pull-requests-limit: 5
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
      exclude:
        - "melodic-software/*"
        - "actions/*"
        - "github/*"
        - "dependabot/*"
        - "microsoft/*"
        - "azure/*"
        - "anthropics/*"
        - "google/*"
        - "google-github-actions/*"
        - "openai/*"
    groups:
      github-actions:
        patterns:
          - "*"
      platform-actions:
        patterns:
          - "actions/*"
          - "github/*"
          - "dependabot/*"
          - "microsoft/*"
          - "azure/*"
          - "anthropics/*"
          - "google/*"
          - "google-github-actions/*"
          - "openai/*"
        update-types: [minor, patch]
      ecosystem-actions:
        patterns:
          - "astral-sh/*"
          - "docker/*"
          - "pulumi/*"
          - "tailscale/*"
        update-types: [minor, patch]
`;
  assert.deepEqual(rules(await auditEntries(catchAllFirst)), [
    "github-actions:/:github-actions-groups-incomplete",
  ]);

  const excludedPlatformVendor = ACTIONS_ENTRY.replace(
    "      platform-actions:\n        patterns:\n",
    '      platform-actions:\n        exclude-patterns:\n          - "actions/*"\n        patterns:\n',
  );
  const excludedPlatformFindings = await auditEntries(excludedPlatformVendor);
  assert.deepEqual(rules(excludedPlatformFindings), [
    "github-actions:/:github-actions-groups-incomplete",
  ]);
  assert.match(excludedPlatformFindings[0].message, /actions\/\*/u);

  const excludedCatchAll = ACTIONS_ENTRY.replace(
    '      github-actions:\n        patterns:\n          - "*"\n',
    '      github-actions:\n        patterns:\n          - "*"\n        exclude-patterns:\n          - "third-party/*"\n',
  );
  assert.deepEqual(rules(await auditEntries(excludedCatchAll)), [
    "github-actions:/:github-actions-groups-incomplete",
  ]);

  const waivedExclude = exception("github-actions:/", {
    reason: "tracks-upstream-release",
    justification: "Waived cooldown contract for fixture test.",
    waives: ["cooldown"],
  });
  assert.deepEqual(await auditEntries(missingExclude, waivedExclude), []);

  const waivedGroups = exception("github-actions:/", {
    reason: "single-tool-ecosystem",
    justification: "Waived groups contract for fixture test.",
    waives: ["groups"],
  });
  assert.deepEqual(await auditEntries(missingEcosystemGroup, waivedGroups), []);
});
