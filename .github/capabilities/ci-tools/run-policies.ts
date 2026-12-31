import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const TEST_GIT_SETTINGS = "harness/shell/with-test-git-settings.sh";
const NODE_TEST = ["node", "--test", "--test-reporter=./harness/test-reporter.mjs"];

export interface ParallelCommandTask {
  readonly label: string;
  readonly cmd: string;
  readonly args: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
}

export interface ParallelCommandResult {
  readonly label: string;
  readonly status: number;
  readonly output: string;
}

function run(cmd: string, args: readonly string[], env?: NodeJS.ProcessEnv): void {
  execFileSync(cmd, [...args], {
    stdio: "inherit",
    env: env ? { ...process.env, ...env } : process.env,
  });
}

function defaultConcurrency(): number {
  const cpus = typeof os.availableParallelism === "function" ? os.availableParallelism() : 4;
  return Math.max(1, Math.min(cpus, 6));
}

function runOneBuffered(task: ParallelCommandTask): Promise<ParallelCommandResult> {
  return new Promise((resolve) => {
    const child = spawn(task.cmd, [...task.args], {
      env: task.env ? { ...process.env, ...task.env } : process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: string[] = [];
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => chunks.push(chunk));
    child.stderr?.on("data", (chunk: string) => chunks.push(chunk));
    child.on("error", (error) => {
      chunks.push(`${error.message}\n`);
      resolve({ label: task.label, status: 1, output: chunks.join("") });
    });
    child.on("close", (code) => {
      resolve({ label: task.label, status: code ?? 1, output: chunks.join("") });
    });
  });
}

export async function runCommandsParallel(
  tasks: readonly ParallelCommandTask[],
  maxConcurrency = defaultConcurrency(),
): Promise<ParallelCommandResult[]> {
  const limit = Math.max(1, Math.min(maxConcurrency, tasks.length || 1));
  const results = new Array<ParallelCommandResult>(tasks.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < tasks.length) {
      const index = cursor;
      cursor += 1;
      const task = tasks[index];
      if (!task) continue;
      results[index] = await runOneBuffered(task);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

async function runParallelChecked(tasks: readonly ParallelCommandTask[]): Promise<void> {
  const results = await runCommandsParallel(tasks);
  const failures: string[] = [];
  for (const result of results) {
    if (result.status === 0) {
      process.stdout.write(`ok: ${result.label}\n`);
    } else {
      failures.push(result.label);
      process.stderr.write(`::group::FAIL ${result.label} (exit ${String(result.status)})\n`);
      process.stderr.write(result.output);
      process.stderr.write("::endgroup::\n");
    }
  }
  if (failures.length > 0) {
    throw new Error(`Parallel suite failed (${String(failures.length)}): ${failures.join(", ")}`);
  }
}

async function installPolicyDeps(): Promise<void> {
  const packages = [
    "components/runner-policy",
    "components/concurrency-policy",
    "components/dependabot-policy",
    "components/pr-convention-policy",
    "components/github-actions-conventions",
    "distribution",
  ];
  const tasks: ParallelCommandTask[] = [
    { label: "root", cmd: "npm", args: ["ci", "--no-audit", "--no-fund"] },
    ...packages.map((pkg) => ({
      label: pkg,
      cmd: "npm",
      args: ["ci", "--prefix", pkg, "--ignore-scripts", "--no-audit", "--no-fund"],
    })),
  ];
  await runParallelChecked(tasks);
}

async function runPolicySuites(): Promise<void> {
  const scripts = [
    "test:runner-policy",
    "lint:runner-policy",
    "test:concurrency-policy",
    "lint:concurrency-policy",
    "test:dependabot-policy",
    "lint:dependabot-policy",
    "test:vendor-module-purity",
    "test:shared-files",
    "test:global-agent-instructions",
    "test:global-agent-settings",
    "test:preflight-providers",
    "test:issue-templates",
    "lint:issue-templates",
    "test:contract-docs",
    "lint:contract-docs",
    "test:bidi-unicode",
    "lint:bidi-unicode",
    "test:repo-contracts",
    "lint:repo-contracts",
    "test:biome-hooks",
    "test:literal-ban-policy",
    "lint:literal-ban-policy",
    "test:glossary-policy",
    "lint:glossary-policy",
    "test:adr-policy",
    "lint:adr-policy",
    "test:catalogs",
    "lint:catalogs",
  ];
  await runParallelChecked(
    scripts.map((script) => ({ label: script, cmd: "npm", args: ["run", "--silent", script] })),
  );
}

export function baseRefArguments(baseRef: string): string[] {
  const branch = baseRef.trim().replace(/^refs\/heads\//u, "");
  return branch === "" ? [] : ["--", "--base-ref", `origin/${branch}`];
}

function runMaxFileLines(): void {
  run("npm", ["run", "test:max-file-lines"]);
  run("npm", ["run", "lint:max-file-lines", ...baseRefArguments(process.env.BASE_REF ?? "")]);
}

function runMarkdownExistence(): void {
  run("npm", ["run", "test:markdown-existence"]);
  run("npm", ["run", "lint:markdown-existence", ...baseRefArguments(process.env.BASE_REF ?? "")]);
}

function runPolicyRatchets(): void {
  run("npm", ["run", "test:policy-ratchets"]);
  run("npm", ["run", "lint:policy-ratchets", ...baseRefArguments(process.env.BASE_REF ?? "")]);
}

function runNamingLintSummary(): number {
  const reportPath = path.join(process.env.RUNNER_TEMP || "/tmp", "naming-lint.txt");
  const res = spawnSync(
    "npm",
    ["run", "--silent", "lint:github-actions-conventions", "--", "--format", "text"],
    { encoding: "utf8" },
  );
  const output = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  fs.writeFileSync(reportPath, output, "utf8");
  process.stdout.write(output);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### naming-lint (enforcing)\n\`\`\`text\n${output.trimEnd()}\n\`\`\`\n`,
      "utf8",
    );
  }
  return res.status ?? 1;
}

function runRepoHygieneTests(): void {
  run("bash", [
    "harness/shell/run-tests.sh",
    "components/editorconfig-checker/editorconfig-checker.test.sh",
    "components/gitleaks/gitleaks.test.sh",
    "components/hadolint/hadolint.test.sh",
    "components/lefthook/security.test.sh",
    "components/typos/typos.test.sh",
    "components/yamllint/yamllint.test.sh",
    "components/comment-hygiene/comment-hygiene.test.sh",
  ]);
}

function runCloudTests(): void {
  run("bash", [
    "harness/shell/run-tests.sh",
    "components/cloud-environment/setup.test.sh",
    "components/cloud-environment/vault-exec.test.sh",
    "components/cloud-environment/pages-publish.test.sh",
  ]);
}

function runCommitConventionTests(): void {
  run("bash", [
    "harness/shell/run-tests.sh",
    "components/commit-convention/commit-convention.test.sh",
  ]);
}

function runGitHubActionsLane(): number {
  run("bash", [
    "harness/shell/run-tests.sh",
    "components/actionlint/actionlint.test.sh",
    "components/zizmor/zizmor.test.sh",
    "components/zizmor/sweep.test.sh",
    "components/zizmor/file-issues.test.sh",
  ]);
  run("npm", ["run", "test:workflow-callers"]);
  run("npm", ["run", "lint:workflow-callers"]);
  run("npm", ["run", "test:distributed-workflows"]);
  run("npm", ["run", "lint:distributed-workflows"]);
  run("npm", ["run", "test:github-actions-conventions"]);
  return runNamingLintSummary();
}

function runDistributionLane(): void {
  run("bash", [
    "harness/shell/run-tests.sh",
    "distribution/sync-manifest.test.sh",
    "distribution/sync-manifest-live.test.sh",
    "distribution/sync-manifest-dest-overrides.test.sh",
    "distribution/report-waiting-dependabot.test.sh",
  ]);
  run("bash", [
    TEST_GIT_SETTINGS,
    ...NODE_TEST,
    "distribution/compute-sync-targets.test.mjs",
    "distribution/relock-pull-request.test.mjs",
  ]);
  run("bash", ["harness/shell/run-tests.sh", "components/comment-policy/comment-policy.test.sh"]);
  run("bash", [
    TEST_GIT_SETTINGS,
    ...NODE_TEST,
    "components/trusted-actors/trusted-actors.test.mjs",
  ]);
  run("bash", [
    TEST_GIT_SETTINGS,
    ...NODE_TEST,
    "components/check-defaults/check-defaults.test.mjs",
    "components/check-defaults/check-language-coverage.test.mjs",
    "components/command-timing/compare-times.test.mjs",
    "components/command-timing/time-git-hooks.test.mjs",
  ]);
  run("bash", ["distribution/sync-manifest.sh", "validate"]);
  run("npm", ["run", "test:dest-paths"]);
  run("npm", ["run", "lint:dest-paths"]);
}

function runShellLane(): void {
  run("bash", ["harness/shell/run-tests.sh", "components/shellcheck/shellcheck.test.sh"]);
  run("bash", [
    "harness/shell/run-tests.sh",
    "harness/shell/lib.test.sh",
    "harness/shell/with-test-git-settings.test.sh",
    "harness/shell/lefthook-scripts.test.sh",
    "harness/shell/run-tests.test.sh",
  ]);
  run("bash", [
    "harness/shell/run-tests.sh",
    "components/worktree-reap/lib/worktree-facts.test.sh",
    "components/worktree-reap/lib/worktree-run.test.sh",
    "components/worktree-reap/lib/worktree-verdicts.test.sh",
    "components/worktree-reap/lib/worktree-reap-remove.test.sh",
    "components/worktree-reap/worktree-claim.test.sh",
    "components/worktree-reap/worktree-in-use-decide.test.sh",
    "components/worktree-reap/worktree-recovery.test.sh",
    "components/worktree-reap/worktree-reap-race.test.sh",
    "components/worktree-reap/worktree-reap-hold.test.sh",
    "components/worktree-reap/worktree-reap-discovery-branches.test.sh",
    "components/worktree-reap/prune-gone-branches.test.sh",
    "components/worktree-reap/worktree-reap.test.sh",
    "components/worktree-reap/worktree-retired-clones.test.sh",
  ]);
}

function runMarkdownAndLinksLane(): void {
  run("bash", [
    "harness/shell/run-tests.sh",
    "components/markdownlint/markdownlint.test.sh",
    "components/markdownlint/markdownlint-home.test.sh",
  ]);
  run("bash", [
    "harness/shell/run-tests.sh",
    "components/lychee/lychee.test.sh",
    "components/lychee/private-repo-inventory.test.sh",
  ]);
  run("bash", ["components/lychee/private-repo-inventory.sh", "check", "--config", "lychee.toml"]);
}

function runLefthookLane(): void {
  run("npm", ["ci", "--no-audit", "--no-fund"]);
  const localBin = path.join(process.cwd(), "node_modules", ".bin");
  const env = { PATH: `${localBin}:${process.env.PATH || ""}` };
  run("node", [".github/capabilities/ci-tools/install-tool.ts", "shellcheck"], env);
  run("lefthook", ["validate"], env);
  run(
    "bash",
    [
      TEST_GIT_SETTINGS,
      ...NODE_TEST,
      "components/lefthook/lib/ast-grep-staged.test.mjs",
      "components/lefthook/lib/policy-ratchets-staged.test.mjs",
    ],
    env,
  );
  run(
    "bash",
    [
      "harness/shell/run-tests.sh",
      "components/lefthook/biome-hooks.test.sh",
      "components/lefthook/ci-parity.test.sh",
      "components/lefthook/lefthook-slices.test.sh",
      "components/lefthook/lefthook-srp.test.sh",
      "components/lefthook/lua-slice.test.sh",
      "components/lefthook/missing-tool.test.sh",
      "components/lefthook/pre-push-input.test.sh",
      "components/lefthook/pre-push-preflight.test.sh",
      "components/lefthook/repository-hook-file.test.sh",
      "components/lefthook/shell-files.test.sh",
      "components/lefthook/stated-fix.test.sh",
      "components/lefthook/lib/automation-conventions.test.sh",
      "components/lefthook/guardrails/commit-msg-convention.test.sh",
      "components/lefthook/guardrails/home-folder-rule.test.sh",
      "components/lefthook/guardrails/hook-stdin.test.sh",
      "components/lefthook/guardrails/pre-commit-content-limits.test.sh",
      "components/lefthook/guardrails/pre-commit-content-merges.test.sh",
      "components/lefthook/guardrails/pre-commit-content-names.test.sh",
      "components/lefthook/guardrails/pre-commit-content-tools.test.sh",
      "components/lefthook/guardrails/pre-commit-content.test.sh",
      "components/lefthook/worktree/pre-commit-worktree-guard.test.sh",
      "components/lefthook/guardrails/pre-push-content.test.sh",
      "components/lefthook/guardrails/pre-push-identity.test.sh",
      "components/lefthook/guardrails/refused-text.test.sh",
      "components/lefthook/guardrails/secret-patterns.test.sh",
    ],
    env,
  );
}

const PYTHON_TOOL_PINS = {
  ruff: {
    file: ".github/actions/ruff/action.yml",
    version: /^ {2}version:\n(?: {4}.*\n)*? {4}default: (\d+\.\d+\.\d+)$/mu,
  },
  complexipy: {
    file: ".github/actions/check-static-analysis/tools/complexipy.mjs",
    version: /^const PINNED_COMPLEXIPY_VERSION = "(\d+\.\d+\.\d+)";$/mu,
  },
  ty: {
    file: ".github/actions/check-static-analysis/tools/ty.mjs",
    version: /^const PINNED_TY_VERSION = "(\d+\.\d+\.\d+)";$/mu,
  },
};

export function readPythonToolVersion(
  tool: keyof typeof PYTHON_TOOL_PINS,
  ciWorkflowsDirectory: string,
): string {
  const pin = PYTHON_TOOL_PINS[tool];
  const file = path.join(ciWorkflowsDirectory, pin.file);
  if (ciWorkflowsDirectory && fs.existsSync(file)) {
    const version = pin.version.exec(fs.readFileSync(file, "utf8"))?.[1];
    if (version) return version;
  }
  throw new Error(
    `The ${tool} version comes from ${file}, where it could not be read. Fix: set CI_WORKFLOWS_DIR to a melodic-software/ci-workflows checkout at main. Not a fix: a version written in this repository.`,
  );
}

function installPolicySuiteTools(): void {
  run("node", [".github/capabilities/ci-tools/install-tool.ts", "lychee"]);
  for (const tool of ["ruff", "ty"] as const) {
    const version = readPythonToolVersion(tool, process.env.CI_WORKFLOWS_DIR ?? "");
    run("uv", ["tool", "install", "--force", `${tool}==${version}`]);
  }
}

function runPythonLane(): void {
  const homeBin = path.join(os.homedir(), ".local", "bin");
  for (const tool of ["ruff", "complexipy", "ty"] as const) {
    const version = readPythonToolVersion(tool, process.env.CI_WORKFLOWS_DIR ?? "");
    run("uv", ["tool", "install", "--force", `${tool}==${version}`]);
    run(path.join(homeBin, tool), ["--version"]);
  }
  run("node", [".github/capabilities/ci-tools/install-tool.ts", "scc"]);
  run("uv", ["venv", "/tmp/pygments-venv"]);
  run("uv", [
    "pip",
    "install",
    "--python",
    "/tmp/pygments-venv/bin/python",
    "--only-binary=:all:",
    "--require-hashes",
    "--requirement",
    "components/lefthook/comment-lint/requirements.txt",
  ]);
  const env = { PATH: `/tmp/pygments-venv/bin:${homeBin}:${process.env.PATH || ""}` };
  run(
    "bash",
    [
      TEST_GIT_SETTINGS,
      "python3",
      "-B",
      "harness/run-unittest.py",
      "discover",
      "-s",
      "components/lefthook/comment-lint",
      "-p",
      "test_*.py",
    ],
    env,
  );
  run(
    "bash",
    [
      "harness/shell/run-tests.sh",
      "components/ruff/ruff.test.sh",
      "components/complexipy/complexipy.test.sh",
      "components/ty/ty-hook.test.sh",
      "components/lefthook/comment-lint/comment-lint.test.sh",
      "components/lefthook/comment-lint/comment-lint-reads.test.sh",
      "components/lefthook/comment-lint/comment-lint-ci.test.sh",
      "components/lefthook/comment-lint/comment-settings.test.sh",
      "components/lefthook/comment-lint/resolve-convention-home.test.sh",
    ],
    env,
  );
}

function runDotnetLane(): void {
  run("dotnet", ["--version"]);
  const { tools } = JSON.parse(
    fs.readFileSync("components/csharpier/dotnet-tools.json", "utf8"),
  ) as { tools: { csharpier: { version: string } } };
  const toolDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "csharpier-"));
  run("dotnet", [
    "tool",
    "install",
    "csharpier",
    "--version",
    tools.csharpier.version,
    "--tool-path",
    toolDirectory,
  ]);
  run(
    "bash",
    [
      "harness/shell/run-tests.sh",
      "components/dotnet-analysis/dotnet-analysis.test.sh",
      "components/csharpier/csharpier.test.sh",
    ],
    { PATH: `${toolDirectory}:${process.env.PATH || ""}` },
  );
}

