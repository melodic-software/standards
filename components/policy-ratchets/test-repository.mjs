import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { parseArguments } from "./check-policy-ratchets.mjs";

const localGitVariables = execFileSync("git", ["rev-parse", "--local-env-vars"], {
  encoding: "utf8",
});
const variablesReadByCommand = new Set();
const emptyEnvironment = new Proxy(
  {},
  {
    get(_target, name) {
      variablesReadByCommand.add(name);
    },
  },
);
parseArguments([], emptyEnvironment);
for (const name of [...localGitVariables.trim().split("\n"), ...variablesReadByCommand]) {
  delete process.env[name];
}

export const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

export function runCommand(...args) {
  const command = path.join(import.meta.dirname, "check-policy-ratchets.mjs");
  return spawnSync(process.execPath, [command, ...args], { encoding: "utf8" });
}

export function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: "pipe" }).trim();
}

export function writeFiles(rootDir, files) {
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = path.join(rootDir, relativePath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    if (typeof content === "string") fs.writeFileSync(fullPath, content);
    else fs.symlinkSync(content.symlink, fullPath);
  }
}

export function commitFiles(rootDir, files) {
  writeFiles(rootDir, files);
  git(rootDir, "add", "-A");
  git(rootDir, "commit", "-q", "--allow-empty", "-m", "change files");
  return git(rootDir, "rev-parse", "HEAD");
}

export function removeObject(rootDir, revision) {
  const oid = git(rootDir, "rev-parse", revision);
  fs.rmSync(path.join(rootDir, ".git", "objects", oid.slice(0, 2), oid.slice(2)));
}

export function useDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "policy-ratchets-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function useRepository(t) {
  const parent = useDirectory(t);
  const rootDir = path.join(parent, "upstream");
  git(parent, "init", "-q", "-b", "main", rootDir);
  return { parent, rootDir };
}

export function usePullRequest(t, { base, head }) {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, base);
  git(rootDir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(rootDir, "checkout", "-q", "-b", "feature");
  commitFiles(rootDir, head);
  return rootDir;
}

export function automation(ratchets, runChecks) {
  return JSON.stringify({ schemaVersion: 1, checks: { ratchets, runChecks } });
}

export function functionOf(parameterCount) {
  const names = Array.from({ length: parameterCount }, (_, index) => `p${String(index)}`);
  return `export function sample(${names.join(", ")}) {}\n`;
}
