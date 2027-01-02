import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import {
  type BatchAuditReport,
  buildFlaggedEntries,
  computeStandardsAuditHash,
  mergeAuditState,
  partitionBatches,
  resolveCiWorkflowsCheckout,
  selectDeltaRepositories,
  shouldRunFullSweep,
} from "./audit-fleet.ts";
import { findGoneCallers } from "./retired-callers.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join(import.meta.dirname, "audit-fleet.ts");

function makeTemp(t: TestContext, prefix: string): string {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  return temp;
}

function resolveZizmorConfig(temp: string, targetDir: string, env: NodeJS.ProcessEnv = {}) {
  const outputFile = path.join(temp, "github-output.txt");
  const result = spawnSync(process.execPath, [SCRIPT, "resolve-zizmor-config"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      TARGET_DIR: targetDir,
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: outputFile,
      ...env,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return { stderr: result.stderr, outputLine: fs.readFileSync(outputFile, "utf8").trim() };
}

interface SyncTarget {
  managed: string[];
  "dest-overrides"?: Record<string, Record<string, string>>;
}

test("audit-fleet.ts rejects unknown subcommands with a diagnostic error", () => {
  const result = spawnSync(process.execPath, [SCRIPT, "nonexistent"], { encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown audit-fleet subcommand 'nonexistent'/u);
});

test("audit-fleet.ts starts without npm packages, because the jobs that collect and file install none", () => {
  const rejectPackages = `import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (/^(?![#.\\/]|node:|file:|data:)/u.test(specifier) && !specifier.startsWith("/")) throw new Error("npm package " + specifier);
  return next(specifier, context);
} });`;
  const result = spawnSync(
    process.execPath,
    [
      `--import=data:text/javascript,${encodeURIComponent(rejectPackages)}`,
      SCRIPT,
      "resolve-zizmor-config",
    ],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { ...process.env, TARGET_DIR: "", GITHUB_OUTPUT: "" },
    },
  );
  assert.equal(result.status, 0, result.stderr);
});

test("audit-fleet.ts resolve-zizmor-config falls back to repo base config when target has no overlay", (t) => {
  const temp = makeTemp(t, "audit-fleet-test-");
  const { stderr, outputLine } = resolveZizmorConfig(temp, temp);
  assert.equal(outputLine, "config=.github/zizmor.yaml");
  assert.doesNotMatch(stderr, /MODULE_TYPELESS_PACKAGE_JSON/u);
});

test("audit-fleet.ts resolve-zizmor-config merges .github/zizmor-local.yaml when target holds the base config", (t) => {
  const temp = makeTemp(t, "audit-fleet-local-");
  const targetDir = path.join(temp, "target");
  fs.mkdirSync(path.join(targetDir, ".github"), { recursive: true });
  fs.copyFileSync(
    path.join(REPO_ROOT, ".github", "zizmor.yaml"),
    path.join(targetDir, ".github", "zizmor.yaml"),
  );
  fs.writeFileSync(
    path.join(targetDir, ".github", "zizmor-local.yaml"),
    [
      "rules:",
      "  dangerous-triggers:",
      "    ignore:",
      "      - on-pull-request-review.yml",
      "  github-app:",
      "    ignore:",
      "      - maintenance-audit-fleet.yml:50",
      "",
    ].join("\n"),
    "utf8",
  );
  const { stderr, outputLine } = resolveZizmorConfig(temp, targetDir);
  assert.doesNotMatch(stderr, /MODULE_TYPELESS_PACKAGE_JSON/u);
  assert.ok(outputLine.startsWith("config="));
  const mergedPath = outputLine.slice("config=".length);
  const mergedText = fs.readFileSync(mergedPath, "utf8");
  assert.match(mergedText, /unpinned-uses:/u);
  assert.match(mergedText, /on-pull-request-review\.yml/u);
  assert.match(mergedText, /maintenance-audit-fleet\.yml:50/u);
});

test("audit-fleet.ts resolve-zizmor-config merges consumer .github/zizmor.yaml overlay", (t) => {
  const temp = makeTemp(t, "audit-fleet-consumer-");
  const targetDir = path.join(temp, "target");
  fs.mkdirSync(path.join(targetDir, ".github"), { recursive: true });
  fs.writeFileSync(
    path.join(targetDir, ".github", "zizmor.yaml"),
    ["rules:", "  dangerous-triggers:", "    ignore:", "      - on-pr.yml", ""].join("\n"),
    "utf8",
  );
  const { outputLine } = resolveZizmorConfig(temp, targetDir);
  const mergedPath = outputLine.slice("config=".length);
  const mergedText = fs.readFileSync(mergedPath, "utf8");
  assert.match(mergedText, /unpinned-uses:/u);
  assert.match(mergedText, /on-pr\.yml/u);
});

function readSharedZizmorRules() {
  return parseYaml(fs.readFileSync(path.join(REPO_ROOT, ".github", "zizmor.yaml"), "utf8")).rules;
}

function mergeTriggerOverlay(temp: string, ignores: string[], env: NodeJS.ProcessEnv = {}) {
  const targetDir = path.join(temp, "target");
  fs.mkdirSync(path.join(targetDir, ".github"), { recursive: true });
  fs.writeFileSync(
    path.join(targetDir, ".github", "zizmor.yaml"),
    stringifyYaml({ rules: { "dangerous-triggers": { ignore: ignores } } }),
    "utf8",
  );
  const { outputLine } = resolveZizmorConfig(temp, targetDir, env);
  const mergedPath = outputLine.slice("config=".length);
  return parseYaml(fs.readFileSync(mergedPath, "utf8")).rules;
}

test("audit-fleet.ts resolve-zizmor-config joins an overlay that repeats the shared ignores without duplicates", (t) => {
  const temp = makeTemp(t, "audit-fleet-shared-");
  const sharedRules = readSharedZizmorRules();
  const expected = [...sharedRules["dangerous-triggers"].ignore, "on-command-label.yml"];
  assert.deepEqual(mergeTriggerOverlay(temp, expected), {
    ...sharedRules,
    "dangerous-triggers": { ignore: expected },
  });
});

test("audit-fleet.ts resolve-zizmor-config merges through a symlinked ci-workflows checkout", (t) => {
  const temp = makeTemp(t, "audit-fleet-symlink-");
  const checkout = path.join(temp, "ci-workflows");
  fs.symlinkSync(resolveCiWorkflowsCheckout(REPO_ROOT), checkout, "dir");
  const merged = mergeTriggerOverlay(temp, ["on-command-label.yml"], {
    CI_WORKFLOWS_DIR: checkout,
  });
  assert.ok(merged["dangerous-triggers"].ignore.includes("on-command-label.yml"));
});

interface DestPaths {
  retired?: Record<string, Record<string, string>>;
  retiredWorkflowRunCallers: string[];
}

function load<T>(rel: string): Promise<T> {
  return import(path.join(REPO_ROOT, rel)) as Promise<T>;
}

function deliveredCallers(root: string): string[] {
  const manifest = parseYaml(
    fs.readFileSync(path.join(root, "distribution", "sync-manifest.yml"), "utf8"),
  );
  const delivered = new Set<string>();
  for (const target of Object.values<SyncTarget>(manifest.targets)) {
    for (const component of target.managed) {
      const files = {
        ...manifest.components[component].files,
        ...target["dest-overrides"]?.[component],
      };
      for (const [source, destination] of Object.entries<string>(files)) {
        if (path.dirname(destination) !== ".github/workflows") continue;
        const workflow = parseYaml(fs.readFileSync(path.join(root, source), "utf8"));
        if (Object.hasOwn(workflow.on, "workflow_run")) delivered.add(path.basename(destination));
      }
    }
  }
  return [...delivered];
}

function ignoreProblems(ignored: string[], delivered: string[], retired: string[]): string[] {
  return [
    ...ignored
      .filter((name) => !delivered.includes(name) && !retired.includes(name))
      .map(
        (name) =>
          `${name}: .github/zizmor.yaml ignores it, but the sync neither delivers it as a workflow_run caller nor retired it as one. Fix: delete the ignore entry. If the sync still delivers the file, but without workflow_run, delete it only after every sync pull request has merged.`,
      ),
    ...delivered
      .filter((name) => !ignored.includes(name))
      .map(
        (name) =>
          `${name}: the sync delivers this workflow_run caller without an ignore entry. Fix: show in components/zizmor/README.md "Ignored callers" that no outside code can run, then add its file name to .github/zizmor.yaml; if you cannot show it, use another trigger. An ignore without that proof is not a fix.`,
      ),
    ...retired
      .filter((name) => !ignored.includes(name))
      .map(
        (name) =>
          `${name}: retired, but its ignore entry is gone. Every repository reads .github/zizmor.yaml at once and keeps the file until its sync pull request merges, so zizmor fails there. Fix: keep the entry in .github/zizmor.yaml until the fleet audit reports that no sync target has the file, then delete it together with its name under retiredWorkflowRunCallers in distribution/dest-paths.json. Deleting that name earlier is not a fix.`,
      ),
  ];
}

test("the shared dangerous-triggers ignores name the delivered workflow_run callers and the retired ones", () => {
  const ignored: string[] = readSharedZizmorRules()["dangerous-triggers"].ignore;
  const retired = (
    JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "distribution", "dest-paths.json"), "utf8"),
    ) as DestPaths
  ).retiredWorkflowRunCallers;
  assert.deepEqual(ignoreProblems(ignored, deliveredCallers(REPO_ROOT), retired), []);
});

