import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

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
    "lint:dependabot-automerge-lockstep",
    "test:pr-convention-policy",
    "lint:pr-convention-policy",
    "test:issue-forms",
    "lint:issue-forms",
    "test:contract-docs",
    "lint:contract-docs",
    "test:bidi-unicode",
    "lint:bidi-unicode",
    "test:automation-glossary",
    "lint:automation-glossary",
    "test:repo-contracts",
    "lint:repo-contracts",
    "test:no-magic-ids",
    "lint:no-magic-ids",
    "test:biome-complexity",
    "test:policy-ratchets",
    "test:context-budget",
    "lint:context-budget",
    "test:literal-ban-policy",
    "lint:literal-ban-policy",
    "test:catalogs",
    "lint:catalogs",
  ];
  await runParallelChecked(
    scripts.map((script) => ({
      label: script,
      cmd: "npm",
      args: ["run", "--silent", script],
    })),
  );
}

function fetchBaseRef(): void {
  const baseRef = (process.env.BASE_REF || "").trim();
  if (!baseRef) return;
  run("git", [
    "fetch",
    "--no-tags",
    "--depth=1",
    "origin",
    `refs/heads/${baseRef}:refs/remotes/origin/${baseRef}`,
  ]);
}

function runMaxFileLines(): void {
  run("npm", ["run", "test:max-file-lines"]);
  const baseRef = (process.env.BASE_REF || "").trim();
  if (baseRef) {
    const hasOriginRef =
      spawnSync("git", ["rev-parse", "--verify", "--quiet", `origin/${baseRef}`], {
        stdio: "ignore",
      }).status === 0;
    if (!hasOriginRef) fetchBaseRef();
    run("npm", ["run", "lint:max-file-lines", "--", "--base-ref", `origin/${baseRef}`]);
  } else {
    run("npm", ["run", "lint:max-file-lines"]);
  }
}

function runPolicyRatchets(): void {
  run("npm", ["run", "test:policy-ratchets"]);
  const baseRef = (process.env.BASE_REF || "").trim();
  if (baseRef) {
    const hasOriginRef =
      spawnSync("git", ["rev-parse", "--verify", "--quiet", `origin/${baseRef}`], {
        stdio: "ignore",
      }).status === 0;
    if (!hasOriginRef) fetchBaseRef();
    run("npm", ["run", "lint:policy-ratchets", "--", "--base-ref", `origin/${baseRef}`]);
  } else {
    run("npm", ["run", "lint:policy-ratchets"]);
  }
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
    "components/typos/typos.test.sh",
    "components/path-detection/machine-path-patterns.test.sh",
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

function runPrConventionLane(): void {
  run("npm", ["run", "test:pr-convention-lockstep"]);
  run("npm", ["run", "lint:pr-convention-copies"]);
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
  ]);
  run("npm", ["run", "test:workflow-callers"]);
  run("npm", ["run", "lint:workflow-callers"]);
  run("bash", [
    "harness/shell/run-tests.sh",
    "components/dependabot-automerge/dependabot-automerge.test.sh",
  ]);
  run("npm", ["run", "test:github-actions-conventions"]);
  return runNamingLintSummary();
}

function runDistributionLane(): void {
  run("bash", [
    "harness/shell/run-tests.sh",
    "distribution/sync-manifest.test.sh",
    "distribution/sync-manifest-dest-overrides.test.sh",
  ]);
  run("node", ["--test", "distribution/compute-sync-targets.test.mjs"]);
  run("bash", ["harness/shell/run-tests.sh", "components/comment-policy/comment-policy.test.sh"]);
  run("node", ["--test", "components/trusted-actors/trusted-actors.test.mjs"]);
  run("bash", ["distribution/sync-manifest.sh", "validate"]);
  run("npm", ["run", "test:dest-paths"]);
  run("npm", ["run", "lint:dest-paths"]);
}

