import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  auditRepository,
  ConfigurationError,
  parseArguments,
  parseUniqueJson,
} from "./runner-policy.mjs";
import { isMeteredVisibility } from "./slices/constants.mjs";
import {
  BASE_POLICY,
  createTestHarness,
  FLEET_LABEL,
  FLEET_WORKFLOW,
  HOSTED_WORKFLOW,
} from "./test-helpers.mjs";

const { audit, repository, temporaryRoots } = createTestHarness(test);

test("duplicate JSON object members fail closed with their policy or schema path", () => {
  for (const [location, source] of [
    ["central policy at /tmp/policy.json", '{"schemaVersion":1,"schemaVersion":1}'],
    ["repository policy at /tmp/repository.json", '{"exceptions":{"job":{},"job":{}}}'],
    ["policy schema at /tmp/policy.schema.json", '{"properties":{"a":{},"a":{}}}'],
    [
      "repository policy schema at /tmp/repository-policy.schema.json",
      '{"$defs":{"exception":{"type":"object","type":"array"}}}',
    ],
  ]) {
    assert.throws(
      () => parseUniqueJson(source, location),
      (error) =>
        error instanceof ConfigurationError &&
        error.message.includes(location) &&
        error.message.includes("duplicate"),
    );
  }
});

test("command-line parsing preserves defaults and follows strict Node syntax", () => {
  const environment = {
    CI_REPOSITORY_VISIBILITY: "private",
    GITHUB_REPOSITORY: "owner/repository",
  };
  assert.deepEqual(parseArguments(["--"], environment), {
    root: process.cwd(),
    configPath: ".github/runner-policy.json",
    policyPath: fileURLToPath(new URL("./policy.json", import.meta.url)),
    repositoryVisibility: "private",
    githubRepository: "owner/repository",
    json: false,
  });
  assert.deepEqual(
    parseArguments(
      [
        "--json",
        "--root=repo",
        "--config=config.json",
        "--policy=policy.json",
        "--repository-visibility=public",
      ],
      environment,
    ),
    {
      root: "repo",
      configPath: "config.json",
      policyPath: "policy.json",
      repositoryVisibility: "public",
      githubRepository: "owner/repository",
      json: true,
    },
  );
  assert.equal(parseArguments(["--root=-repo"], environment).root, "-repo");

  for (const [argv, pattern] of [
    [["--unknown"], /Unknown option/u],
    [["--root", "-repo"], /ambiguous/u],
    [["repo"], /Unexpected argument/u],
  ]) {
    assert.throws(
      () => parseArguments(argv, environment),
      (error) => error instanceof ConfigurationError && pattern.test(error.message),
    );
  }
});

test("public repository with explicit hosted image passes", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  assert.deepEqual(await audit(root), []);
});

