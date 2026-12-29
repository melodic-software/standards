import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { loadFixtureVocabulary } from "./fixture-vocabulary.mjs";
import { lintRepository, parseSlotName, titleCaseName } from "./naming-lint.mjs";

const vocabulary = await loadFixtureVocabulary();
const tempDirs = [];

test.after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempRepo(workflows) {
  const root = await mkdtemp(path.join(tmpdir(), "naming-lint-partition-"));
  tempDirs.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  for (const [file, content] of Object.entries(workflows)) {
    await writeFile(path.join(root, ".github", "workflows", file), content);
  }
  return root;
}

test("post-merge-warm-caches passes naming-lint with warm verb and post-merge warm-caches function", async () => {
  assert.ok(vocabulary.verbs.includes("warm"), "warm verb must be registered");
  assert.deepEqual(parseSlotName("post-merge-warm-caches", vocabulary), {
    lifecyclePhase: "post-merge",
    function: "warm-caches",
    modifier: undefined,
  });
  const root = await makeTempRepo({
    "post-merge-warm-caches.yml": `name: ${titleCaseName("post-merge-warm-caches", vocabulary.displayWords)}
on: push
permissions: {}
jobs:
  warm-caches:
    name: Warm Caches
    runs-on: ubuntu-24.04
    steps:
      - name: Warm tool caches
        run: "true"
`,
  });
  assert.deepEqual(await lintRepository({ root, vocabulary, mode: "enforcing" }), []);
});

test("test-matrix-partition flags overloaded leg/shard and invalid slugs on test jobs at partitionNamingLevel", async () => {
  assert.equal(vocabulary.partitionNamingLevel, "error");
  const root = await makeTempRepo({
    "pr-require-checks.yml": `name: PR Require Checks
on: pull_request
permissions: {}
jobs:
  test-bash:
    name: Test Bash (\${{ matrix.leg }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        leg: [0, 1]
    steps:
      - name: Run bash tests
        run: "true"
  test-selection:
    name: Test Selection (\${{ matrix.shard }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        shard: [0, 1]
    steps:
      - name: Run selection tests
        run: "true"
  test-numeric:
    name: Test Numeric (\${{ matrix.partition }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        partition: [0, "Bad_Slug", "this-partition-slug-is-way-too-long-for-the-limit"]
    steps:
      - name: Run numeric test
        run: "true"
  test-object-bad:
    name: Test Object Bad
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        partition:
          - { runner: ubuntu-24.04 }
          - { id: "12", runner: ubuntu-24.04 }
    steps:
      - name: Run object test
        run: "true"
  test-valid:
    name: Test Valid (\${{ matrix.partition.id }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        partition:
          - { id: guardrails, runner: ubuntu-24.04 }
          - { id: source-control, runner: ubuntu-24.04 }
    steps:
      - name: Run valid tests
        run: "true"
  test-os:
    name: Test OS (\${{ matrix.os }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        os: [ubuntu-24.04, windows-2025]
    steps:
      - name: Run os tests
        run: "true"
  run-plugin-evals:
    name: Run Plugin Evals (\${{ matrix.leg }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        leg: [primary, fallback]
    steps:
      - name: Run evals
        run: "true"
  audit-selection:
    name: Audit Selection (\${{ matrix.shard }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        shard: ["1/4", "2/4"]
    steps:
      - name: Run manual sweep
        run: "true"
  ci-status:
    name: CI Status
    if: \${{ !cancelled() }}
    runs-on: ubuntu-24.04
    needs: [test-bash, test-selection, test-numeric, test-object-bad, test-valid, test-os, run-plugin-evals, audit-selection]
    steps:
      - name: Aggregate results
        run: echo "\${{ join(needs.*.result, ' ') }}"
`,
  });

  const errorFindings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.equal(
    errorFindings.every((item) => item.rule === "test-matrix-partition" && item.level === "error"),
    true,
    JSON.stringify(errorFindings),
  );
  assert.equal(errorFindings.length, 8, JSON.stringify(errorFindings));
  assert.equal(
    errorFindings.some((item) => item.message.includes("test-valid")),
    false,
  );
  assert.equal(
    errorFindings.some((item) => item.message.includes("test-os")),
    false,
  );
  assert.equal(
    errorFindings.some((item) => item.message.includes("run-plugin-evals")),
    false,
  );
  assert.equal(
    errorFindings.some((item) => item.message.includes("audit-selection")),
    false,
  );

  const warningFindings = await lintRepository({
    root,
    vocabulary: { ...vocabulary, partitionNamingLevel: "warning" },
    mode: "enforcing",
  });
  assert.equal(
    warningFindings.every(
      (item) => item.rule === "test-matrix-partition" && item.level === "warning",
    ),
    true,
  );
  assert.equal(warningFindings.length, 8);
});
