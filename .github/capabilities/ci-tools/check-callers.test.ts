import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { after, type TestContext, test } from "node:test";
import { gzipSync } from "node:zlib";

import { resolveCiWorkflowsCheckout } from "../fleet-audit/fleet-plan.ts";
import { removeBiomePlugins, SHARED_CHECKS } from "./check-callers.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const POLICY = "components/policy-ratchets/policy.json";
const ENGINE = "components/policy-ratchets/check-policy-ratchets.mjs";
const CHECK_DEFAULTS = "components/check-defaults/check-defaults.json";
const VOCABULARY = "components/github-actions-conventions/vocabulary.json";
const STATIC_ANALYSIS = ".github/actions/check-static-analysis/run.mjs";
const CALLER_WORKFLOW = `on: pull_request
jobs:
  checks:
    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1
  build:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    steps:
      - run: |
          echo one
          echo two
`;

const work = fs.mkdtempSync(path.join(os.tmpdir(), "check-callers-test-"));
after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const identity = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.com"];
  const settings = [...identity, "-c", "commit.gpgsign=false"];
  execFileSync("git", [...settings, ...args], { cwd, stdio: "pipe" });
}

function commitFiles(directory: string, files: Readonly<Record<string, string>>): string {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(directory, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  git(directory, "init", "--quiet", "--initial-branch=main");
  git(directory, "add", "--all");
  git(directory, "commit", "--quiet", "--message=fixture");
  return directory;
}

const remotes = path.join(work, "remotes");
commitFiles(path.join(remotes, "octo/caller.git"), { ".github/workflows/pr.yml": CALLER_WORKFLOW });
commitFiles(path.join(remotes, "octo/clean.git"), {
  ".github/workflows/pr.yml": CALLER_WORKFLOW.replace("          echo two\n", ""),
});
commitFiles(path.join(remotes, "octo/no-caller.git"), {
  ".github/workflows/pr.yml": CALLER_WORKFLOW.replace("run-checks.yml", "other.yml"),
});

commitFiles(path.join(remotes, "octo/unreadable.git"), {
  ".github/workflows/pr.yml": CALLER_WORKFLOW,
  "automation.json": "{ not json",
});

const bin = path.join(work, "bin");
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "gh"), '#!/bin/sh\nprintf "%s\\n" $REPOSITORIES\n', {
  mode: 0o755,
});

function copySources(check: string, directory: string): string {
  for (const source of SHARED_CHECKS.find(({ name }) => name === check)?.sources ?? []) {
    fs.cpSync(path.join(ROOT, source), path.join(directory, source), {
      recursive: true,
      filter: (file) => path.basename(file) !== "node_modules",
    });
  }
  return directory;
}

const standards = copySources("policy-ratchets", path.join(work, "standards"));

const answerOptions = (options: string): Record<string, string> => ({
  ".github/actions/resolve-run-checks-options/resolve.ts": `export const resolveRunChecksOptions = ({ checkDefaults }) => (${options});`,
  ".github/actions/resolve-run-checks-options/check-defaults.ts": `import fs from "node:fs";
export const readCheckDefaults = (root) => JSON.parse(fs.readFileSync(\`\${root}/${CHECK_DEFAULTS}\`, "utf8"));`,
});

function runCheck(cwd: string, repositories: string, ciWorkflows = "") {
  return spawnSync(process.execPath, [path.join(import.meta.dirname, "check-callers.ts")], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      BASE_REF: "refs/heads/main",
      CI_WORKFLOWS_DIR: ciWorkflows,
      GITHUB_REPOSITORY: "octo/standards",
      GITHUB_REPOSITORY_OWNER: "octo",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.file://${remotes}/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/",
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
      REPOSITORIES: repositories,
      RUNNER_TEMP: work,
    },
  });
}