test("a retired workflow_run caller keeps its ignore entry until its retirement is closed", async (t) => {
  const { commitFiles, useRepository } = await load<{
    commitFiles: (root: string, files: Record<string, string>) => void;
    useRepository: (context: TestContext) => { rootDir: string };
  }>("components/policy-ratchets/test-repository.mjs");
  const { buildDestPathsIndex } = await load<{
    buildDestPathsIndex: (root: string, previous: object) => Promise<DestPaths>;
  }>("distribution/dest-paths.mjs");
  const { rootDir: root } = useRepository(t);
  const source = "components/event/on-event.yml";
  const manifest = (components: string, managed: string) =>
    `version: 2\ncomponents:\n  base: { files: { base.txt: base.txt } }\n${components}targets:\n  owner/alpha: { managed: [${managed}] }\n`;
  commitFiles(root, {
    "base.txt": "base\n",
    [source]: "on:\n  workflow_run:\n    workflows: [CI]\njobs: {}\n",
    "distribution/sync-manifest.yml": manifest(
      `  event: { files: { ${source}: .github/workflows/on-event.yml } }\n`,
      "base, event",
    ),
  });
  const before = await buildDestPathsIndex(root, { schemaVersion: 1, targets: {} });
  assert.deepEqual(ignoreProblems(["on-event.yml"], deliveredCallers(root), []), []);

  fs.rmSync(path.join(root, source));
  commitFiles(root, { "distribution/sync-manifest.yml": manifest("", "base") });
  const after = await buildDestPathsIndex(root, before);
  const delivered = deliveredCallers(root);
  const retired = after.retiredWorkflowRunCallers;
  assert.deepEqual(retired, ["on-event.yml"]);
  assert.deepEqual(ignoreProblems(["on-event.yml"], delivered, retired), []);

  const dropped = ignoreProblems([], delivered, retired);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0] ?? "", /^on-event\.yml: retired, but its ignore entry is gone\..+Fix: /u);

  assert.match(
    ignoreProblems(["on-event.yml", "on-unknown.yml"], delivered, retired).join(),
    /^on-unknown\.yml: .+Fix: delete the ignore entry\./u,
  );

  const addedByHand = [...retired, "on-made-up.yml"];
  const checked = await buildDestPathsIndex(root, {
    ...after,
    retiredWorkflowRunCallers: addedByHand,
  });
  assert.deepEqual(checked.retiredWorkflowRunCallers, retired);

  const closed = await buildDestPathsIndex(root, { ...after, retiredWorkflowRunCallers: [] });
  assert.deepEqual(closed.retiredWorkflowRunCallers, []);
  assert.deepEqual(closed.retired, after.retired);
  assert.deepEqual(ignoreProblems([], delivered, closed.retiredWorkflowRunCallers), []);
});