test("GitHub visibility evidence must agree with governed inventory", async () => {
  const root = await repository({
    visibility: "private",
    selfHostedCi: false,
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(
    () => audit(root, { repositoryVisibility: "public" }),
    /visibility evidence is public/,
  );
  await assert.rejects(
    () => audit(root, { repositoryVisibility: "internal" }),
    /visibility evidence is internal/,
  );

  const internalRoot = await repository({
    visibility: "internal",
    selfHostedCi: true,
    workflows: { "ci.yml": FLEET_WORKFLOW },
  });
  assert.deepEqual(await audit(internalRoot, { repositoryVisibility: "internal" }), []);
  await assert.rejects(
    () => audit(internalRoot, { repositoryVisibility: "private" }),
    /visibility evidence is private/,
  );
  await assert.rejects(
    () => audit(internalRoot, { repositoryVisibility: "public" }),
    /visibility evidence is public/,
  );
});

test("public repositories cannot enable selfHostedCi in schema, while internal repositories may", async () => {
  const publicSelfHosted = await repository({
    visibility: "public",
    selfHostedCi: true,
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(
    () => audit(publicSelfHosted, { repositoryVisibility: "public" }),
    ConfigurationError,
  );
});

test("isMeteredVisibility treats private and internal as metered and public as free", () => {
  assert.equal(isMeteredVisibility("public"), false);
  assert.equal(isMeteredVisibility("private"), true);
  assert.equal(isMeteredVisibility("internal"), true);
});

test("CLI accepts --repository-visibility=internal for fleet routing and blocks macOS runners", async () => {
  const cliPath = fileURLToPath(new URL("./runner-policy.mjs", import.meta.url));
  const fleetRoot = await repository({
    visibility: "internal",
    selfHostedCi: true,
    workflows: { "ci.yml": FLEET_WORKFLOW },
  });
  const okRun = spawnSync(
    process.execPath,
    [
      cliPath,
      "--root",
      fleetRoot,
      "--policy",
      path.join(fleetRoot, "runner-policy-policy.json"),
      "--repository-visibility=internal",
    ],
    { encoding: "utf8" },
  );
  assert.equal(okRun.status, 0, okRun.stderr || okRun.stdout);

  const macosRoot = await repository({
    visibility: "internal",
    selfHostedCi: true,
    workflows: { "ci.yml": "jobs:\n  macos:\n    runs-on: macos-26\n    steps: []\n" },
  });
  const macosRun = spawnSync(
    process.execPath,
    [
      cliPath,
      "--root",
      macosRoot,
      "--policy",
      path.join(macosRoot, "runner-policy-policy.json"),
      "--repository-visibility=internal",
      "--json",
    ],
    { encoding: "utf8" },
  );
  assert.equal(macosRun.status, 1, macosRun.stderr || macosRun.stdout);
  const payload = JSON.parse(macosRun.stdout);
  assert.deepEqual(
    payload.findings.map(({ rule }) => rule),
    ["hosted-exception-required", "private-macos-runner"],
  );
});

test("production policy stays green under visibility evidence", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "runner-policy-production-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility: "public",
        selfHostedCi: false,
        exceptions: {},
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(path.join(root, "policy.json"), `${JSON.stringify(BASE_POLICY, null, 2)}\n`);
  await writeFile(path.join(root, ".github", "workflows", "ci.yml"), HOSTED_WORKFLOW);
  assert.deepEqual(
    await auditRepository({
      root,
      policyPath: path.join(root, "policy.json"),
      repositoryVisibility: "public",
    }),
    [],
  );
});

test("public repository cannot target a raw self-hosted label", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": "jobs:\n  test:\n    runs-on: [self-hosted, linux]\n    steps: []\n" },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["raw-self-hosted-label"],
  );
});

for (const managedLabel of [
  FLEET_LABEL,
  "melodic-build-ubuntu-24.04-x64",
  "kyle-ubuntu-24.04-x64",
  "kyle-build-ubuntu-24.04-x64",
]) {
  test(`managed runner namespace ${managedLabel} is refused on a public repository`, async () => {
    const root = await repository({
      visibility: "public",
      selfHostedCi: false,
      workflows: {
        "ci.yml": `jobs:\n  test:\n    runs-on: ${managedLabel}\n    steps: []\n`,
      },
    });
    const expected = new Set(BASE_POLICY.approvedManagedRunnerLabels).has(managedLabel)
      ? ["public-self-hosted-routing", "raw-self-hosted-label"]
      : ["raw-self-hosted-label"];
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      expected,
    );
  });
}

test("moving ubuntu-latest alias is forbidden", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": "jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps: []\n" },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["explicit-hosted-runner"],
  );
});

test("an allowlisted managed fallback routes without a raw-self-hosted-label finding", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a managed fallback outside the allowlist stays a raw self-hosted pin", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all\njobs:\n  test:\n    runs-on: kyle-ubuntu-24.04-x64\n    steps: []\n`,
    },
  });
  const rules = (await audit(root)).map(({ rule }) => rule).sort();
  assert.deepEqual(rules, ["hosted-exception-required", "raw-self-hosted-label"]);
});
