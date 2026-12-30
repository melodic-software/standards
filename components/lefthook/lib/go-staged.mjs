#!/usr/bin/env node

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { text } from "node:stream/consumers";

import { resolveCommit } from "../../max-file-lines/git-changes.mjs";
import { openScope, selectProjectFiles } from "./static-analysis-scope.mjs";

const RULES = path.resolve(import.meta.dirname, "../../go-analysis/golangci-complexity.yml");
const HAS_GO_FILES = "{{if or .GoFiles .CgoFiles .TestGoFiles .XTestGoFiles}}{{.Dir}}{{end}}";

// Why: one short run needs no garbage collection, which takes 40 % of the processor time of golangci-lint.
const WITHOUT_GARBAGE_COLLECTION = { GOGC: "off", GOMEMLIMIT: "1GiB" };

const CHECKS = [
  {
    selectFiles: (files) => openScope("golangci").selectFiles(files),
    env: WITHOUT_GARBAGE_COLLECTION,
    command: [
      "golangci-lint",
      "run",
      "--show-stats=false",
      "--path-mode=abs",
      "--allow-parallel-runners",
      `--config=${RULES}`,
      ...(resolveCommit(".", "HEAD") === null ? [] : ["--new-from-rev=HEAD"]),
    ],
  },
  // Why: golangci-lint runs vet too.
  { selectFiles: selectProjectFiles, command: ["go", "test", "-vet=off"] },
];

function run([command, ...args], { cwd }) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PWD: cwd },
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

const packagesOf = new Map();

function listPackages(module, folders) {
  const key = JSON.stringify([module, ...folders]);
  if (!packagesOf.has(key)) packagesOf.set(key, findPackages(module, folders));
  return packagesOf.get(key);
}

function findPackages(module, folders) {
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

function groupByModule(files) {
  const folders = new Set(files.map((file) => path.posix.dirname(file)));
  const foldersByModule = Map.groupBy(folders, findModule);
  foldersByModule.delete(undefined);
  return foldersByModule;
}

async function check({ command: [command, ...args], env, files }) {
  let hasPassed = true;
  for (const [module, folders] of groupByModule(files)) {
    const packages = listPackages(module, folders);
    if (packages.length === 0) continue;
    const cwd = path.resolve(module);
    const child = spawn(command, [...args, ...packages], {
      cwd,
      env: { ...process.env, ...env, PWD: cwd },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const [stdout, stderr, [status]] = await Promise.all([
      text(child.stdout),
      text(child.stderr),
      once(child, "close"),
    ]);
    if (status !== 0) {
      process.stderr.write(stdout + stderr);
      hasPassed = false;
    }
  }
  return hasPassed;
}

const stagedFiles = process.argv.slice(2);
try {
  const checks = CHECKS.map((entry) => ({
    ...entry,
    files: entry.selectFiles(stagedFiles),
  }));
  forgetRepositoryOfHook();
  const results = await Promise.all(checks.map(check));
  if (!results.every(Boolean)) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`standards-go: ${error.message}\n`);
  process.exitCode = 1;
}