function writePolicy(maxWorkflowLines: number): Record<string, string> {
  const policy = JSON.parse(fs.readFileSync(path.join(ROOT, POLICY), "utf8")) as object;
  return { [POLICY]: JSON.stringify({ ...policy, maxWorkflowLines }) };
}

function compare(options: {
  readonly before: number;
  readonly now: number;
  readonly repositories: string;
  readonly alsoChange?: Readonly<Record<string, string>>;
  readonly enginesOnBothSides?: string;
}) {
  const { before, now, repositories, enginesOnBothSides } = options;
  const engine = enginesOnBothSides === undefined ? {} : { [ENGINE]: enginesOnBothSides };
  const alsoChange =
    enginesOnBothSides === undefined
      ? (options.alsoChange ?? {})
      : { [ENGINE]: `${enginesOnBothSides}\n` };
  commitFiles(standards, {
    ...writePolicy(before),
    ...engine,
    "README.md": `${String(before)}${now}${repositories}`,
  });
  git(standards, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitFiles(standards, { ...writePolicy(now), "README.md": "changed", ...alsoChange });
  return runCheck(standards, repositories);
}

test("a rule that blocks more in a caller fails and names the caller and the rule", () => {
  const repositories = "octo/standards octo/caller octo/clean octo/no-caller";
  const { status, stdout, stderr } = compare({ before: 11, now: 10, repositories });
  assert.equal(status, 1, stderr);
  assert.match(stdout, /octo\/caller: 0 -> 1\n {2}max-workflow-lines: 0 -> 1/u);
  assert.match(stdout, /octo\/clean: 0 -> 0/u);
  assert.match(stdout, /^::error .* in octo\/caller, listed above/mu);
  assert.doesNotMatch(stdout, /no-caller|octo\/standards/u);
});

test("a caller that is already red passes when the change adds nothing there", () => {
  const { status, stdout, stderr } = compare({
    before: 10,
    now: 10,
    repositories: "octo/caller",
    alsoChange: { "components/policy-ratchets/new.mjs": "" },
  });
  assert.equal(status, 0, stderr);
  assert.match(stdout, /octo\/caller: 1 -> 1/u);
});

test("rules that stop working fail, their repair passes, and rules that work on neither side fail", () => {
  const working = fs.readFileSync(path.join(ROOT, ENGINE), "utf8");
  const broken = compare({
    before: 12,
    now: 12,
    repositories: "octo/caller",
    alsoChange: { [ENGINE]: "process.exit(2);" },
  });
  assert.equal(broken.status, 1, broken.stderr);
  assert.match(broken.stdout, /octo\/caller: 0 -> cannot run/u);

  const repaired = compare({
    before: 12,
    now: 12,
    repositories: "octo/caller",
    alsoChange: { [ENGINE]: working },
  });
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.match(repaired.stdout, /octo\/caller: cannot run .* -> 0/u);

  const useless = compare({
    before: 12,
    now: 12,
    repositories: "octo/caller",
    enginesOnBothSides: "process.stderr.write('a\\n::error::b'); process.exit(2);",
  });
  assert.equal(useless.status, 1, useless.stderr);
  assert.match(useless.stdout, /^::error .* could read no public caller/mu);
  assert.doesNotMatch(useless.stdout, /^::error::b/mu);
});

test("the clean-up drops extended files that the caller does not hold", () => {
  const caller = commitFiles(path.join(work, "biome-outside"), {
    "biome.json": JSON.stringify({ extends: ["../outside.json", "./missing.json", "a-package"] }),
  });
  removeBiomePlugins(caller);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(caller, "biome.json"), "utf8")), {
    extends: [],
  });
});

test("a caller that no version can read gives a warning and does not hide the others", () => {
  const { status, stdout, stderr } = compare({
    before: 12,
    now: 12,
    repositories: "octo/caller octo/unreadable",
    enginesOnBothSides: fs.readFileSync(path.join(ROOT, ENGINE), "utf8"),
  });
  assert.equal(status, 0, stderr);
  assert.match(stdout, /octo\/caller: 0 -> 0/u);
  assert.match(stdout, /^::warning .* could not be compared in octo\/unreadable, /mu);
});