function runShellLane(): void {
  run("bash", ["harness/shell/run-tests.sh", "components/shellcheck/shellcheck.test.sh"]);
  run("bash", [
    "harness/shell/run-tests.sh",
    "harness/shell/lib.test.sh",
    "harness/shell/run-tests.test.sh",
    "components/zizmor/file-issues.test.sh",
  ]);
  run("bash", [
    "harness/shell/run-tests.sh",
    "components/worktree-reap/lib/worktree-facts.test.sh",
    "components/worktree-reap/worktree-in-use-decide.test.sh",
    "components/worktree-reap/worktree-recovery.test.sh",
    "components/worktree-reap/worktree-reap-race.test.sh",
    "components/worktree-reap/worktree-reap-hold.test.sh",
    "components/worktree-reap/worktree-reap.test.sh",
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
      "harness/shell/run-tests.sh",
      "components/lefthook/lefthook-srp.test.sh",
      "components/lefthook/guardrails/commit-msg-convention.test.sh",
      "components/lefthook/guardrails/pre-commit-content.test.sh",
      "components/lefthook/guardrails/pre-push-content.test.sh",
    ],
    env,
  );
  run("pwsh", ["-File", "./.github/capabilities/ci-tools/ensure-pssa.ps1"], env);
  run("pwsh", ["-File", "./components/psscriptanalyzer/psscriptanalyzer-staged.test.ps1"], env);
}

function runPythonLane(): void {
  const ruffVersion = process.env.RUFF_VERSION || "0.15.22";
  const homeBin = path.join(os.homedir(), ".local", "bin");
  run("uv", ["tool", "install", "--force", `ruff==${ruffVersion}`]);
  run(path.join(homeBin, "ruff"), ["--version"]);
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
    "python3",
    [
      "-B",
      "-m",
      "unittest",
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
      "components/lefthook/comment-lint/comment-lint.test.sh",
      "components/lefthook/comment-lint/comment-lint-ci.test.sh",
      "components/lefthook/comment-lint/comment-settings.test.sh",
    ],
    env,
  );
}

function runDotnetLane(): void {
  run("dotnet", ["--version"]);
  run("bash", ["harness/shell/run-tests.sh", "components/dotnet-analysis/dotnet-analysis.test.sh"]);
}

function runGoLane(): void {
  const expectedGo = process.env.GO_VERSION || "1.27.5";
  const expectedLint = process.env.GOLANGCI_LINT_VERSION || "2.16.0";
  run("node", [".github/capabilities/ci-tools/install-tool.ts", "golangci-lint"]);
  const goVersion = execFileSync("go", ["env", "GOVERSION"], { encoding: "utf8" }).trim();
  if (goVersion !== `go${expectedGo}`) {
    throw new Error(`Expected go${expectedGo}, got '${goVersion}'`);
  }
  const lintVersion = execFileSync("golangci-lint", ["version"], { encoding: "utf8" });
  if (!lintVersion.includes(`version ${expectedLint}`)) {
    throw new Error(`Expected golangci-lint version ${expectedLint}, got '${lintVersion.trim()}'`);
  }
  run("bash", ["harness/shell/run-tests.sh", "components/go-analysis/go-analysis.test.sh"]);
}

async function runValidateAutomationSchema(): Promise<void> {
  const { validateRepoAutomationSchema } = await import("./validate-automation-schema.ts");
  const result = await validateRepoAutomationSchema({ rootDir: process.cwd() });
  if (!result.ok) {
    for (const line of result.errors) {
      process.stderr.write(`error: ${line}\n`);
    }
    throw new Error(
      `automation.json failed schema validation (${String(result.errors.length)} error(s))`,
    );
  }
  process.stdout.write(
    "ok: automation.json validated against remote automation.schema.json with local ratchet-overrides.schema.json\n",
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const subcommand = process.argv[2] ?? "";
  if (subcommand === "install-deps") {
    await installPolicyDeps();
  } else if (subcommand === "validate-automation-schema") {
    await runValidateAutomationSchema();
  } else if (subcommand === "run-suites") {
    await runPolicySuites();
  } else if (subcommand === "fetch-base-ref") {
    fetchBaseRef();
  } else if (subcommand === "max-file-lines") {
    runMaxFileLines();
  } else if (subcommand === "policy-ratchets") {
    runPolicyRatchets();
  } else if (subcommand === "naming-lint") {
    process.exitCode = runNamingLintSummary();
  } else if (subcommand === "repo-hygiene") {
    runRepoHygieneTests();
  } else if (subcommand === "cloud") {
    runCloudTests();
  } else if (subcommand === "pr-convention") {
    runPrConventionLane();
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
    runGoLane();
  } else {
    throw new Error(`Unknown subcommand '${subcommand}'`);
  }
}
