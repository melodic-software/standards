import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { loadFixtureVocabulary } from "./fixture-vocabulary.mjs";
import { lintRepository } from "./naming-lint.mjs";

const HERE = import.meta.dirname;
const ANALYZER = path.join(HERE, "naming-lint.mjs");
const vocabulary = await loadFixtureVocabulary();
const tempDirs = [];

test.after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempRepo(files) {
  const root = await mkdtemp(path.join(tmpdir(), "naming-lint-guardrails-"));
  tempDirs.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(root, relPath);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content);
  }
  return root;
}

const runAnalyzer = (args) =>
  new Promise((resolve) => {
    execFile(process.execPath, [ANALYZER, ...args], (error, stdout, stderr) =>
      resolve({ code: error === null ? 0 : error.code, stdout, stderr }),
    );
  });

const gateWorkflow = (onBlock) => `name: PR Require Checks
${onBlock}
permissions: {}
jobs:
  check-lint:
    name: Check Lint
    runs-on: ubuntu-24.04
    steps:
      - name: Run lint
        run: "true"
  ci-status:
    name: CI Status
    if: \${{ !cancelled() }}
    runs-on: ubuntu-slim
    needs: [check-lint]
    steps:
      - name: Aggregate results
        run: echo "\${{ join(needs.*.result, ' ') }}"
`;

test("merge-group-push-duplicate allows MQ without push, non-MQ with push, and non-gate workflows", async () => {
  const mqCleanRoot = await makeTempRepo({
    ".github/workflows/pr-require-checks.yml": gateWorkflow(`on:
  pull_request:
    types: [opened, synchronize, reopened]
  merge_group:
    types: [checks_requested]
  schedule:
    - cron: "17 8 * * *"
  workflow_dispatch: {}`),
    ".github/workflows/post-merge-warm-caches.yml": `name: Post Merge Warm Caches
on:
  push:
    branches: [main]
  merge_group:
    types: [checks_requested]
permissions: {}
jobs:
  warm-caches:
    name: Warm Caches
    runs-on: ubuntu-24.04
    steps:
      - name: Warm caches
        run: "true"
`,
  });
  assert.deepEqual(await lintRepository({ root: mqCleanRoot, vocabulary, mode: "enforcing" }), []);

  const nonMqPushRoot = await makeTempRepo({
    ".github/workflows/pr-require-checks.yml": gateWorkflow(`on:
  push:
    branches: [main]
  pull_request:
    types: [opened, synchronize, reopened]`),
  });
  assert.deepEqual(
    await lintRepository({ root: nonMqPushRoot, vocabulary, mode: "enforcing" }),
    [],
  );
});

