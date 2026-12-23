import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  auditRepository,
  ConfigurationError,
  parseArguments,
  parseUniqueJson,
} from "./runner-policy.mjs";
import { createTestHarness, HOSTED_WORKFLOW } from "./test-helpers.mjs";

const { consumer } = createTestHarness(test);

test("duplicate JSON object members fail closed with their policy or schema path", () => {
  for (const [location, source] of [
    ["central policy at /tmp/policy.json", '{"schemaVersion":1,"schemaVersion":1}'],
    ["policy schema at /tmp/policy.schema.json", '{"properties":{"a":{},"a":{}}}'],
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
  assert.deepEqual(parseArguments(["--"]), {
    root: process.cwd(),
    policyPath: fileURLToPath(new URL("./policy.json", import.meta.url)),
    json: false,
  });
  assert.deepEqual(
    parseArguments([
      "--json",
      "--root=repo",
      "--policy=policy.json",
      "--repository-visibility=public",
    ]),
    { root: "repo", policyPath: "policy.json", json: true },
  );
  assert.equal(parseArguments(["--root=-repo"]).root, "-repo");

  for (const [argv, pattern] of [
    [["--unknown"], /Unknown option/u],
    [["--root", "-repo"], /ambiguous/u],
    [["repo"], /Unexpected argument/u],
  ]) {
    assert.throws(
      () => parseArguments(argv),
      (error) => error instanceof ConfigurationError && pattern.test(error.message),
    );
  }
});

test("the command reports findings as JSON and in its exit code", async () => {
  const cliPath = fileURLToPath(new URL("./runner-policy.mjs", import.meta.url));
  const run = (root, ...options) =>
    spawnSync(process.execPath, [cliPath, "--root", root, ...options], { encoding: "utf8" });

  const clean = await consumer({ "ci.yml": HOSTED_WORKFLOW });
  const { status, stdout } = run(clean);
  assert.deepEqual([status, stdout], [0, "Runner policy passed.\n"]);

  const refused = await consumer({
    "ci.yml": "jobs:\n  call:\n    uses: other/repository/.github/workflows/x.yml@main\n",
  });
  const result = run(refused, "--json");
  assert.equal(result.status, 1, result.stderr);
  const { findings, ok } = JSON.parse(result.stdout);
  assert.equal(ok, false);
  assert.deepEqual(
    findings.map(({ file, job, rule }) => [file, job, rule]),
    [[".github/workflows/ci.yml", "call", "runner-target-contract"]],
  );

  assert.equal(run(clean, "--policy=missing.json").status, 2);
});

test("auditRepository admits ubuntu-slim role fallbacks and approved failover labels while enforcing action contracts", async () => {
  const tiers = JSON.parse(
    await readFile(new URL("../runner-tiers/runner-tiers.json", import.meta.url), "utf8"),
  );
  const failoverLabels = [
    ...new Set([
      ...tiers.tiers.flatMap((tier) => Object.values(tier.roleTargets)),
      "blacksmith-2vcpu-ubuntu-2404",
      "blacksmith-2vcpu-ubuntu-2404-arm",
      "ubicloud-standard-2",
      "aca-ubuntu-24.04-x64",
    ]),
  ];
  const lightRoleExpr = `\${{ vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim' }}`;
  const hostedLightRoleExpr = `\${{ vars.RUNNER_ROLE_HOSTED_LIGHT || 'ubuntu-slim' }}`;
  const jobs = [
    `  light-role:\n    runs-on: ${lightRoleExpr}\n    steps:\n      - uses: melodic-software/ci-workflows/.github/actions/typos@main`,
    `  hosted-light-role:\n    runs-on: ${hostedLightRoleExpr}\n    steps:\n      - uses: melodic-software/ci-workflows/.github/actions/shellcheck@main`,
    ...failoverLabels.map(
      (label, index) => `  failover-${index}:\n    runs-on: ${label}\n    steps: []`,
    ),
  ].join("\n");
  const cleanRoot = await consumer({ "ci.yml": `jobs:\n${jobs}\n` });
  assert.deepEqual(await auditRepository({ root: cleanRoot }), []);

  const unapprovedActionRoot = await consumer({
    "ci.yml": [
      "jobs:",
      "  light-role:",
      `    runs-on: ${lightRoleExpr}`,
      "    steps:",
      "      - uses: melodic-software/ci-workflows/.github/actions/unlisted-action@main",
      "",
    ].join("\n"),
  });
  const findings = await auditRepository({ root: unapprovedActionRoot });
  assert.deepEqual(
    findings.map(({ job, rule }) => [job, rule]),
    [["light-role", "action-contract"]],
  );
});
