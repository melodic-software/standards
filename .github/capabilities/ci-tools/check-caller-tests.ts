import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const THIS_CHECK = ".github/capabilities/ci-tools/check-caller-tests.ts";
const TESTED_PATHS = ["components", "distribution", "harness", THIS_CHECK];
const READS_STANDARDS = "REAL_STANDARDS_ROOT|download-standards/checkout\\.sh";
const MAX_BUFFER = 64 * 1024 * 1024;
const SHOWN_LINES = 40;

const NODE_TEST_RUNNER = [process.execPath, "--test"];
const TEST_RUNNERS: Readonly<Record<string, readonly string[]>> = {
  ".ps1": ["pwsh", "-NoProfile", "-File"],
  ".sh": ["bash"],
};

interface Outcome {
  readonly passed: boolean;
  readonly output: string;
}

const runFile = promisify(execFile);

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function changesTestedFiles(base: string): boolean {
  const scope = [...TESTED_PATHS, ":!*.md", ":!*.test.*"];
  return git(".", "diff", "--name-only", base, "HEAD", "--", ...scope) !== "";
}

function findTests(ciWorkflows: string): string[] {
  try {
    const args = ["grep", "-lE", READS_STANDARDS, "--", "*.test.*"];
    return git(ciWorkflows, ...args)
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}

function cloneAsMain(commit: string, directory: string): string {
  git(".", "clone", "--quiet", "--no-checkout", "--", ".", directory);
  git(directory, "remote", "set-url", "origin", git(".", "remote", "get-url", "origin").trim());
  git(directory, "checkout", "--quiet", "-B", "main", commit);
  for (const lock of git(".", "ls-files", "--", "package-lock.json", "*/package-lock.json").split(
    "\n",
  )) {
    const installed = path.resolve(path.dirname(lock), "node_modules");
    const target = path.join(directory, path.dirname(lock), "node_modules");
    if (lock && fs.existsSync(installed) && fs.existsSync(path.dirname(target))) {
      fs.symlinkSync(installed, target);
    }
  }
  return directory;
}

async function runTest(test: string, ciWorkflows: string, standards: string): Promise<Outcome> {
  const { GH_TOKEN: _token, ...env } = process.env;
  const command = [...(TEST_RUNNERS[path.extname(test)] ?? NODE_TEST_RUNNER), test];
  const settings = ".github/scripts/with-test-git-settings.sh";
  try {
    await runFile("bash", [settings, ...command], {
      cwd: ciWorkflows,
      env: { ...env, REAL_STANDARDS_ROOT: standards, STANDARDS_URL: standards },
      maxBuffer: MAX_BUFFER,
    });
    return { passed: true, output: "" };
  } catch (error) {
    const { stdout = "", stderr = "" } = error as { stdout?: string; stderr?: string };
    return { passed: false, output: `${stdout}${stderr}` };
  }
}

function tail(output: string): string {
  return output.trimEnd().split("\n").slice(-SHOWN_LINES).join("\n");
}

async function compareTest(
  test: string,
  ciWorkflows: string,
  { base, changed }: { readonly base: string; readonly changed: string },
): Promise<void> {
  const first = await runTest(test, ciWorkflows, changed);
  if (first.passed) {
    process.stdout.write(`${test}: passes\n`);
    return;
  }
  if (!(await runTest(test, ciWorkflows, base)).passed) {
    process.stdout.write(
      `${tail(first.output)}\n::warning title=Callers::${test} in ci-workflows fails with and without this change, so it proves nothing here. Fix: correct the test in ci-workflows.\n`,
    );
    return;
  }
  const second = await runTest(test, ciWorkflows, changed);
  if (second.passed) {
    process.stdout.write(`${test}: passes on the second try\n`);
    return;
  }
  process.exitCode = 1;
  process.stdout.write(
    `${tail(second.output)}\n::error title=Callers::This change breaks ${test} in ci-workflows, as shown above. Fix: keep what the test reads, or first merge a change in ci-workflows that accepts both. Not a fix: removing this check.\n`,
  );
}

async function main(): Promise<void> {
  const branch = (process.env.BASE_REF ?? "").replace(/^refs\/heads\//u, "");
  if (!branch) return;
  const base = git(".", "merge-base", `origin/${branch}`, "HEAD").trim();
  if (!changesTestedFiles(base)) return;

  const ciWorkflows = path.resolve(process.env.CI_WORKFLOWS_DIR ?? "");
  const tests = findTests(ciWorkflows);
  if (tests.length === 0) {
    process.exitCode = 1;
    process.stdout.write(
      `::error title=Callers::No test in ${ciWorkflows} reads standards, so this check would prove nothing. Fix: set CI_WORKFLOWS_DIR to a ci-workflows checkout, or correct the search in check-caller-tests.ts.\n`,
    );
    return;
  }

  const work = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "caller-tests-"));
  try {
    const versions = {
      base: cloneAsMain(base, path.join(work, "base")),
      changed: cloneAsMain("HEAD", path.join(work, "changed")),
    };
    const waiting = [...tests];
    const runNext = async (): Promise<void> => {
      for (let test = waiting.shift(); test !== undefined; test = waiting.shift()) {
        await compareTest(test, ciWorkflows, versions);
      }
    };
    await Promise.all(Array.from({ length: os.availableParallelism() }, runNext));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