test("a change of another component lists and clones nothing", () => {
  const { status, stdout, stderr } = compare({ before: 12, now: 12, repositories: "octo/absent" });
  assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: "", stderr: "" });
});

test("the Biome check counts the findings of ci-workflows and rejects a result without them", async (t) => {
  const caller = commitFiles(path.join(work, "biome-findings"), { "biome.json": "{}" });
  const findBlocking = SHARED_CHECKS.find(({ name }) => name === "biome")?.findBlocking;
  const { CI_WORKFLOWS_DIR: before } = process.env;
  t.after(() => {
    if (before === undefined) delete process.env.CI_WORKFLOWS_DIR;
    else process.env.CI_WORKFLOWS_DIR = before;
  });
  const checkWith = async (directory: string, result: string) => {
    const ciWorkflows = commitFiles(path.join(work, directory), {
      ...answerOptions('{ biome: "true", "biome-mode": "auto" }'),
      [STATIC_ANALYSIS]: `export const runStaticAnalysisCheck = () => (${result});`,
    });
    process.env.CI_WORKFLOWS_DIR = ciWorkflows;
    return await findBlocking?.(ROOT, caller);
  };
  const finding = { file: "a.ts", rule: "noVar", message: "no var" };
  const found = await checkWith("found", JSON.stringify({ blockingFindings: [finding] }));
  assert.deepEqual(found, [finding]);
  for (const [directory, result] of [
    ["nothing", "undefined"],
    ["renamed", "{ findings: [] }"],
    ["async", "Promise.resolve({ blockingFindings: [] })"],
  ] as const) {
    await assert.rejects(checkWith(directory, result), /no list of blocking findings/u);
  }
});

test("Biome runs no plugin of a caller and keeps the settings that the caller extends", () => {
  const caller = commitFiles(path.join(work, "biome-caller"), {
    "biome.jsonc": `{ "linter": { "enabled": true }, // kept
      "extends": ["./shared/biome.json"], "plugins": ["./plugin.js"],
      "overrides": [{ "includes": ["*.ts"], "plugins": ["./plugin.js"] }] }`,
    "plugin.js": 'throw new Error("plugin ran");',
    "shared/biome.json": JSON.stringify({ plugins: ["../plugin.js"], extends: ["./more.json"] }),
    "shared/more.json": JSON.stringify({ plugins: ["../plugin.js"], linter: { rules: {} } }),
    "nested/biome.json": JSON.stringify({ root: false, plugins: ["../plugin.js"] }),
    "nested/example.ts": "export const example = 1;\n",
  });
  const lint = () =>
    spawnSync(path.join(ROOT, "node_modules/.bin/biome"), ["lint", "nested/example.ts"], {
      cwd: caller,
      encoding: "utf8",
    });
  assert.match(lint().stderr, /plugin ran/u);

  removeBiomePlugins(caller);
  removeBiomePlugins(caller);
  const { status, stderr } = lint();
  assert.equal(status, 0, stderr);
  const read = (file: string): unknown =>
    JSON.parse(fs.readFileSync(path.join(caller, file), "utf8"));
  assert.deepEqual(read("biome.jsonc"), {
    linter: { enabled: true },
    overrides: [{ includes: ["*.ts"] }],
    extends: ["./shared/biome.json"],
  });
  assert.deepEqual(read("shared/biome.json"), { extends: ["./more.json"] });
  assert.deepEqual(read("shared/more.json"), { linter: { rules: {} }, extends: [] });
  assert.equal(fs.existsSync(path.join(caller, "nested/biome.json")), false);
});

