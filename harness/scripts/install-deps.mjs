#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

function listLockfileDirs(root) {
  const stdout = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8" });
  return stdout
    .split("\0")
    .filter((entry) => path.posix.basename(entry) === "package-lock.json")
    .map((entry) => path.posix.dirname(entry))
    .sort((a, b) => a.localeCompare(b));
}

const dirs = listLockfileDirs(REPO_ROOT);
for (const dir of dirs) {
  const args = ["ci", "--no-audit", "--no-fund", "--ignore-scripts"];
  if (dir !== ".") {
    args.push("--prefix", dir);
  }
  process.stdout.write(`install-deps: npm ${args.join(" ")}\n`);
  execFileSync("npm", args, { cwd: REPO_ROOT, stdio: "inherit" });
}