async function runGoLane(): Promise<void> {
  const { resolveToolSpec } = await import("./install-tool.ts");
  const expectedGo = process.env.GO_VERSION || "1.27.5";
  const expectedLint =
    process.env.GOLANGCI_LINT_VERSION || resolveToolSpec("golangci-lint").version;
  run("node", [".github/capabilities/ci-tools/install-tool.ts", "golangci-lint"]);
  run("node", [".github/capabilities/ci-tools/install-tool.ts", "yq"]);
  const goVersion = execFileSync("go", ["env", "GOVERSION"], { encoding: "utf8" }).trim();
  if (goVersion !== `go${expectedGo}`) {
    throw new Error(`Expected go${expectedGo}, got '${goVersion}'`);
  }
  const lintVersion = execFileSync("golangci-lint", ["version"], { encoding: "utf8" });
  if (!lintVersion.includes(`version ${expectedLint}`)) {
    throw new Error(`Expected golangci-lint version ${expectedLint}, got '${lintVersion.trim()}'`);
  }
  run("bash", [
    "harness/shell/run-tests.sh",
    "components/go-analysis/go-analysis.test.sh",
    "components/go-analysis/go-hooks.test.sh",
  ]);
}

async function runValidateAutomationSchema(): Promise<void> {
  const { validateRepoAutomationSchema } = await import("./validate-automation-schema.ts");
  const { CI_WORKFLOWS_DIR: ciWorkflowsDir } = process.env;
  const result = await validateRepoAutomationSchema({ rootDir: process.cwd(), ciWorkflowsDir });
  if (!result.ok) {
    for (const line of result.errors) {
      process.stderr.write(`error: ${line}\n`);
    }
    throw new Error(
      `automation.json failed schema validation (${String(result.errors.length)} error(s))`,
    );
  }
  process.stdout.write(
    "ok: automation.json validated against automation.schema.json of ci-workflows main with local ratchet-overrides.schema.json\n",
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const subcommand = process.argv[2] ?? "";
  if (subcommand === "install-deps") {
    await installPolicyDeps();
  } else if (subcommand === "validate-automation-schema") {
    await runValidateAutomationSchema();
  } else if (subcommand === "install-suite-tools") {
    installPolicySuiteTools();
  } else if (subcommand === "run-suites") {
    await runPolicySuites();
  } else if (subcommand === "max-file-lines") {
    runMaxFileLines();
  } else if (subcommand === "markdown-existence") {
    runMarkdownExistence();
  } else if (subcommand === "policy-ratchets") {
    runPolicyRatchets();
  } else if (subcommand === "naming-lint") {
    process.exitCode = runNamingLintSummary();
  } else if (subcommand === "repo-hygiene") {
    runRepoHygieneTests();
  } else if (subcommand === "cloud") {
    runCloudTests();
  } else if (subcommand === "commit-convention") {
    runCommitConventionTests();
  } else if (subcommand === "github-actions") {
    process.exitCode = runGitHubActionsLane();
  } else if (subcommand === "distribution") {
    runDistributionLane();
  } else if (subcommand === "shell") {
    runShellLane();
  } else if (subcommand === "markdown-and-links") {
    runMarkdownAndLinksLane();
  } else if (subcommand === "lefthook") {
    runLefthookLane();
  } else if (subcommand === "python") {
    runPythonLane();
  } else if (subcommand === "dotnet") {
    runDotnetLane();
  } else if (subcommand === "go") {
    await runGoLane();
  } else {
    throw new Error(`Unknown subcommand '${subcommand}'`);
  }
}