test("the audit asks to drop an ignore entry only once every sync target is read and lacks the file", () => {
  const targets = ["melodic-software/open", "melodic-software/secret-app"];
  const audit = (files: Record<string, "held" | "gone" | "unread">) =>
    findGoneCallers(
      ["on-event.yml"],
      targets,
      (isPrivate) => (args) => {
        const name = args.find((arg) => arg.startsWith("name="))?.slice("name=".length) ?? "";
        assert.equal(isPrivate, name === "secret-app");
        if (files[name] === "unread") throw new Error(`HTTP 502 for ${name}`);
        return { data: { repository: { object: files[name] === "held" ? { oid: "1" } : null } } };
      },
      ["secret-app"],
    );
  const gone = audit({ open: "gone", "secret-app": "gone" });
  assert.match(gone.gone.join(), /^No sync target has .+on-event\.yml any more\. Fix: /u);
  assert.deepEqual(gone.problems, []);
  assert.deepEqual(audit({ open: "gone", "secret-app": "held" }), { gone: [], problems: [] });
  const unread = audit({ open: "gone", "secret-app": "unread" });
  assert.deepEqual(unread.gone, []);
  assert.match(unread.problems.join(), /1 could not be read\. Fix: /u);
  assert.doesNotMatch(unread.problems.join(), /secret-app/u);
});

test("computeStandardsAuditHash follows the ci-workflows merge script and stops when it is missing", (t) => {
  const checkout = makeTemp(t, "audit-fleet-ci-workflows-");
  const previousCheckout = process.env.CI_WORKFLOWS_DIR;
  t.after(() => {
    if (previousCheckout === undefined) delete process.env.CI_WORKFLOWS_DIR;
    else process.env.CI_WORKFLOWS_DIR = previousCheckout;
  });
  process.env.CI_WORKFLOWS_DIR = checkout;
  assert.throws(
    () => computeStandardsAuditHash(REPO_ROOT),
    /merge-config\.mjs: the zizmor config merge script is missing\. Fix: .*CI_WORKFLOWS_DIR/u,
  );

  const script = path.join(
    checkout,
    ".github",
    "actions",
    "resolve-zizmor-config",
    "merge-config.mjs",
  );
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, "export const version = 1;\n", "utf8");
  const before = computeStandardsAuditHash(REPO_ROOT);
  assert.equal(computeStandardsAuditHash(REPO_ROOT), before);
  fs.writeFileSync(script, "export const version = 2;\n", "utf8");
  assert.notEqual(computeStandardsAuditHash(REPO_ROOT), before);
});

