import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, test } from "node:test";

import {
  breaksBelowOne,
  calculateUpdateType,
  classifyUpdateKind,
  DEPENDABOT_ID,
  DEPENDABOT_LOGIN,
  fileInDirectory,
  findMetadataMismatch,
  globToRegExp,
  isVerifiedDependabotCommit,
  MANIFEST_PATTERNS,
  matchesReviewOnlyEntry,
  normalizePolicyEcosystem,
  normalizeRepoPath,
  PACKAGE_ECOSYSTEMS,
  POLICY_ECOSYSTEM_BY_METADATA,
  parseDependabotCommitMetadata,
  resolveDependencyTier,
  TRUST_TIER_ORDER,
  validateTrustTiers,
  WEB_FLOW_ID,
} from "./dependabot-policy-core.mjs";

const POLICY_PATH = path.join(import.meta.dirname, "policy.json");
const REAL_POLICY = JSON.parse(readFileSync(POLICY_PATH, "utf8"));

describe("dependabot-policy-core", () => {
  test("Bug 1: matchesReviewOnlyEntry enforces all 4 scope fields (repository, ecosystem, directory, dependency)", () => {
    const entry = {
      repository: "melodic-software/standards",
      ecosystem: "npm",
      directory: "/distribution",
      dependency: "yaml",
    };

    assert.equal(
      matchesReviewOnlyEntry(entry, {
        repository: "MELODIC-SOFTWARE/STANDARDS",
        ecosystem: "npm_and_yarn",
        dependency: "yaml",
        filePaths: ["distribution/package-lock.json"],
      }),
      true,
    );
    assert.equal(
      matchesReviewOnlyEntry(entry, {
        repository: "melodic-software/standards",
        ecosystem: "pip",
        dependency: "yaml",
        filePaths: ["distribution/requirements.txt"],
      }),
      false,
    );
    assert.equal(
      matchesReviewOnlyEntry(entry, {
        repository: "melodic-software/standards",
        ecosystem: "npm",
        dependency: "yaml",
        filePaths: ["package-lock.json"],
      }),
      false,
    );
    assert.equal(
      matchesReviewOnlyEntry(entry, {
        repository: "melodic-software/standards",
        ecosystem: "npm",
        dependency: "YAML",
        filePaths: ["distribution/package-lock.json"],
      }),
      true,
    );
    assert.equal(
      matchesReviewOnlyEntry(
        {
          repository: "melodic-software/standards",
          ecosystem: "github-actions",
          directory: "/",
          dependency: "Actions/Checkout",
        },
        {
          repository: "melodic-software/standards",
          ecosystem: "github_actions",
          dependency: "actions/checkout",
          filePaths: [".github/workflows/ci.yml"],
        },
      ),
      true,
    );
    assert.equal(
      matchesReviewOnlyEntry(entry, {
        repository: "melodic-software/standards",
        ecosystem: "npm",
        dependency: "yaml",
        filePaths: [],
      }),
      true,
    );
  });

  test("Bug 2: classifyUpdateKind handles 0.x semver transitions accurately", () => {
    assert.equal(
      classifyUpdateKind({
        prevVersion: "0.2.1",
        newVersion: "0.2.2",
        updateType: "version-update:semver-minor",
      }),
      "zero-minor",
    );
    assert.equal(
      classifyUpdateKind({
        prevVersion: "0.2.1",
        newVersion: "0.2.2",
        updateType: "version-update:semver-patch",
      }),
      "patch",
    );
    assert.equal(
      classifyUpdateKind({
        prevVersion: "0.2.1",
        newVersion: "0.3.0",
        updateType: "version-update:semver-minor",
      }),
      "zero-minor",
    );
    assert.equal(
      classifyUpdateKind({
        prevVersion: "0.9.0",
        newVersion: "1.0.0",
        updateType: "",
      }),
      "major",
    );
    for (const badType of ["", undefined, "version-update:unknown"]) {
      assert.equal(
        classifyUpdateKind({
          prevVersion: "0.3.0",
          newVersion: "0.3.1",
          updateType: badType,
        }),
        "",
      );
    }
    assert.equal(
      classifyUpdateKind({
        prevVersion: "1.2.0",
        newVersion: "1.3.0",
        updateType: "version-update:semver-minor",
      }),
      "minor",
    );
    assert.equal(
      classifyUpdateKind({
        prevVersion: "1.2.0",
        newVersion: "2.0.0",
        updateType: "version-update:semver-major",
      }),
      "major",
    );
    assert.equal(
      classifyUpdateKind({
        prevVersion: "",
        newVersion: "0.3.0",
        updateType: "version-update:semver-minor",
      }),
      "",
    );
    assert.equal(
      classifyUpdateKind({
        prevVersion: "unparsable",
        newVersion: "0.3.0",
        updateType: "version-update:semver-minor",
      }),
      "zero-minor",
    );
    assert.equal(breaksBelowOne({ prevVersion: "0.2.0", newVersion: "0.3.0" }, false), true);
    assert.equal(breaksBelowOne({ prevVersion: "0.2.0", newVersion: "0.3.0" }, true), false);
    assert.equal(breaksBelowOne({ prevVersion: "0.9.0", newVersion: "1.0.0" }, true), true);
    assert.equal(breaksBelowOne({ prevVersion: "", newVersion: "0.3.0" }, false), true);
  });

  test("Bug 3: parseDependabotCommitMetadata handles NuGet Bumps?, CRLF, SHA bumps, semver validation, and ecosystem normalization", () => {
    const nugetGroup = [
      "build: Bump Example.Api and Example.Yaml",
      "",
      "Bumps Example.Api from 3.1.0 to 3.1.1",
      "Bumps Example.Yaml from 18.1.0 to 18.1.1",
      "---",
      "updated-dependencies:",
      "- dependency-name: Example.Api",
      "  dependency-version: 3.1.1",
      "  dependency-type: direct:production",
      "  update-type: version-update:semver-patch",
      "- dependency-name: Example.Yaml",
      "  dependency-version: 18.1.1",
      "  dependency-type: direct:production",
      "  update-type: version-update:semver-patch",
      "...",
    ].join("\r\n");

    const nugetUpdates = parseDependabotCommitMetadata(nugetGroup, "dependabot/nuget/group-123");
    assert.deepEqual(nugetUpdates, [
      {
        dependencyName: "Example.Api",
        updateType: "version-update:semver-patch",
        packageEcosystem: "nuget",
        prevVersion: "3.1.0",
        newVersion: "3.1.1",
      },
      {
        dependencyName: "Example.Yaml",
        updateType: "version-update:semver-patch",
        packageEcosystem: "nuget",
        prevVersion: "18.1.0",
        newVersion: "18.1.1",
      },
    ]);

    const disagree = nugetGroup.replace(
      "Bumps Example.Yaml",
      "Bumps Example.Api from 1.0.0 to 3.1.1\r\nBumps Example.Yaml",
    );
    assert.equal(parseDependabotCommitMetadata(disagree, "dependabot/nuget/g")[0].prevVersion, "");

    const disagreeWithPeriods = [
      "Bumps Example.Api from 3.1.0 to 3.1.1.",
      "Bumps Example.Api from 1.0.0 to 3.1.1.",
      "---",
      "updated-dependencies:",
      "- dependency-name: Example.Api",
      "  dependency-version: 3.1.1",
      "  update-type: version-update:semver-patch",
      "...",
    ].join("\n");
    assert.equal(
      parseDependabotCommitMetadata(disagreeWithPeriods, "dependabot/nuget/g")[0].prevVersion,
      "",
    );

    const otherPkgOnly = [
      "Bumps Other.Pkg from 1.0.0 to 1.0.1.",
      "---",
      "updated-dependencies:",
      "- dependency-name: Example.Api",
      "  dependency-version: 3.1.1",
      "  update-type: version-update:semver-patch",
      "...",
    ].join("\n");
    assert.equal(
      parseDependabotCommitMetadata(otherPkgOnly, "dependabot/nuget/g")[0].prevVersion,
      "",
    );

    const markdownSingle = [
      "Bumps [actions/checkout](https://github.com/actions/checkout) from 4.1.0 to 4.2.0.",
      "---",
      "updated-dependencies:",
      "- dependency-name: actions/checkout",
      "  dependency-version: 4.2.0",
      "  update-type: version-update:semver-minor",
      "...",
    ].join("\n");
    assert.equal(
      parseDependabotCommitMetadata(markdownSingle, "dependabot/github_actions/actions-checkout")[0]
        .prevVersion,
      "4.1.0",
    );

    const shaCommit = [
      "Bumps actions/checkout from 1111111111111111111111111111111111111111 to 2222222222222222222222222222222222222222.",
      "---",
      "updated-dependencies:",
      "- dependency-name: actions/checkout",
      "  dependency-type: direct:production",
      "  update-type: version-update:semver-patch",
      "...",
    ].join("\n");
    const shaUpdates = parseDependabotCommitMetadata(
      shaCommit,
      "dependabot/github_actions/actions-checkout",
    );
    assert.equal(shaUpdates[0].packageEcosystem, "github-actions");
    assert.equal(shaUpdates[0].prevVersion, "1111111111111111111111111111111111111111");
    assert.equal(shaUpdates[0].newVersion, "2222222222222222222222222222222222222222");

    assert.equal(calculateUpdateType("not-a-ver", "1.2.3"), "");
    assert.equal(calculateUpdateType("1.2.3", "1.2.4"), "version-update:semver-patch");
    assert.equal(calculateUpdateType("v1.2.3", "v1.3.0"), "version-update:semver-minor");
    assert.equal(calculateUpdateType("1.2.3", "2.0.0"), "version-update:semver-major");
  });

  test("Bug 4: findMetadataMismatch matches Updated [pkg](url) and optional trailing periods on Updates lines", () => {
    const updates = [
      { dependencyName: "Example.Api", prevVersion: "3.1.0", newVersion: "3.1.1" },
      { dependencyName: "Example.Yaml", prevVersion: "18.1.0", newVersion: "18.1.1" },
    ];
    const body =
      "Updated [Example.Api](https://example.test/api) from 3.1.0 to 3.1.1.\n" +
      "Updates `Example.Yaml` from 18.1.0 to 18.1.1.\n";

    assert.equal(findMetadataMismatch({ title: "build: group", body }, updates), null);
    assert.deepEqual(
      findMetadataMismatch(
        { title: "build: group", body: "Updates `Example.Api` from 3.1.0 to 3.1.1." },
        updates,
      ),
      { kind: "unclaimed", entry: "Example.Yaml from 18.1.0 to 18.1.1" },
    );
    assert.deepEqual(
      findMetadataMismatch(
        { title: "build: group", body: `${body}Updates \`Extra\` from 1.0.0 to 1.0.1.\n` },
        updates,
      ),
      { kind: "extra-claim", entry: "Extra from 1.0.0 to 1.0.1" },
    );
    assert.deepEqual(
      findMetadataMismatch({ title: "build: group", body }, [
        { dependencyName: "NoVer", prevVersion: "", newVersion: "1.0.0" },
      ]),
      { kind: "missing-versions", dependencyName: "NoVer" },
    );
  });

  test("Bug 5: globToRegExp and resolveDependencyTier match case-insensitively", () => {
    assert.equal(globToRegExp("Microsoft.*").test("microsoft.extensions.logging"), true);
    assert.equal(
      resolveDependencyTier(REAL_POLICY.trustTiers, "nuget", "microsoft.extensions.logging"),
      "platform",
    );
    assert.equal(
      resolveDependencyTier(REAL_POLICY.trustTiers, "github_actions", "Actions/Checkout"),
      "platform",
    );
    assert.equal(
      resolveDependencyTier(REAL_POLICY.trustTiers, "npm_and_yarn", "@Melodic-Software/Core"),
      "own",
    );
    assert.equal(resolveDependencyTier(REAL_POLICY.trustTiers, "npm", "left-pad"), "community");
  });

  test("Bug 6: validateTrustTiers validates real policy.json and checks both majorGate/nonMajorGate and skipAiReview", () => {
    assert.equal(validateTrustTiers(REAL_POLICY.trustTiers), true);

    const missingSkip = structuredClone(REAL_POLICY.trustTiers);
    delete missingSkip.own.skipAiReview;
    assert.equal(validateTrustTiers(missingSkip), false);

    const missingMajorGate = structuredClone(REAL_POLICY.trustTiers);
    delete missingMajorGate.platform.majorGate;
    assert.equal(validateTrustTiers(missingMajorGate), false);

    const missingCommunityNonMajor = structuredClone(REAL_POLICY.trustTiers);
    delete missingCommunityNonMajor.community.nonMajorGate;
    assert.equal(validateTrustTiers(missingCommunityNonMajor), false);
  });

  test("Bug 7: MANIFEST_PATTERNS covers unified manifest sets across all ecosystems", () => {
    assert.equal(MANIFEST_PATTERNS.npm.test("packages/app/yarn.lock"), true);
    assert.equal(MANIFEST_PATTERNS.npm.test("pnpm-lock.yaml"), true);
    assert.equal(MANIFEST_PATTERNS.npm.test("npm-shrinkwrap.json"), true);
    assert.equal(MANIFEST_PATTERNS.pip.test("services/api/poetry.lock"), true);
    assert.equal(MANIFEST_PATTERNS.pip.test("setup.cfg"), true);
    assert.equal(MANIFEST_PATTERNS.pip.test("Pipfile.lock"), true);
    assert.equal(MANIFEST_PATTERNS.nuget.test(".config/dotnet-tools.json"), true);
    assert.equal(MANIFEST_PATTERNS.nuget.test("packages.config"), true);
    assert.equal(MANIFEST_PATTERNS.nuget.test("global.json"), true);
    assert.equal(MANIFEST_PATTERNS.docker.test("docker/app.Dockerfile"), true);
    assert.equal(MANIFEST_PATTERNS.docker.test("Dockerfile.prod"), true);
    assert.equal(MANIFEST_PATTERNS["github-actions"].test(".github/workflows/actions.lock"), true);
    assert.equal(MANIFEST_PATTERNS.npm.test("src/index.js"), false);
  });

  test("isVerifiedDependabotCommit supports both REST and flattened commit shapes", () => {
    assert.equal(
      isVerifiedDependabotCommit({
        author: { id: DEPENDABOT_ID },
        committer: { id: WEB_FLOW_ID },
        commit: { verification: { verified: true, reason: "valid" } },
      }),
      true,
    );
    assert.equal(
      isVerifiedDependabotCommit({
        authorId: DEPENDABOT_ID,
        committerId: WEB_FLOW_ID,
        verified: true,
        verificationReason: "valid",
      }),
      true,
    );
    assert.equal(
      isVerifiedDependabotCommit({
        authorId: DEPENDABOT_ID,
        committerId: WEB_FLOW_ID,
        verified: false,
        verificationReason: "unsigned",
      }),
      false,
    );
    assert.equal(DEPENDABOT_LOGIN, "dependabot[bot]");
    assert.deepEqual([...TRUST_TIER_ORDER], ["own", "platform", "ecosystem"]);
    assert.equal(PACKAGE_ECOSYSTEMS.has(normalizePolicyEcosystem("npm_and_yarn")), true);
    assert.equal(POLICY_ECOSYSTEM_BY_METADATA.go_modules, "gomod");
    assert.equal(normalizeRepoPath("./a\\b/c.json"), "a/b/c.json");
    assert.equal(fileInDirectory("distribution/package.json", "/distribution"), true);
    assert.equal(fileInDirectory("package.json", "/"), true);
  });

  test("is synchronously loadable via CommonJS require() on Node 24", () => {
    const require = createRequire(import.meta.url);
    const mod = require("./dependabot-policy-core.mjs");
    assert.equal(mod.DEPENDABOT_ID, DEPENDABOT_ID);
    assert.equal(typeof mod.parseDependabotCommitMetadata, "function");
  });
});