const ADDED_STATIC_CHECKS = [
  { name: "ruff", ruleFile: "components/ruff/ruff-complexity.toml", ruleId: "PLR0913" },
  {
    name: "complexipy",
    ruleFile: "components/complexipy/complexipy.toml",
    ruleId: "complexipy/cognitive-complexity",
  },
  {
    name: "golangci",
    ruleFile: "components/go-analysis/golangci-complexity.yml",
    ruleId: "gocognit",
  },
  { name: "ast-grep", ruleFile: "components/ast-grep/sgconfig.yaml", ruleId: "no-foo" },
  { name: "ty", ruleFile: "components/ty/ty.toml", ruleId: "invalid-assignment" },
  { name: "hadolint", ruleFile: ".hadolint.yaml", ruleId: "DL3006" },
  { name: "yamllint", ruleFile: ".yamllint.yaml", ruleId: "line-length" },
] as const;

for (const { name, ruleFile, ruleId } of ADDED_STATIC_CHECKS) {
  test(`changing ${name}'s shared rule file fails when a caller gets a new finding`, () => {
    const repo = path.join(work, `standards-${name}`);
    const fakeCi = commitFiles(path.join(work, `ci-${name}`), {
      ...answerOptions(`{ ${JSON.stringify(name)}: "true", "${name}-mode": "auto" }`),
      [STATIC_ANALYSIS]: `
import fs from "node:fs";
import path from "node:path";
export function runStaticAnalysisCheck({ tool, rootDir, standardsDir }) {
  if (tool !== ${JSON.stringify(name)}) return { blockingFindings: [] };
  const text = fs.readFileSync(path.join(standardsDir, ${JSON.stringify(ruleFile)}), "utf8");
  const isCallerRepo = path.basename(rootDir) === "caller";
  if (isCallerRepo && text.includes("STRICT")) {
    return { blockingFindings: [{ file: "src/app", line: 1, rule: ${JSON.stringify(ruleId)}, message: "new finding" }] };
  }
  return { blockingFindings: [] };
}
`,
    });
    commitFiles(repo, { [ruleFile]: "# base\n", [CHECK_DEFAULTS]: "{}" });
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    commitFiles(repo, { [ruleFile]: "# STRICT\n" });

    const { status, stdout, stderr } = runCheck(
      repo,
      "octo/standards octo/caller octo/clean",
      fakeCi,
    );
    assert.equal(status, 1, stderr);
    assert.match(stdout, new RegExp(`${name} octo/caller: 0 -> 1\\n {2}${ruleId}: 0 -> 1`, "u"));
    assert.match(stdout, new RegExp(`${name} octo/clean: 0 -> 0`, "u"));
    assert.match(
      stdout,
      new RegExp(`^::error title=Callers::The ${name} rules .* in octo/caller, listed above`, "mu"),
    );
  });
}

test("a default mode that becomes enforcing fails when a caller has old findings", () => {
  const repo = path.join(work, "standards-mode");
  const ciWorkflows = commitFiles(path.join(work, "ci-mode"), {
    ...answerOptions('{ ruff: "true", "ruff-mode": checkDefaults.staticAnalysis.mode }'),
    [STATIC_ANALYSIS]: `export const runStaticAnalysisCheck = ({ tool, modesByTool }) => ({
      blockingFindings:
        modesByTool[tool] === "enforcing" ? [{ file: "app.py", code: "F401", message: "old" }] : [],
    });`,
  });
  const setMode = (mode: string) => ({
    [CHECK_DEFAULTS]: JSON.stringify({ staticAnalysis: { mode } }),
  });
  commitFiles(repo, setMode("advisory"));
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitFiles(repo, setMode("enforcing"));

  const { status, stdout, stderr } = runCheck(repo, "octo/caller", ciWorkflows);
  assert.equal(status, 1, stderr);
  assert.match(stdout, /^ruff octo\/caller: 0 -> 1\n {2}F401: 0 -> 1/mu);
  assert.match(stdout, /^::error title=Callers::The ruff rules .* in octo\/caller, listed above/mu);
});

