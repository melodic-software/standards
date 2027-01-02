import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";

const localGitVariables = execFileSync("git", ["rev-parse", "--local-env-vars"], {
  encoding: "utf8",
});
for (const name of localGitVariables.trim().split("\n")) {
  delete process.env[name];
}

function findCheckout(repository, variable, needed) {
  const configured = process.env[variable];
  const ghqRoot = () => {
    try {
      return execFileSync("git", ["config", "--path", "--get", "ghq.root"], {
        encoding: "utf8",
      }).trim();
    } catch {
      return path.join(os.homedir(), "ghq");
    }
  };
  const folder = configured || path.join(ghqRoot(), "github.com/melodic-software", repository);
  assert.ok(
    existsSync(path.join(folder, needed)),
    `${folder} has no ${needed}, so this test cannot read melodic-software/${repository} there. Fix: update that checkout to main, or set ${variable} to a checkout of melodic-software/${repository} at main. Not a fix: skipping this test.`,
  );
  return folder;
}

export const ciWorkflows = findCheckout("ci-workflows", "CI_WORKFLOWS_DIR", ".github/actions");

export const scratch = mkdtempSync(path.join(os.tmpdir(), "ecosystem-commands-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

export const STARTED_TOOLS = ["actionlint", "check-jsonschema", "node", "yamllint", "zizmor"];
export const POLICY_FILES = [
  "components/workflow-contracts/workflow-contracts.mjs",
  "components/concurrency-policy/concurrency-policy.mjs",
  "components/github-actions-conventions/naming-lint.mjs",
];
export const SHARED_FILES = {
  bash: [".shellcheckrc"],
  markdown: [".markdownlint-cli2.jsonc"],
  "cross-cutting": ["_typos.toml", ".gitleaks.toml", ".editorconfig-checker.json", "lychee.toml"],
  yaml: [".yamllint.yaml", ".github/actionlint.yaml", ".github/zizmor.yaml"],
  python: [
    "components/ruff/ruff.sh",
    "components/complexipy/complexipy.toml",
    "components/ty/ty.toml",
  ],
  typescript: ["components/biome/biome.sh"],
  powershell: ["PSScriptAnalyzerSettings.psd1"],
  "workflow-policies": POLICY_FILES,
};
export const CI_WORKFLOWS_FILES = {
  yaml: [".github/actions/resolve-zizmor-config/merge-config.mjs"],
  powershell: [".github/actions/psscriptanalyzer/Invoke-Pssa.ps1"],
};
const ACTIONLINT_BUILD = "fixture";
const STUBBED_TOOLS = [
  ...STARTED_TOOLS,
  "complexipy",
  "editorconfig-checker",
  "gitleaks",
  "lychee",
  "markdownlint-cli2",
  "pwsh",
  "shellcheck",
  "shfmt",
  "ty",
  "typos",
];
export const STUBS_BESIDE_NODE = STUBBED_TOOLS.filter((tool) => tool !== "node");
const PRINT_FILES = `#!/bin/sh
for argument in "$@" "$XDG_CONFIG_HOME/ty/ty.toml"; do
  file="\${argument#--*=}"
  case "$file" in
    "$STANDARDS_DIR"/* | "$CI_WORKFLOWS_DIR"/* | "$TMPDIR"/*) [ ! -f "$file" ] || cat "$file" ;;
  esac
done
: vcs.revision=${ACTIONLINT_BUILD} vcs.modified=false
`;

function git(folder, ...args) {
  const identity = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.com"];
  const settings = [...identity, "-c", "commit.gpgsign=false", "-c", "core.hooksPath="];
  execFileSync("git", ["-C", folder, ...settings, ...args], { stdio: "pipe" });
}

function writeFixture(folder, name, text) {
  mkdirSync(path.join(folder, path.dirname(name)), { recursive: true });
  writeFileSync(path.join(folder, name), text);
}

export function writePolicyManifests(folder, dependency = "fixture") {
  for (const file of POLICY_FILES) {
    const manifest = JSON.stringify({ dependencies: { [dependency]: "1.0.0" } });
    writeFixture(folder, path.join(path.dirname(file), "package.json"), manifest);
  }
}

function writeSharedFiles(folder, text) {
  for (const name of Object.values(SHARED_FILES).flat()) {
    const line = `${name} ${text}`;
    writeFixture(folder, name, name.endsWith(".sh") ? `echo "${line}"\n` : `${line}\n`);
  }
  writePolicyManifests(folder);
}

export function writeCiWorkflowsFiles(folder, text) {
  for (const name of Object.values(CI_WORKFLOWS_FILES).flat()) {
    writeFixture(folder, name, `${name} ${text}\n`);
  }
  const attestation = JSON.stringify({ sourceDigest: ACTIONLINT_BUILD });
  writeFixture(folder, ".github/actions/actionlint/attestation.json", attestation);
}

function installPolicyPackages(folder) {
  for (const file of POLICY_FILES) {
    const installed = path.join(folder, path.dirname(file), "node_modules/fixture");
    writeFixture(installed, "index.js", 'module.exports = "installed";\n');
    writeFixture(installed, "package.json", '{"name":"fixture","version":"1.0.0"}');
  }
}

export function makeFolderWithoutRemote(folder = mkdtempSync(path.join(scratch, "standards-"))) {
  writeSharedFiles(folder, "checked out");
  installPolicyPackages(folder);
  return folder;
}

export function makeCiWorkflowsWithoutRemote() {
  const folder = mkdtempSync(path.join(scratch, "ci-workflows-"));
  writeCiWorkflowsFiles(folder, "checked out");
  return folder;
}

export function makeFolderInAnotherClone() {
  const folder = path.join(makeCloneOnOldBranch(), "standards");
  mkdirSync(folder);
  return makeFolderWithoutRemote(folder);
}

export function makeCloneOnOldBranch(writeFiles = writeSharedFiles) {
  const origin = mkdtempSync(path.join(scratch, "origin-"));
  const clone = path.join(mkdtempSync(path.join(scratch, "clone-")), "standards");
  git(origin, "init", "--quiet", "--initial-branch=main");
  git(origin, "commit", "--quiet", "--allow-empty", "--message=old");
  git(origin, "branch", "old");
  writeFiles(origin, "merged");
  git(origin, "add", "--all");
  git(origin, "commit", "--quiet", "--message=merged");
  git(origin, "clone", "--quiet", ".", clone);
  git(clone, "checkout", "--quiet", "old");
  installPolicyPackages(clone);
  return clone;
}

export function runWithStandards(
  command,
  standardsDir,
  {
    ciWorkflowsDir = ciWorkflows,
    stubs = STUBBED_TOOLS,
    stub = PRINT_FILES,
    workflow = "",
    temporary = mkdtempSync(path.join(scratch, "temporary-")),
  } = {},
) {
  const tools = mkdtempSync(path.join(scratch, "tools-"));
  const repository = mkdtempSync(path.join(scratch, "repository-"));
  writeFixture(repository, ".github/workflows/checks.yml", workflow);
  for (const tool of stubs) {
    writeFileSync(path.join(tools, tool), stub, { mode: 0o755 });
  }
  const { status, stdout, stderr } = spawnSync(
    "sh",
    ["-c", command.replaceAll("<files>", "file")],
    {
      cwd: repository,
      encoding: "utf8",
      env: {
        ...process.env,
        CI_WORKFLOWS_DIR: ciWorkflowsDir,
        EC_BIN: "",
        NODE_DISABLE_COMPILE_CACHE: "1",
        PATH: `${tools}${path.delimiter}${process.env.PATH}`,
        STANDARDS_DIR: standardsDir,
        TMPDIR: temporary,
        XDG_CONFIG_HOME: "",
      },
    },
  );
  return { status, read: stdout.trim().split("\n"), stderr, left: readdirSync(temporary) };
}
