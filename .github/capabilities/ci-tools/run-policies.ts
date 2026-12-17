import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

function run(cmd: string, args: readonly string[]): void {
  execFileSync(cmd, [...args], { stdio: "inherit" });
}

function installPolicyDeps(): void {
  run("npm", ["ci", "--no-audit", "--no-fund"]);
  for (const pkg of [
    "runner-policy",
    "concurrency-policy",
    "dependabot-policy",
    "pr-convention-policy",
  ]) {
    run("npm", [
      "ci",
      "--prefix",
      `components/${pkg}`,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ]);
  }
}

function runPolicySuites(): void {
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
    "test:inline-run-budget",
    "lint:inline-run-budget",
    "test:no-magic-ids",
    "lint:no-magic-ids",
    "test:context-budget",
    "lint:context-budget",
    "test:literal-ban-policy",
    "lint:literal-ban-policy",
    "test:catalogs",
    "lint:catalogs",
  ];
  for (const script of scripts) {
    run("npm", ["run", script]);
  }
}

function runMaxFileLines(): void {
  run("npm", ["run", "test:max-file-lines"]);
  const baseRef = (process.env.BASE_REF || "").trim();
  if (baseRef) {
    run("git", [
      "fetch",
      "--no-tags",
      "--depth=1",
      "origin",
      `refs/heads/${baseRef}:refs/remotes/origin/${baseRef}`,
    ]);
    run("npm", ["run", "lint:max-file-lines", "--", "--base-ref", `origin/${baseRef}`]);
  } else {
    run("npm", ["run", "lint:max-file-lines"]);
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

const subcommand = process.argv[2] ?? "";
if (subcommand === "install-deps") {
  installPolicyDeps();
} else if (subcommand === "run-suites") {
  runPolicySuites();
} else if (subcommand === "max-file-lines") {
  runMaxFileLines();
} else if (subcommand === "naming-lint") {
  process.exitCode = runNamingLintSummary();
} else {
  throw new Error(`Unknown subcommand '${subcommand}'`);
}
