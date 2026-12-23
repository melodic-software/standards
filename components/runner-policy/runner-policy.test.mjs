import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ConfigurationError, parseArguments, parseUniqueJson } from "./runner-policy.mjs";
import { createTestHarness, HOSTED_WORKFLOW } from "./test-helpers.mjs";

const { consumer } = createTestHarness(test);

test("duplicate JSON object members fail closed with their policy or schema path", () => {
  for (const [location, source] of [
    ["central policy at /tmp/policy.json", '{"schemaVersion":1,"schemaVersion":1}'],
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