test("computeStandardsAuditHash follows the Dependabot policy, its analyzer and the zizmor inputs", (t) => {
  const root = makeTemp(t, "audit-fleet-hash-");
  for (const source of [
    ".github/zizmor.yaml",
    "components/zizmor",
    "components/dependabot-policy",
    "components/workflow-contracts",
    ".github/capabilities/fleet-audit",
  ]) {
    fs.cpSync(path.join(REPO_ROOT, source), path.join(root, source), {
      recursive: true,
      filter: (file) => path.basename(file) !== "node_modules",
    });
  }
  fs.mkdirSync(path.join(root, ".work"));
  fs.symlinkSync(resolveCiWorkflowsCheckout(REPO_ROOT), path.join(root, ".work/ci-workflows"));
  let before = computeStandardsAuditHash(root);
  for (const input of [
    ".github/zizmor.yaml",
    "components/zizmor/sweep.sh",
    "components/dependabot-policy/policy.json",
    "components/dependabot-policy/policy.schema.json",
    "components/dependabot-policy/dependabot-policy.schema.json",
    "components/dependabot-policy/dependabot-policy.mjs",
    "components/workflow-contracts/policy-input.mjs",
    "components/workflow-contracts/external-uses.mts",
    ".github/capabilities/fleet-audit/nested-actions.ts",
  ]) {
    fs.appendFileSync(path.join(root, input), "\n");
    const after = computeStandardsAuditHash(root);
    assert.notEqual(after, before, input);
    before = after;
  }
});

test("shouldRunFullSweep forces full sweep on workflow_dispatch, Sundays, or standards config change", () => {
  const prior = { schemaVersion: 1 as const, standardsConfigHash: "hash-a", passed: {} };
  const wednesday = new Date("2026-12-16T08:53:00Z");
  const sunday = new Date("2026-12-20T08:53:00Z");

  assert.equal(
    shouldRunFullSweep({
      eventName: "schedule",
      now: wednesday,
      priorState: prior,
      standardsConfigHash: "hash-a",
    }),
    false,
  );
  assert.equal(
    shouldRunFullSweep({
      eventName: "workflow_dispatch",
      now: wednesday,
      priorState: prior,
      standardsConfigHash: "hash-a",
    }),
    true,
  );
  assert.equal(
    shouldRunFullSweep({
      eventName: "schedule",
      now: sunday,
      priorState: prior,
      standardsConfigHash: "hash-a",
    }),
    true,
  );
  assert.equal(
    shouldRunFullSweep({
      eventName: "schedule",
      now: wednesday,
      priorState: prior,
      standardsConfigHash: "hash-b",
    }),
    true,
  );
});

test("selectDeltaRepositories skips unchanged passing repos and partitionBatches makes at most two batches", () => {
  const repos = Array.from({ length: 18 }, (_, index) => ({
    repository: `repo-${String(index + 1).padStart(2, "0")}`,
    sandbox: false,
    installed: true,
    headSha: `sha-${String(index + 1)}`,
  }));
  const fullBatches = partitionBatches(repos);
  assert.equal(fullBatches.length, 2);
  assert.equal(
    fullBatches.reduce((sum, batch) => sum + batch.repositories.length, 0),
    18,
  );

  const priorState = {
    schemaVersion: 1 as const,
    standardsConfigHash: "hash-a",
    passed: Object.fromEntries(repos.slice(0, 16).map((repo) => [repo.repository, repo.headSha])),
  };
  const delta = selectDeltaRepositories(repos, priorState, false);
  assert.deepEqual(
    delta.map((repo) => repo.repository),
    ["repo-17", "repo-18"],
  );
  const deltaBatches = partitionBatches(delta);
  assert.deepEqual(
    deltaBatches.map((batch) => batch.repositories),
    [delta],
  );
});