test("a tightened workflow rule fails, and each caller keeps its own exemptions", () => {
  const repo = copySources("naming-lint", path.join(work, "standards-naming"));
  const vocabulary = JSON.parse(fs.readFileSync(path.join(ROOT, VOCABULARY), "utf8")) as {
    readonly exemptions: readonly object[];
    readonly verbs: readonly string[];
  };
  const exemption = {
    path: ".github/workflows/pr.yml",
    repository: "octo/caller",
    rules: ["workflow-filename"],
    reason: "fixture",
  };
  const writeVocabulary = (change: object) => ({
    [VOCABULARY]: JSON.stringify({ ...vocabulary, ...change }),
  });
  commitFiles(repo, writeVocabulary({ exemptions: [...vocabulary.exemptions, exemption] }));
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  const verbs = vocabulary.verbs.filter((verb) => verb !== "build");
  assert.equal(verbs.length, vocabulary.verbs.length - 1);
  commitFiles(repo, writeVocabulary({ verbs }));
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(repo, "node_modules"));

  const { status, stdout, stderr } = runCheck(repo, "octo/caller octo/clean");
  assert.equal(status, 1, stderr);
  const [ofCaller = "", ofClean = ""] = stdout.split(/^naming-lint octo\/clean/mu);
  assert.match(ofCaller, /^ {2}workflow-filename: 0 -> 1, as in \.github\/workflows\/pr\.yml:1/mu);
  assert.match(ofCaller, /^ {2}job-id-verb-first: 1 -> 2/mu);
  assert.match(ofClean, /^ {2}job-id-verb-first: 1 -> 2/mu);
  assert.doesNotMatch(ofClean, /workflow-filename/u);
  assert.match(
    ofClean,
    /^::error .*The naming-lint rules .* in octo\/caller, octo\/clean, listed/mu,
  );
});

for (const [name, rule] of [
  ["workflow-contracts", "reusable-workflow-contract"],
  ["concurrency-policy", "concurrency-missing"],
]) {
  test(`${name} returns its blocking findings for a caller`, async () => {
    const check = SHARED_CHECKS.find((candidate) => candidate.name === name);
    const findings = await check?.findBlocking(ROOT, path.join(remotes, "octo/caller.git"));
    assert.deepEqual(
      findings?.map((finding) => finding.rule),
      [rule],
    );
  });
}

test("language-coverage runs with only its sources and returns the packed file of a caller", async () => {
  const caller = commitFiles(path.join(work, "packed-caller"), { "notes.md": "# Notes\n" });
  fs.writeFileSync(path.join(caller, "data.zip"), gzipSync("packed"));
  git(caller, "add", "--all");
  const onlySources = copySources("language-coverage", path.join(work, "standards-sources"));
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(onlySources, "node_modules"));
  const check = SHARED_CHECKS.find(({ name }) => name === "language-coverage");
  const findings = await check?.findBlocking(onlySources, caller);
  assert.deepEqual(
    findings?.map(({ rule, file }) => [rule, file]),
    [["committed-binary", "data.zip"]],
  );
});

test("the Biome check leaves the reasons in a caller's config for the checks after it", () => {
  commitFiles(path.join(remotes, "octo/explained.git"), {
    ".github/workflows/pr.yml": CALLER_WORKFLOW,
    "biome.jsonc": `{
  "files": {
    "includes": [
      "**",
      // outside-limit: the publisher owns this file: https://example.com/
      "!data/published.js"
    ]
  }
}
`,
    "data/published.js": "export {};\n",
  });
  const repo = copySources("language-coverage", path.join(work, "standards-explained"));
  const otherTools =
    '"ruff", "complexipy", "golangci", "ast-grep", "ty", "hadolint", "yamllint", "zizmor"';
  const ciWorkflows = commitFiles(path.join(work, "ci-explained"), {
    ...answerOptions(
      `{ biome: "true", "biome-mode": "auto", ...Object.fromEntries([${otherTools}].map((tool) => [tool, "false"])) }`,
    ),
    [STATIC_ANALYSIS]: "export const runStaticAnalysisCheck = () => ({ blockingFindings: [] });",
  });
  commitFiles(repo, { [CHECK_DEFAULTS]: "{}" });
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitFiles(repo, { [CHECK_DEFAULTS]: "{ }" });
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(repo, "node_modules"));

  const { status, stdout, stderr } = runCheck(repo, "octo/explained", ciWorkflows);
  assert.match(stdout, /^biome octo\/explained: 0 -> 0$/mu);
  assert.match(stdout, /^language-coverage octo\/explained: 0 -> 0$/mu);
  assert.equal(status, 0, stderr);
});

