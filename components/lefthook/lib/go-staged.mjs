#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { resolveCommit } from "../../max-file-lines/git-changes.mjs";
import { openScope } from "./static-analysis-scope.mjs";

const RULES = path.resolve(import.meta.dirname, "../../go-analysis/golangci-complexity.yml");
const HAS_GO_FILES = "{{if or .GoFiles .CgoFiles .TestGoFiles .XTestGoFiles}}{{.Dir}}{{end}}";

const lintNewLines = () => [
  "golangci-lint",
  "run",
  "--show-stats=false",
  "--path-mode=abs",
  "--allow-parallel-runners",
  `--config=${RULES}`,
  ...(resolveCommit(".", "HEAD") === null ? [] : ["--new-from-rev=HEAD"]),
];

const CHECKS = {
  lint: { scope: "golangci", command: lintNewLines },
  test: { scope: "go-test", command: () => ["go", "test"] },
};

function run([command, ...args], { cwd, stdio }) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PWD: cwd },
    stdio,
  });
  if (result.error) throw result.error;
  return result;
}

function forgetRepositoryOfHook() {
  const { stdout } = run(["git", "rev-parse", "--local-env-vars"], { cwd: process.cwd() });
  for (const name of stdout.split("\n").filter(Boolean)) delete process.env[name];
}

function findModule(folder) {
  if (existsSync(path.join(folder, "go.mod"))) return folder;
  return folder === "." ? undefined : findModule(path.posix.dirname(folder));
}

function listPackages(module, folders) {
  const cwd = path.resolve(module);
  const patterns = [...folders].map((folder) => `./${path.posix.relative(module, folder)}`);
  const { status, stdout, stderr } = run(
    ["go", "list", "-e", "-find", "-f", HAS_GO_FILES, ...patterns],
    { cwd },
  );
  if (status !== 0) throw new Error(`go list failed in ${module}: ${stderr.trim()}`);
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((folder) => `./${path.relative(cwd, folder)}`);
}

function checkStagedPackages({ scope, command }, stagedFiles) {
  const files = openScope(scope).selectFiles(stagedFiles);
  const checkCommand = command();
  forgetRepositoryOfHook();
  const folders = new Set(files.map((file) => path.posix.dirname(file)));
  const foldersByModule = Map.groupBy(folders, findModule);
  foldersByModule.delete(undefined);
  const passed = [...foldersByModule].map(([module, changed]) => {
    const packages = listPackages(module, changed);
    if (packages.length === 0) return true;
    const cwd = path.resolve(module);
    return run([...checkCommand, ...packages], { cwd, stdio: "inherit" }).status === 0;
  });
  return passed.every(Boolean);
}

const [name, ...stagedFiles] = process.argv.slice(2);
try {
  if (!checkStagedPackages(CHECKS[name], stagedFiles)) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`standards-go-${name}: ${error.message}\n`);
  process.exitCode = 1;
}