test("mergeAuditState and buildFlaggedEntries preserve skipped passing repos and exclude failing ones", () => {
  const allRepos = [
    { repository: "unchanged", sandbox: false, installed: true, headSha: "sha-1" },
    { repository: "fixed", sandbox: false, installed: true, headSha: "sha-2" },
    { repository: "broken", sandbox: false, installed: true, headSha: "sha-3" },
    { repository: "external", sandbox: false, installed: false, headSha: "sha-4" },
  ];
  const batchReports = [
    {
      batchId: "1",
      results: [
        {
          repository: "broken",
          sandbox: false,
          installed: true,
          headSha: "sha-3",
          passed: false,
          failedChecks: ["Audit with zizmor"],
        },
        {
          repository: "external",
          sandbox: false,
          installed: false,
          headSha: "sha-4",
          passed: false,
          failedChecks: ["Check action pins"],
        },
      ],
    },
    {
      batchId: "2",
      results: [
        {
          repository: "fixed",
          sandbox: false,
          installed: true,
          headSha: "sha-2",
          passed: true,
          failedChecks: [],
        },
      ],
    },
  ];
  const merged = mergeAuditState({
    allRepos,
    priorState: {
      schemaVersion: 1,
      standardsConfigHash: "hash-a",
      passed: { unchanged: "sha-1", broken: "sha-old" },
    },
    batchReports,
    standardsConfigHash: "hash-a",
  });
  assert.deepEqual(merged.passed, { unchanged: "sha-1", fixed: "sha-2" });

  const { flagged, uninstalled } = buildFlaggedEntries(
    batchReports,
    new Map([["1", "https://example.invalid/jobs/1"]]),
    "https://example.invalid/runs/1",
  );
  assert.deepEqual(flagged, [
    {
      repository: "broken",
      installed: true,
      sandbox: false,
      url: "https://example.invalid/jobs/1",
      failed: ["Audit with zizmor"],
    },
  ]);
  assert.deepEqual(uninstalled, [
    { repository: "external", url: "https://example.invalid/jobs/1" },
  ]);
});

function writeStub(binDir: string, name: string, lines: readonly string[]): void {
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, name), ["#!/bin/sh", ...lines, ""].join("\n"), {
    mode: 0o755,
  });
}

const COMPLIANT_DEPENDABOT = `version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule: { interval: weekly }
    cooldown: { default-days: 7, semver-major-days: 7 }
    groups: { all: { patterns: ["*"] } }
`;
const DEPENDABOT_CHECK = "Check Dependabot policy";

const CLONE_STUB = [
  'mkdir -p "$4/.github/$STUB_DIR"',
  `mkdir "$4/.github/$(printf 'z\\351')"`,
  'printf "%s" "$STUB_TEXT" >"$4/.github/$STUB_DIR/$STUB_FILE"',
];

function spawnRunBatch(
  temp: string,
  batchId: string,
  repositories: readonly object[],
  env: NodeJS.ProcessEnv,
) {
  const binDir = path.join(temp, "bin");
  const result = spawnSync(process.execPath, [SCRIPT, "run-batch"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      RUNNER_TEMP: temp,
      BATCH_ID: batchId,
      BATCH_REPOSITORIES: JSON.stringify(repositories),
      GITHUB_OUTPUT: "",
      GITHUB_STEP_SUMMARY: "",
      ZIZMOR: path.join(binDir, "zizmor"),
      ...env,
    },
  });
  const report: BatchAuditReport = JSON.parse(
    fs.readFileSync(path.join(temp, "fleet-audit-reports", `batch-${batchId}.json`), "utf8"),
  );
  return { result, report };
}

function runSampleBatch(temp: string, env: NodeJS.ProcessEnv) {
  const { result, report } = spawnRunBatch(temp, "sample", [{ repository: "sample" }], env);
  return { result, failedChecks: report.results.map((item) => item.failedChecks) };
}

test("audit-fleet.ts run-batch audits .github only when it holds zizmor inputs", (t) => {
  const temp = makeTemp(t, "audit-fleet-test-");
  const binDir = path.join(temp, "bin");
  const auditLog = path.join(temp, "audited.log");
  writeStub(binDir, "gh", CLONE_STUB);
  writeStub(binDir, "zizmor", [
    'case "$*" in',
    '  *"--persona regular "*) shift 7; printf "%s" "$*" >"$AUDIT_LOG" ;;',
    "esac",
    "echo '[]'",
  ]);

  const auditedPaths = (dir: string, file: string): string => {
    fs.writeFileSync(auditLog, "");
    const { result, failedChecks } = runSampleBatch(temp, {
      AUDIT_LOG: auditLog,
      STUB_DIR: dir,
      STUB_FILE: file,
      STUB_TEXT: COMPLIANT_DEPENDABOT,
    });
    const expected = file === "dependabot.yml" ? [] : [DEPENDABOT_CHECK];
    assert.deepEqual(failedChecks, [expected], result.stderr);
    return fs.readFileSync(auditLog, "utf8");
  };

  const githubDir = path.join(temp, "repos", "sample", ".github");
  assert.equal(auditedPaths("workflows", "ci.yml"), githubDir);
  assert.equal(auditedPaths("actions/setup", "action.yaml"), githubDir);
  assert.equal(auditedPaths(".", "dependabot.yml"), githubDir);
  assert.equal(auditedPaths("ISSUE_TEMPLATE", "bug.yml"), "");
  assert.equal(auditedPaths("workflows", "README.md"), "");
});

