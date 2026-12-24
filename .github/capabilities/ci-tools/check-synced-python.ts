import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const TARGET = "melodic-software/claude-code-plugins";
const RATCHET_SCRIPT = "scripts/lint-ratchet.py";
const RATCHET = [RATCHET_SCRIPT, "pyright", "--base-ref", "HEAD"];
const PYRIGHT_REQUIREMENTS = ".github/requirements-pyright.txt";
const RERUN = `git add <corrected files> && CLAUDE_CODE_PLUGINS_DIR=<throwaway clone of ${TARGET}> node .github/capabilities/ci-tools/check-synced-python.ts`;
const PLANNED_PYTHON = /^ {4}\d{6} (\S+) -> (\S+\.pyi?)$/gmu;
const STANDARDS = path.resolve(import.meta.dirname, "../../..");

function run(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function readManifest(command: string, targetOption: string): string {
  const engine = path.join(STANDARDS, "distribution/sync-manifest.mjs");
  const options = ["--source-root", STANDARDS, targetOption, TARGET];
  return run(process.execPath, [engine, command, ...options], STANDARDS);
}

function removeRetiredFiles(clone: string): void {
  for (const retired of readManifest("retired-paths", "--target").split("\n").filter(Boolean)) {
    fs.rmSync(path.join(clone, retired), { force: true });
  }
}

function copySyncedPython(clone: string): Map<string, string> {
  const plan = readManifest("plan", "--targets");
  const sources = new Map(
    [...plan.matchAll(PLANNED_PYTHON)].map(([, source = "", copy = ""]) => [copy, source]),
  );
  for (const [copy, source] of sources) {
    fs.mkdirSync(path.dirname(path.join(clone, copy)), { recursive: true });
    fs.copyFileSync(path.join(STANDARDS, source), path.join(clone, copy));
  }
  return sources;
}

function hasChangedPython(clone: string): boolean {
  const status = ["status", "--porcelain", "--untracked-files=all", "--", "*.py", "*.pyi"];
  return run("git", status, clone) !== "";
}

function installPyright(clone: string, environment: string): string {
  run("python3", ["-m", "venv", environment], clone);
  const bin = path.join(environment, "bin");
  const options = ["--quiet", "--disable-pip-version-check", "--only-binary=:all:"];
  const requirements = ["--require-hashes", "--requirement", PYRIGHT_REQUIREMENTS];
  run(path.join(bin, "python3"), ["-m", "pip", "install", ...options, ...requirements], clone);
  return bin;
}

function nameSources(report: string, sources: ReadonlyMap<string, string>): string {
  return [...sources]
    .reduce((text, [copy, source]) => text.replaceAll(copy, source), report)
    .replaceAll(`python3 ${RATCHET.join(" ")}`, RERUN);
}

function readClone(): string {
  const { CLAUDE_CODE_PLUGINS_DIR: clone = "" } = process.env;
  if (clone && fs.existsSync(path.join(clone, RATCHET_SCRIPT))) return clone;
  throw new Error(
    `CLAUDE_CODE_PLUGINS_DIR="${clone}" holds no ${RATCHET_SCRIPT}. Set it to a throwaway clone of ${TARGET} at main, because this check writes the synced files into it; if the script moved there, correct RATCHET_SCRIPT here`,
  );
}

function runRatchet(clone: string, sources: ReadonlyMap<string, string>): void {
  const environment = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "pyright-"));
  try {
    const bin = installPyright(clone, environment);
    const { status, stdout } = spawnSync(path.join(bin, "python3"), RATCHET, {
      cwd: clone,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` },
    });
    process.stdout.write(nameSources(stdout, sources));
    if (status === 0) return;
    if (status !== 1 || stdout === "") {
      throw new Error(`${RATCHET_SCRIPT} ended with exit code ${String(status)}`);
    }
    fail(
      `${TARGET} refuses the synced copies of the Python files listed above. Fix: correct the types at those places in this repository and stage the files. Not a fix: a type: ignore, a cast to Any, or taking the file out of distribution/sync-manifest.yml.`,
    );
  } finally {
    fs.rmSync(environment, { recursive: true, force: true });
  }
}

function fail(message: string): void {
  process.exitCode = 1;
  process.stdout.write(`::error title=Synced Python::${message.replace(/[\r\n]+/gu, " ")}\n`);
}

try {
  const clone = readClone();
  const sources = copySyncedPython(clone);
  removeRetiredFiles(clone);
  if (hasChangedPython(clone)) runRatchet(clone, sources);
  else process.stdout.write(`ok: every synced Python file is the same in ${TARGET}\n`);
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  fail(
    `The Python files that go to ${TARGET} were not checked. ${reason}. Fix: correct that reason, which an error above may explain. If source bytes differ from the index, stage the files; after a failed download, run the job again. Not a fix: removing this check.`,
  );
}