test("a tool that a caller switched off has no findings, and an option that ci-workflows renamed is an error", async (t) => {
  const caller = commitFiles(path.join(work, "ty-disabled-caller"), { "app.py": "x = 1\n" });
  const findBlocking = SHARED_CHECKS.find(({ name }) => name === "ty")?.findBlocking;
  const { CI_WORKFLOWS_DIR: before } = process.env;
  t.after(() => {
    if (before === undefined) delete process.env.CI_WORKFLOWS_DIR;
    else process.env.CI_WORKFLOWS_DIR = before;
  });
  const checkWith = async (directory: string, options: string) => {
    process.env.CI_WORKFLOWS_DIR = commitFiles(path.join(work, directory), {
      ...answerOptions(options),
      [STATIC_ANALYSIS]: "export const runStaticAnalysisCheck = () => ({ blockingFindings: [] });",
    });
    return await findBlocking?.(ROOT, caller);
  };
  assert.deepEqual(await checkWith("ci-disabled-tool", '{ ty: "false" }'), []);
  await assert.rejects(checkWith("ci-renamed-switch", "{}"), /no switch and mode for ty/u);
  await assert.rejects(
    checkWith("ci-renamed-mode", '{ ty: "true" }'),
    /no switch and mode for ty/u,
  );
});

test("--probe emits only the tool setup flags required by changed rule files", () => {
  const probeFor = (files: Readonly<Record<string, string>>, tag: string) => {
    const repo = path.join(work, `probe-${tag}`);
    const outFile = path.join(work, `probe-${tag}.out`);
    commitFiles(repo, { "README.md": "base\n" });
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    commitFiles(repo, files);
    const { status, stderr } = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "check-callers.ts"), "--probe"],
      {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, BASE_REF: "refs/heads/main", GITHUB_OUTPUT: outFile },
      },
    );
    assert.equal(status, 0, stderr);
    return Object.fromEntries(
      fs
        .readFileSync(outFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("=")),
    );
  };

  assert.deepEqual(probeFor({ "README.md": "changed\n" }, "none"), {
    "needs-uv": "false",
    "needs-go": "false",
    "needs-golangci": "false",
    "needs-hadolint": "false",
    "needs-zizmor": "false",
  });
  assert.deepEqual(probeFor({ "ruff.toml": "# changed\n" }, "ruff"), {
    "needs-uv": "true",
    "needs-go": "false",
    "needs-golangci": "false",
    "needs-hadolint": "false",
    "needs-zizmor": "false",
  });
  assert.deepEqual(
    probeFor(
      { "components/go-analysis/golangci-complexity.yml": "version: '2'\n", ".hadolint.yaml": "" },
      "go-hado",
    ),
    {
      "needs-uv": "false",
      "needs-go": "true",
      "needs-golangci": "true",
      "needs-hadolint": "true",
      "needs-zizmor": "false",
    },
  );
  assert.deepEqual(probeFor({ ".github/zizmor.yaml": "rules: {}\n" }, "zizmor"), {
    "needs-uv": "false",
    "needs-go": "false",
    "needs-golangci": "false",
    "needs-hadolint": "false",
    "needs-zizmor": "true",
  });
  assert.deepEqual(probeFor({ [CHECK_DEFAULTS]: "{}" }, "defaults"), {
    "needs-uv": "true",
    "needs-go": "true",
    "needs-golangci": "true",
    "needs-hadolint": "true",
    "needs-zizmor": "true",
  });
});

