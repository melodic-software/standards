import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { after, test } from "node:test";

import { removeBiomePlugins, SHARED_CHECKS } from "./check-callers.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const POLICY = "components/policy-ratchets/policy.json";
const ENGINE = "components/policy-ratchets/check-policy-ratchets.mjs";
const CALLER_WORKFLOW = `on: pull_request
jobs:
  checks:
    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@main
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
commitFiles(path.join(remotes, "octo/caller.git"), {
  ".github/workflows/pr.yml": CALLER_WORKFLOW,
});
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

const ratchetSources = SHARED_CHECKS.find(({ name }) => name === "policy-ratchets")?.sources ?? [];
const standards = path.join(work, "standards");
for (const source of ratchetSources) {
  fs.cpSync(path.join(ROOT, source), path.join(standards, source), { recursive: true });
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
  return spawnSync(process.execPath, [path.join(import.meta.dirname, "check-callers.ts")], {
    cwd: standards,
    encoding: "utf8",
    env: {
      ...process.env,
      BASE_REF: "refs/heads/main",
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
    alsoChange: { "components/policy-ratchets/lib/new.mjs": "" },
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
      ".github/actions/check-static-analysis/run.mjs": `export const runStaticAnalysisCheck = () => (${result});`,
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
  { name: "ruff", ruleFile: "components/ruff/ruff-complexity.toml", ruleId: "C901" },
  {
    name: "golangci",
    ruleFile: "components/go-analysis/golangci-complexity.yml",
    ruleId: "gocyclo",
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
      ".github/actions/check-static-analysis/run.mjs": `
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
    commitFiles(repo, { [ruleFile]: "# base\n" });
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    commitFiles(repo, { [ruleFile]: "# STRICT\n" });

    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "check-callers.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          BASE_REF: "refs/heads/main",
          CI_WORKFLOWS_DIR: fakeCi,
          GITHUB_REPOSITORY: "octo/standards",
          GITHUB_REPOSITORY_OWNER: "octo",
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: `url.file://${remotes}/.insteadOf`,
          GIT_CONFIG_VALUE_0: "https://github.com/",
          PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
          REPOSITORIES: "octo/standards octo/caller octo/clean",
          RUNNER_TEMP: work,
        },
      },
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

test("a tool switched off by a caller's automation.json yields zero findings instead of failing", async (t) => {
  const caller = commitFiles(path.join(work, "ty-disabled-caller"), { "app.py": "x = 1\n" });
  const findBlocking = SHARED_CHECKS.find(({ name }) => name === "ty")?.findBlocking;
  const { CI_WORKFLOWS_DIR: before } = process.env;
  t.after(() => {
    if (before === undefined) delete process.env.CI_WORKFLOWS_DIR;
    else process.env.CI_WORKFLOWS_DIR = before;
  });
  const ciWorkflows = commitFiles(path.join(work, "ci-disabled-tool"), {
    ".github/actions/check-static-analysis/run.mjs": `
export const resolveActiveStaticAnalysisTools = () => [];
export const runStaticAnalysisCheck = () => undefined;
`,
  });
  process.env.CI_WORKFLOWS_DIR = ciWorkflows;
  assert.deepEqual(await findBlocking?.(ROOT, caller), []);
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
  });
  assert.deepEqual(probeFor({ "ruff.toml": "# changed\n" }, "ruff"), {
    "needs-uv": "true",
    "needs-go": "false",
    "needs-golangci": "false",
    "needs-hadolint": "false",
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
    },
  );
});