test("audit-fleet.ts run-batch logs why the pin sweep failed", (t) => {
  const temp = makeTemp(t, "audit-fleet-test-");
  const binDir = path.join(temp, "bin");
  writeStub(binDir, "gh", CLONE_STUB);
  writeStub(binDir, "zizmor", [
    'case "$*" in',
    '  *--offline*) echo "cannot load config" >&2; exit 3 ;;',
    "esac",
    "echo '[]'",
  ]);
  const { result, failedChecks } = runSampleBatch(temp, {
    STUB_DIR: "workflows",
    STUB_FILE: "ci.yml",
  });
  assert.equal(result.status, 1);
  assert.deepEqual(failedChecks, [[DEPENDABOT_CHECK]]);
  assert.match(result.stderr, /sweep: zizmor exited 3 on sample\ncannot load config/u);
});

test("audit-fleet.ts finalize reads nested batch reports and links job URLs", (t) => {
  const temp = makeTemp(t, "audit-fleet-test-");
  const binDir = path.join(temp, "bin");
  writeStub(binDir, "gh", [
    `printf '%s\\r\\n\\n%s\\n' '{"name":"Audit (a)","html_url":"https://example.invalid/jobs/a"}' '{"name":"Collect","html_url":"https://example.invalid/jobs/c"}'`,
  ]);
  const resultsDir = path.join(temp, "results");
  const failedResult = (repository: string, installed: boolean) => ({
    repository,
    sandbox: false,
    installed,
    headSha: "sha",
    passed: false,
    failedChecks: ["Check action pins"],
  });
  for (const batchId of ["a", "b"]) {
    const dir = path.join(resultsDir, `fleet-audit-batch-${batchId}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "notes.txt"), "not a report");
    fs.writeFileSync(
      path.join(dir, `batch-${batchId}.json`),
      JSON.stringify({
        batchId,
        results: [failedResult(`in-${batchId}`, true), failedResult(`out-${batchId}`, false)],
      }),
    );
  }

  const result = spawnSync(process.execPath, [SCRIPT, "finalize"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      BATCH_RESULTS_DIR: resultsDir,
      GH_TOKEN: "stub",
      GITHUB_OUTPUT: "",
      GITHUB_REPOSITORY: "example/repo",
      GITHUB_RUN_ID: "1",
      REPOSITORIES: "[]",
      STATE_FILE: "",
      STATE_OUTPUT_FILE: "",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trimEnd().split("\n");
  const fallbackUrl = "https://github.com/example/repo/actions/runs/1";
  const errorFor = (repository: string, url: string): string =>
    `::error::${repository} failed the audit but is outside the standards-sync App installation, so no issue is filed: ${url}`;
  assert.deepEqual(lines.slice(0, 2), [
    errorFor("out-b", fallbackUrl),
    errorFor("out-a", "https://example.invalid/jobs/a"),
  ]);
  const flagged = JSON.parse((lines[2] ?? "").replace("flagged=", "")) as {
    repository: string;
    url: string;
  }[];
  assert.deepEqual(
    flagged.map(({ repository, url }) => [repository, url]),
    [
      ["in-a", "https://example.invalid/jobs/a"],
      ["in-b", fallbackUrl],
    ],
  );
  assert.equal(lines[3], "repositories=in-a,in-b");
});

function runBatchWithStubs(
  t: TestContext,
  stubs: {
    audit: readonly string[];
    pins: readonly string[];
    dependabot?: string;
    repository?: string;
    nodeOptions?: string;
  },
) {
  const temp = makeTemp(t, "audit-fleet-batch-");
  const binDir = path.join(temp, "bin");
  writeStub(binDir, "gh", [
    'mkdir -p "$4/.github/workflows"',
    ': >"$4/.github/workflows/ci.yml"',
    'printf "%s" "$DEPENDABOT_TEXT" >"$4/.github/dependabot.yml"',
  ]);
  writeStub(binDir, "zizmor", [
    'case " $* " in *" --offline "*) ;; *)',
    ...stubs.audit,
    "exit 0 ;; esac",
    ...stubs.pins,
  ]);
  const { result, report } = spawnRunBatch(
    temp,
    "1",
    [
      {
        repository: stubs.repository ?? "sample",
        sandbox: false,
        installed: true,
        headSha: "sha-1",
      },
    ],
    {
      NODE_OPTIONS: stubs.nodeOptions ?? "",
      DEPENDABOT_TEXT: stubs.dependabot ?? COMPLIANT_DEPENDABOT,
    },
  );
  return {
    exitCode: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    failedChecks: report.results[0]?.failedChecks,
    flagged: buildFlaggedEntries([report], new Map(), "https://example.invalid/runs/1").flagged.map(
      (item) => item.repository,
    ),
  };
}

const CLEAN_STUB = ["printf '[]'", "exit 0"];
const AUDIT_FINDING_STUB = [
  `printf '[{"ident":"artipacked","desc":"finding","locations":[]}]'`,
  "exit 13",
];
const PIN_FINDING_STUB = [
  `printf '[{"ident":"unpinned-uses","locations":[{"symbolic":{"kind":"Primary","key":{"Local":{"verbatim_path":"ci.yml"}}},"concrete":{"location":{"start_point":{"row":0}},"feature":"a/b@v1"}}]}]'`,
  "exit 14",
];

test("audit-fleet.ts finalize downloads the batch reports and writes the next state", (t) => {
  const temp = makeTemp(t, "audit-fleet-test-");
  const binDir = path.join(temp, "bin");
  const repo = { repository: "ok", sandbox: false, installed: true, headSha: "s1" };
  const report = { batchId: "a", results: [{ ...repo, passed: true, failedChecks: [] }] };
  writeStub(binDir, "gh", [
    'printf "%s\\n" "$*" >"$GH_LOG"',
    'for last in "$@"; do :; done',
    `printf '%s' '${JSON.stringify(report)}' >"$last/batch-a.json"`,
  ]);
  const ghLog = path.join(temp, "gh.log");
  const stateFile = path.join(temp, "state", "next.json");
  const result = spawnSync(process.execPath, [SCRIPT, "finalize"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      BATCH_COUNT: "1",
      BATCH_RESULTS_DIR: "",
      GH_LOG: ghLog,
      GH_TOKEN: "stub",
      GITHUB_OUTPUT: "",
      GITHUB_RUN_ID: "7",
      REPOSITORIES: JSON.stringify([repo]),
      RUNNER_TEMP: temp,
      STANDARDS_CONFIG_SHA: "hash",
      STATE_FILE: "",
      STATE_OUTPUT_FILE: stateFile,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    fs.readFileSync(ghLog, "utf8").trim(),
    `run download 7 --pattern fleet-audit-batch-* --dir ${path.join(temp, "fleet-audit-downloaded")}`,
  );
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as Record<string, unknown>;
  assert.equal(state.standardsConfigHash, "hash");
  assert.deepEqual(state.passed, { ok: "s1" });
});

test("audit-fleet.ts run-batch fails without flagging a repository that cannot be cloned", (t) => {
  const temp = makeTemp(t, "audit-fleet-test-");
  writeStub(path.join(temp, "bin"), "gh", ["exit 1"]);
  const { result, failedChecks } = runSampleBatch(temp, {});
  assert.equal(result.status, 1);
  assert.deepEqual(failedChecks, [[]]);
  assert.match(result.stdout, /::error::sample: audit execution failed: .*\n::endgroup::/su);
});

test("audit-fleet.ts run-batch passes a repository that every check finds clean", (t) => {
  const run = runBatchWithStubs(t, { audit: CLEAN_STUB, pins: CLEAN_STUB });
  assert.equal(run.exitCode, 0, run.stderr);
  assert.deepEqual(run.failedChecks, []);
});

test("audit-fleet.ts run-batch flags a repository for each check that reports findings", (t) => {
  const run = runBatchWithStubs(t, { audit: AUDIT_FINDING_STUB, pins: PIN_FINDING_STUB });
  assert.equal(run.exitCode, 1, run.stderr);
  assert.deepEqual(run.failedChecks, ["Audit with zizmor", "Check action pins"]);
  assert.deepEqual(run.flagged, ["sample"]);
});

test("audit-fleet.ts run-batch fails without flagging a repository when zizmor itself fails", (t) => {
  const run = runBatchWithStubs(t, {
    audit: ["echo 'audit tool error' >&2", "exit 1"],
    pins: ["echo 'pin tool error' >&2", "exit 1"],
  });
  assert.equal(run.exitCode, 1);
  assert.deepEqual(run.failedChecks, []);
  assert.deepEqual(run.flagged, []);
  assert.match(run.stderr, /audit tool error/u);
  assert.match(run.stderr, /pin tool error/u);
});

test("audit-fleet.ts run-batch fails without flagging a repository when zizmor output is unreadable", (t) => {
  const run = runBatchWithStubs(t, {
    audit: ["printf '[{'", "exit 14"],
    pins: ["printf '[{'", "exit 14"],
  });
  assert.equal(run.exitCode, 1);
  assert.deepEqual(run.failedChecks, []);
  assert.deepEqual(run.flagged, []);
});

test("audit-fleet.ts run-batch still flags pin findings when the online audit fails", (t) => {
  const run = runBatchWithStubs(t, { audit: ["exit 1"], pins: PIN_FINDING_STUB });
  assert.equal(run.exitCode, 1);
  assert.deepEqual(run.failedChecks, ["Check action pins"]);
  assert.deepEqual(run.flagged, ["sample"]);
});

test("audit-fleet.ts run-batch still runs the pin sweep when the audit report has the wrong shape", (t) => {
  for (const report of ["null", "{}", "[null]"]) {
    const run = runBatchWithStubs(t, { audit: [`printf '${report}'`], pins: PIN_FINDING_STUB });
    assert.equal(run.exitCode, 1, report);
    assert.deepEqual(run.failedChecks, ["Check action pins"], report);
    assert.deepEqual(run.flagged, ["sample"], report);
  }
});

const UNGROUPED_DEPENDABOT = COMPLIANT_DEPENDABOT.replace(/^ {4}groups:.*\n/mu, "");

test("audit-fleet.ts run-batch flags a repository whose Dependabot settings break the policy", (t) => {
  const run = runBatchWithStubs(t, {
    audit: CLEAN_STUB,
    pins: CLEAN_STUB,
    dependabot: UNGROUPED_DEPENDABOT,
  });
  assert.equal(run.exitCode, 1, run.stderr);
  assert.deepEqual(run.failedChecks, [DEPENDABOT_CHECK]);
  assert.deepEqual(run.flagged, ["sample"]);
  assert.match(run.stdout, /::error::\.github\/dependabot\.yml#npm:\/: groups-missing: a groups/u);
  assert.match(run.stdout, /Fix: .+--root .+is not a fix\./u);
});

test("audit-fleet.ts run-batch flags a review-only policy entry whose directory Dependabot no longer updates", (t) => {
  const policy = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "components/dependabot-policy/policy.json"), "utf8"),
  ) as {
    autoMerge: { reviewOnly: { repository: string; ecosystem: string; directory: string }[] };
  };
  for (const { repository, ecosystem, directory } of policy.autoMerge.reviewOnly) {
    const run = runBatchWithStubs(t, {
      audit: CLEAN_STUB,
      pins: CLEAN_STUB,
      dependabot: COMPLIANT_DEPENDABOT.replace("directory: /", "directory: /uncovered"),
      repository: path.posix.basename(repository),
    });
    assert.deepEqual(run.failedChecks, [DEPENDABOT_CHECK], repository);
    const location = `::error::.github/dependabot.yml#${ecosystem}:${directory}`;
    assert.ok(run.stdout.includes(`${location}: review-only-directory-unused: `), run.stdout);
  }
});

test("audit-fleet.ts run-batch flags a repository whose Dependabot settings are unreadable", (t) => {
  const run = runBatchWithStubs(t, { audit: CLEAN_STUB, pins: CLEAN_STUB, dependabot: "value: [" });
  assert.equal(run.exitCode, 1);
  assert.deepEqual(run.failedChecks, [DEPENDABOT_CHECK]);
  assert.deepEqual(run.flagged, ["sample"]);
  assert.match(run.stdout, /::error::\.github\/dependabot\.yml or .+: unreadable-settings: /u);
  assert.match(run.stdout, /Fix: .+--root .+is not a fix\./u);
  assert.match(run.stdout, /not valid YAML/u);
});

test("audit-fleet.ts run-batch fails without flagging a repository when the Dependabot analyzer is broken", (t) => {
  const run = runBatchWithStubs(t, {
    audit: CLEAN_STUB,
    pins: CLEAN_STUB,
    nodeOptions: `--import=data:text/javascript,${encodeURIComponent('if (process.argv[1]?.endsWith("dependabot-policy.mjs")) process.exit(2);')}`,
  });
  assert.equal(run.exitCode, 1);
  assert.deepEqual(run.failedChecks, []);
  assert.deepEqual(run.flagged, []);
  assert.match(run.stdout, /exited 2 without a verdict, also on standards itself\. Fix: /u);
});

test("audit-fleet.ts run-batch has zizmor read tracked files that a .gitignore names", (t) => {
  const run = runBatchWithStubs(t, {
    audit: [
      'case " $* " in *" --collect=all "*) ;; *) echo "[]"; exit 0 ;; esac',
      ...AUDIT_FINDING_STUB,
    ],
    pins: [
      'case " $* " in *" --collect=all "*) ;; *) echo "[]"; exit 0 ;; esac',
      ...PIN_FINDING_STUB,
    ],
  });
  assert.deepEqual(run.failedChecks, ["Audit with zizmor", "Check action pins"]);
});

test("maintenance-audit-fleet.yml lists the installation with a token that reads only metadata", () => {
  const file = ".github/workflows/maintenance-audit-fleet.yml";
  const { jobs } = parseYaml(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
  const step = jobs["collect-repositories"].steps.find(
    ({ id }: { id?: string }) => id === "app-token",
  );
  const access = Object.entries(step.with).filter(([input]) =>
    /^(?:permission-|skip-token-revoke$)/u.test(input),
  );
  assert.deepEqual(
    access,
    [["permission-metadata", "read"]],
    `${file}: step app-token of job collect-repositories may only read metadata, and its token must be revoked after the job, because it reaches the whole installation and .github/zizmor-local.yaml ignores this step. Fix: set permission-metadata: read as its only permission and leave out skip-token-revoke. A step that needs more access gets its own token with repositories set. Not a fix: changing this test.`,
  );
});