const AUTOMATION_EVENT = ".github/workflows/on-automation-event.yml";
const startAfter = (workflow: string): string => `name: Follow
on:
  workflow_run:
    workflows: [${workflow}]
    types: [completed]
permissions: {}
jobs:
  follow:
    name: Follow
    permissions:
      contents: read
    uses: melodic-software/ci-workflows/.github/workflows/follow.yml@v1
`;
const callRunChecks = (options: Readonly<Record<string, unknown>>): string => `name: PR
on: pull_request
permissions: {}
concurrency:
  group: pr-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  checks:
    name: Checks
    permissions:
      contents: read
    uses: $/.github/workflows/run-checks.yml
    with:
      options-json: '${JSON.stringify(options)}'
  other-repository:
    name: Other Repository
    permissions:
      contents: read
    uses: $/.github/workflows/run-checks.yml
    with:
      repository: octo/clean
`;
const ignoreTriggers = (files: readonly string[], days = 7): string => `rules:
  dependabot-cooldown:
    config:
      days: ${String(days)}
  dangerous-triggers:
    ignore:
${files.map((file) => `      - ${file}\n`).join("")}  unpinned-uses:
    config:
      policies:
        "*": ref-pin
`;

commitFiles(path.join(remotes, "octo/automated.git"), {
  ".github/workflows/pr.yml": callRunChecks({ "zizmor-paths": ".github" }),
  [AUTOMATION_EVENT]: startAfter("PR"),
  "fixtures/action.yml": "runs:\n  using: broken\n",
});
commitFiles(path.join(remotes, "octo/already-red.git"), {
  ".github/workflows/pr.yml": callRunChecks({}),
  ".github/workflows/a-known-finding.yml": startAfter("PR"),
  [AUTOMATION_EVENT]: startAfter("PR"),
});

function changeZizmorConfig(name: string, before: string, now: string, repositories: string) {
  const repo = path.join(work, `standards-zizmor-${name}`);
  const config = ".github/zizmor.yaml";
  const defaults = fs.readFileSync(path.join(ROOT, CHECK_DEFAULTS), "utf8");
  commitFiles(repo, { [config]: before, [CHECK_DEFAULTS]: defaults });
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitFiles(repo, { [config]: now });
  return runCheck(repo, repositories, resolveCiWorkflowsCheckout(ROOT));
}

const KEPT = "on-pull-request-unblock.yml";
const WITH_EXCEPTION = ignoreTriggers([KEPT, path.basename(AUTOMATION_EVENT)]);
const WITHOUT_EXCEPTION = ignoreTriggers([KEPT]);

test("a zizmor exception removed while a caller has the file fails and names repository, file and rule", () => {
  const { status, stdout, stderr } = changeZizmorConfig(
    "removed",
    WITH_EXCEPTION,
    WITHOUT_EXCEPTION,
    "octo/automated octo/already-red",
  );
  assert.equal(status, 1, stderr);
  assert.match(
    stdout,
    /^zizmor octo\/automated: 0 -> 1\n {2}dangerous-triggers: 0 -> 1, as in \.github\/workflows\/on-automation-event\.yml:3: /mu,
  );
  assert.match(
    stdout,
    /^zizmor octo\/already-red: 1 -> 2\n {2}dangerous-triggers: 1 -> 2, as in \.github\/workflows\/on-automation-event\.yml:3: /mu,
  );
  assert.match(
    stdout,
    /^::error title=Callers::The zizmor rules .* in octo\/already-red, octo\/automated, listed above/mu,
  );
});