test("merge-group-push-duplicate rejects pr-require-checks.yml with both merge_group and push (mapping and sequence)", async () => {
  const mapRoot = await makeTempRepo({
    ".github/workflows/pr-require-checks.yml": gateWorkflow(`on:
  pull_request:
    types: [opened, synchronize]
  push:
    branches: [main]
  merge_group:
    types: [checks_requested]
  schedule:
    - cron: "17 8 * * *"`),
  });
  const mapFindings = await lintRepository({ root: mapRoot, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    mapFindings.map(({ level, rule, file, line }) => ({ level, rule, file, line })),
    [
      {
        level: "error",
        rule: "merge-group-push-duplicate",
        file: ".github/workflows/pr-require-checks.yml",
        line: 5,
      },
    ],
  );
  assert.match(mapFindings[0].message, /merge_group.*push/u);

  const seqRoot = await makeTempRepo({
    ".github/workflows/pr-require-checks.yml": gateWorkflow(
      "on: [pull_request, merge_group, push]",
    ),
  });
  const seqFindings = await lintRepository({ root: seqRoot, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    seqFindings.map(({ level, rule, file, line }) => ({ level, rule, file, line })),
    [
      {
        level: "error",
        rule: "merge-group-missing-schedule",
        file: ".github/workflows/pr-require-checks.yml",
        line: 2,
      },
      {
        level: "error",
        rule: "merge-group-push-duplicate",
        file: ".github/workflows/pr-require-checks.yml",
        line: 2,
      },
    ],
  );
});

const MERGE_QUEUE_GATE = `on:
  pull_request:
    types: [opened, synchronize]
  merge_group:
    types: [checks_requested]`;

async function findGateRules(onBlock) {
  const root = await makeTempRepo({
    ".github/workflows/pr-require-checks.yml": gateWorkflow(onBlock),
  });
  return (await lintRepository({ root, vocabulary, mode: "enforcing" })).map(
    ({ level, rule, line }) => ({ level, rule, line }),
  );
}

test("merge-group-missing-schedule accepts any valid schedule cron on MQ, and push on main without schedule", async () => {
  for (const cronExpr of ["17 8 * * *", "17 8 * * 0", "17 8 * * 1", "17 8 * * MON", "17 8 1 * *"]) {
    const cron = `  schedule:\n    - cron: "${cronExpr}"`;
    assert.deepEqual(await findGateRules(`${MERGE_QUEUE_GATE}\n${cron}`), [], cronExpr);
  }
  assert.deepEqual(
    await findGateRules(
      `${MERGE_QUEUE_GATE}\n  schedule:\n    - cron: "17 8 * * 1"\n  workflow_dispatch: {}`,
    ),
    [],
  );
  assert.deepEqual(await findGateRules("on:\n  pull_request:\n    types: [opened]"), []);
  assert.deepEqual(
    await findGateRules("on:\n  push:\n    branches: [main]\n  pull_request:\n    types: [opened]"),
    [],
  );
});

test("merge-group-missing-schedule rejects a merge queue gate without a valid 5-field cron", async () => {
  for (const extraTrigger of [
    "",
    "\n  workflow_dispatch: {}",
    "\n  schedule:",
    "\n  schedule: []",
    '\n  schedule:\n    - cron: ""',
    '\n  schedule:\n    - cron: "17 8 * *"',
    '\n  schedule:\n    - cron: "17 8 * * * *"',
    '\n  schedule:\n    - cron: "every monday"',
  ]) {
    assert.deepEqual(
      await findGateRules(`${MERGE_QUEUE_GATE}${extraTrigger}`),
      [{ level: "error", rule: "merge-group-missing-schedule", line: 5 }],
      extraTrigger,
    );
  }
  assert.deepEqual(await findGateRules("on: [pull_request, merge_group, schedule]"), [
    { level: "error", rule: "merge-group-missing-schedule", line: 2 },
  ]);
});

test("cache-key-missing-arch allows runner.arch keys, save steps, and pure single-expression passthroughs", async () => {
  const root = await makeTempRepo({
    ".github/workflows/pr-run-checks.yml": `name: PR Run Checks
on: pull_request
permissions: {}
jobs:
  check-build:
    name: Check Build
    runs-on: ubuntu-24.04-arm
    steps:
      - name: Restore combined cache with arch
        uses: actions/cache@v6
        with:
          path: ~/.cache/tools
          key: tools-\${{ runner.os }}-\${{ runner.arch }}-\${{ hashFiles('package-lock.json') }}
      - name: Restore cache with format expression containing braces
        uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
        with:
          path: ~/.cache/format-tools
          key: \${{ format('{0}-{1}-{2}', runner.os, runner.arch, hashFiles('package-lock.json')) }}
      - parallel:
          - name: Restore cache in parallel with arch
            uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
            with:
              path: ~/.cache/npm
              key: npm-\${{ runner.os }}-\${{ runner.arch }}-\${{ hashFiles('package-lock.json') }}
          - name: Restore browser cache via pure env passthrough
            uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
            with:
              path: ~/.cache/ms-playwright
              key: \${{ env.BROWSER_CACHE_KEY }}
      - name: Save cache reusing primary key
        uses: actions/cache/save@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
        with:
          path: ~/.cache/npm
          key: \${{ steps.npm-cache.outputs.cache-primary-key }}
      - name: Save cache with literal key without arch
        uses: actions/cache/save@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
        with:
          path: ~/.cache/state
          key: state-v1-\${{ github.run_id }}
      - name: Run unrelated cache helper
        uses: actions/cache-helper@v1
        with:
          key: helper-v1
`,
    ".github/actions/setup-tools/action.yml": `name: Setup Tools
description: Composite action fixture exercising cache key exemptions.
runs:
  using: composite
  steps:
    - name: Restore via step output passthrough
      uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
      with:
        path: ~/.cache/tools
        key: \${{ steps.plan.outputs.npm-cache-key }}
    - name: Restore via input passthrough
      uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
      with:
        path: ~/.cache/other
        key: \${{ inputs.cache-key }}
    - name: Restore with empty key
      uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
      with:
        path: ~/.cache/empty
        key: ""
    - name: Restore with explicit arch
      uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
      with:
        path: ~/.cache/bin
        key: bin-\${{ runner.os }}-\${{ runner.arch }}-\${{ inputs.version }}
`,
  });
  assert.deepEqual(await lintRepository({ root, vocabulary, mode: "enforcing" }), []);
});

test("cache-key-missing-arch flags workflows, composite actions, nested parallel blocks, and mixed/fake keys", async () => {
  const root = await makeTempRepo({
    ".github/workflows/pr-run-checks.yml": `name: PR Run Checks
on: pull_request
permissions: {}
jobs:
  check-build:
    name: Check Build
    runs-on: ubuntu-24.04
    steps:
      - name: Restore combined cache without arch
        uses: actions/cache@v6
        with:
          path: ~/.cache/npm
          key: npm-\${{ runner.os }}-\${{ hashFiles('package-lock.json') }}
      - parallel:
          - name: Restore nested cache without arch
            uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
            with:
              path: ~/.cache/pip
              key: pip-\${{ runner.os }}-\${{ hashFiles('requirements.txt') }}
          - parallel:
              - name: Restore deep parallel with literal runner.arch text
                uses: actions/cache/restore@v6
                with:
                  path: ~/.cache/go
                  key: go-runner.arch-v1
      - name: Restore mixed passthrough with suffix
        uses: actions/cache/restore@v6
        with:
          path: ~/.cache/mixed
          key: \${{ steps.plan.outputs.cache-key }}-linux
      - name: Restore literal runner.arch between two expressions
        uses: actions/cache/restore@v6
        with:
          path: ~/.cache/between
          key: \${{ runner.os }}-runner.arch-\${{ hashFiles('package-lock.json') }}
`,
    ".github/actions/setup-tools/action.yml": `name: Setup Tools
description: Composite action fixture missing runner.arch.
runs:
  using: composite
  steps:
    - parallel:
        - name: Restore action cache without arch
          uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
          with:
            path: ~/.cache/tool
            key: tool-\${{ runner.os }}-\${{ inputs.version }}
`,
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    findings.map(({ level, rule, file, line }) => ({ level, rule, file, line })),
    [
      {
        level: "error",
        rule: "cache-key-missing-arch",
        file: ".github/actions/setup-tools/action.yml",
        line: 11,
      },
      {
        level: "error",
        rule: "cache-key-missing-arch",
        file: ".github/workflows/pr-run-checks.yml",
        line: 13,
      },
      {
        level: "error",
        rule: "cache-key-missing-arch",
        file: ".github/workflows/pr-run-checks.yml",
        line: 19,
      },
      {
        level: "error",
        rule: "cache-key-missing-arch",
        file: ".github/workflows/pr-run-checks.yml",
        line: 25,
      },
      {
        level: "error",
        rule: "cache-key-missing-arch",
        file: ".github/workflows/pr-run-checks.yml",
        line: 30,
      },
      {
        level: "error",
        rule: "cache-key-missing-arch",
        file: ".github/workflows/pr-run-checks.yml",
        line: 35,
      },
    ],
  );
  for (const item of findings) {
    assert.match(item.message, /runner\.arch/u);
  }
});

test("cache-key-missing-arch reads quoted literals as text, not as the end of an expression or a reference", async () => {
  const keys = [
    `\${{ format('{0}-{{x}}-{1}', runner.os, runner.arch) }}`,
    `\${{ format('it''s }} {0}', runner['arch']) }}`,
    `\${{ format('runner.arch-{0}', runner.os) }}`,
    `\${{ format('{0}''runner.arch', runner.os) }}`,
  ];
  const steps = keys.map(
    (key) => `      - name: Restore cache
        uses: actions/cache/restore@v6
        with:
          path: ~/.cache/tools
          key: ${key}
`,
  );
  const root = await makeTempRepo({
    ".github/workflows/pr-run-checks.yml": `name: PR Run Checks
on: pull_request
permissions: {}
jobs:
  check-build:
    name: Check Build
    runs-on: ubuntu-24.04
    steps:
${steps.join("")}`,
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    findings.map(({ rule, line }) => ({ rule, line })),
    [
      { rule: "cache-key-missing-arch", line: 23 },
      { rule: "cache-key-missing-arch", line: 28 },
    ],
  );
});

const versionedReaders = vocabulary.parallelEventReaders.map((reader) => `${reader}@v1`);
const readerWorkflow = (steps) => `name: PR Run Checks
on: pull_request
jobs:
  check:
    name: Check
    runs-on: ubuntu-24.04
    steps:
${steps}
`;

test("parallel-event-reader rejects each versioned reader in a workflow", async () => {
  const steps = versionedReaders.map((uses) => `          - uses: ${uses}`);
  const root = await makeTempRepo({
    ".github/workflows/pr-run-checks.yml": readerWorkflow(`      - parallel:
${steps.join("\n")}`),
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    findings.map(({ level, rule, line }) => ({ level, rule, line })),
    steps.map((_, index) => ({ level: "error", rule: "parallel-event-reader", line: 9 + index })),
  );
  for (const { message } of findings) {
    assert.match(message, /new Context.*event\.json/u);
    assert.match(message, /move this step out of the parallel group.*runner\/issues\/4641/u);
  }
});

test("parallel-event-reader rejects both local forms, only in the repository that owns the actions", async () => {
  const readers = vocabulary.parallelEventReaders.flatMap((reader) => {
    const local = reader.match(/\/\.github\/actions\/.+$/u)?.[0];
    return local ? [`.${local}`, `$${local}`] : [];
  });
  assert.ok(readers.length > 0);
  const root = await makeTempRepo({
    ".github/actions/setup-tools/action.yml": `name: Setup Tools
runs:
  using: composite
  steps:
    - parallel:
        - uses: actions/setup-go@v7
        - parallel:
${readers.map((uses) => `            - uses: ${uses}`).join("\n")}
`,
  });
  const lint = (repository) => lintRepository({ root, repository, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    (await lint("melodic-software/ci-workflows")).map(({ rule, line }) => ({ rule, line })),
    readers.map((_, index) => ({ rule: "parallel-event-reader", line: 8 + index })),
  );
  assert.deepEqual(await lint("melodic-software/tools"), []);
});

test("parallel-event-reader allows sequential readers and parallel non-readers", async () => {
  const steps = versionedReaders.map((uses) => `      - uses: ${uses}`);
  const root = await makeTempRepo({
    ".github/workflows/pr-run-checks.yml": readerWorkflow(`${steps.join("\n")}
      - parallel:
          - uses: actions/setup-go@v7
          - uses: ${vocabulary.parallelEventReaders[0]}-helper@v1`),
  });
  assert.deepEqual(await lintRepository({ root, vocabulary, mode: "enforcing" }), []);
});

test("guardrail rules downgrade to warning in advisory mode and fail CLI in enforcing mode", async () => {
  const root = await makeTempRepo({
    ".github/workflows/pr-require-checks.yml": gateWorkflow(`on:
  pull_request: {}
  merge_group: {}
  push: {}
  schedule:
    - cron: "17 8 * * *"`),
  });
  const advisory = await runAnalyzer(["--root", root, "--mode", "advisory", "--format", "json"]);
  assert.equal(advisory.code, 0);
  const advisoryJson = JSON.parse(advisory.stdout);
  assert.equal(advisoryJson.ok, true);
  assert.equal(advisoryJson.findings[0].level, "warning");
  assert.equal(advisoryJson.findings[0].rule, "merge-group-push-duplicate");

  const enforcing = await runAnalyzer(["--root", root, "--mode", "enforcing", "--format", "json"]);
  assert.equal(enforcing.code, 1);
  const enforcingJson = JSON.parse(enforcing.stdout);
  assert.equal(enforcingJson.ok, false);
  assert.equal(enforcingJson.findings[0].level, "error");
});