test("an added zizmor exception passes", () => {
  const { status, stdout, stderr } = changeZizmorConfig(
    "added",
    WITHOUT_EXCEPTION,
    WITH_EXCEPTION,
    "octo/automated",
  );
  assert.match(stdout, /^zizmor octo\/automated: 1 -> 0$/mu);
  assert.equal(status, 0, stderr);
});

test("a zizmor finding that both configurations give passes", () => {
  const { status, stdout, stderr } = changeZizmorConfig(
    "unchanged",
    WITHOUT_EXCEPTION,
    ignoreTriggers([KEPT], 8),
    "octo/automated",
  );
  assert.match(stdout, /^zizmor octo\/automated: 1 -> 1$/mu);
  assert.equal(status, 0, stderr);
});

function useRealCiWorkflows(t: TestContext): void {
  const { CI_WORKFLOWS_DIR: before } = process.env;
  t.after(() => {
    if (before === undefined) delete process.env.CI_WORKFLOWS_DIR;
    else process.env.CI_WORKFLOWS_DIR = before;
  });
  process.env.CI_WORKFLOWS_DIR = resolveCiWorkflowsCheckout(ROOT);
}

test("a default that ci-workflows does not know stops the check, as it would stop every caller", async (t) => {
  useRealCiWorkflows(t);
  const findBlocking = SHARED_CHECKS.find(({ name }) => name === "zizmor")?.findBlocking;
  const caller = commitFiles(path.join(work, "unknown-default-caller"), {
    ".github/workflows/pr.yml": callRunChecks({ zizmor: false }),
  });
  const withDefaults = (name: string, more: Readonly<Record<string, unknown>>): string => {
    const defaults = JSON.parse(fs.readFileSync(path.join(ROOT, CHECK_DEFAULTS), "utf8")) as {
      readonly runChecks: object;
    };
    const runChecks = { ...defaults.runChecks, ...more };
    return commitFiles(path.join(work, name), {
      [CHECK_DEFAULTS]: JSON.stringify({ ...defaults, runChecks }),
    });
  };
  assert.deepEqual(await findBlocking?.(withDefaults("known-default", {}), caller), []);
  await assert.rejects(
    async () => await findBlocking?.(withDefaults("unknown-default", { newCheck: true }), caller),
    /runChecks\.newCheck is not a key that check-defaults\.ts knows/u,
  );
});

test("zizmor follows the switch, the threshold and the own exceptions of a caller", async (t) => {
  useRealCiWorkflows(t);
  const findBlocking = SHARED_CHECKS.find(({ name }) => name === "zizmor")?.findBlocking;
  const findRules = async (
    name: string,
    options: Readonly<Record<string, unknown>>,
    files: Readonly<Record<string, string>> = {},
  ) => {
    const caller = commitFiles(path.join(work, `zizmor-${name}`), {
      ".github/workflows/pr.yml": callRunChecks(options),
      [AUTOMATION_EVENT]: `${startAfter("PR")}  build:
    name: Build
    permissions:
      contents: read
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
`,
      ...files,
    });
    const findings = await findBlocking?.(ROOT, caller);
    return findings?.map(({ rule }) => rule).sort();
  };
  const overlay = `rules:
  dangerous-triggers:
    ignore:
      - on-automation-event.yml
`;
  assert.deepEqual(await findRules("low", {}), ["artipacked", "dangerous-triggers"]);
  assert.deepEqual(await findRules("high", { "zizmor-fail-on-severity": "high" }), [
    "dangerous-triggers",
  ]);
  assert.deepEqual(await findRules("never", { "zizmor-fail-on-severity": "never" }), []);
  assert.deepEqual(await findRules("off", { zizmor: false }), []);
  assert.deepEqual(await findRules("own", {}, { ".github/zizmor.yaml": overlay }), ["artipacked"]);
  await assert.rejects(findRules("wrong", { "zizmor-fail-on-severity": "none" }), /none/u);
});
