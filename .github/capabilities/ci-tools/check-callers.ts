import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { parse as parseJsonc } from "jsonc-parser";

interface Finding {
  readonly file: string;
  readonly line?: number | undefined;
  readonly rule?: string;
  readonly code?: string;
  readonly message: string;
}

interface SharedCheck {
  readonly name: string;
  readonly sources: readonly string[];
  readonly findBlocking: (standards: string, caller: string) => Promise<readonly Finding[]>;
}

const MAX_BUFFER = 256 * 1024 * 1024;
const RATCHET_ENGINE = "components/policy-ratchets/check-policy-ratchets.mjs";
const STATIC_ANALYSIS = ".github/actions/check-static-analysis/run.mjs";
const BIOME_CONFIG_NAMES = ["biome.json", "biome.jsonc", ".biome.json", ".biome.jsonc"];

const { GH_TOKEN: _token, ...tokenlessEnv } = process.env;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: MAX_BUFFER });
}

async function findRatchetBreaches(standards: string, caller: string): Promise<Finding[]> {
  const engine = path.join(standards, RATCHET_ENGINE);
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [engine, "--root", caller, "--base-ref", "HEAD", "--json"],
    { env: tokenlessEnv, encoding: "utf8", maxBuffer: MAX_BUFFER },
  );
  if (stdout === "") throw new Error(stderr.trim() || `exit code ${String(status)}`);
  return (JSON.parse(stdout) as { blockingFindings: Finding[] }).blockingFindings;
}

export function removeBiomePlugins(caller: string): void {
  const patterns = BIOME_CONFIG_NAMES.map((name) => `:(glob)**/${name}`);
  const files = git(caller, "ls-files", "-z", "--", ...patterns)
    .split("\0")
    .filter((file) => file && fs.existsSync(path.join(caller, file)));
  for (const file of files) {
    const config = path.join(caller, file);
    const settings: unknown = parseJsonc(fs.readFileSync(config, "utf8"));
    fs.rmSync(config);
    if (file.includes("/")) continue;
    const isLoaded = (key: string) => key === "plugins" || key === "extends";
    fs.writeFileSync(
      config,
      JSON.stringify(settings, (key, value: unknown) => (isLoaded(key) ? undefined : value)),
    );
  }
}

async function findBiomeBreaches(standards: string, caller: string): Promise<Finding[]> {
  const module = path.resolve(process.env.CI_WORKFLOWS_DIR ?? "", STATIC_ANALYSIS);
  const { runStaticAnalysisCheck } = await import(pathToFileURL(module).href);
  removeBiomePlugins(caller);
  return (
    runStaticAnalysisCheck({
      tool: "biome",
      rootDir: caller,
      standardsDir: standards,
      includePlugins: false,
      env: tokenlessEnv,
    })?.blockingFindings ?? []
  );
}

export const SHARED_CHECKS: readonly SharedCheck[] = [
  {
    name: "policy-ratchets",
    sources: [
      "components/policy-ratchets",
      "components/bidi-unicode",
      "components/biome/biome.json",
      "components/context-budget",
      "components/literal-ban-policy",
      "components/max-file-lines",
    ],
    findBlocking: findRatchetBreaches,
  },
  {
    name: "biome",
    sources: ["components/biome/biome.json", "components/biome/biome-complexity.json"],
    findBlocking: findBiomeBreaches,
  },
];

function listChangedChecks(base: string): SharedCheck[] {
  return SHARED_CHECKS.filter(({ sources }) => {
    const scope = [...sources, ":!*.md", ":!*.test.mjs"];
    return git(".", "diff", "--name-only", base, "HEAD", "--", ...scope) !== "";
  });
}

function listPublicRepositories(owner: string): string[] {
  const query = ".[] | select(.archived | not) | .full_name";
  const route = `orgs/${owner}/repos?type=public&per_page=100`;
  const names = execFileSync("gh", ["api", "--paginate", route, "--jq", query], {
    encoding: "utf8",
  });
  return names.split("\n").filter(Boolean).sort();
}

interface Caller {
  readonly repository: string;
  readonly clone: string;
}

function isCaller({ clone }: Caller): boolean {
  const args = ["grep", "-qF", "workflows/run-checks.yml", "HEAD", "--", ".github/workflows"];
  return spawnSync("git", args, { cwd: clone }).status === 0;
}

function cloneCallers(directory: string): Caller[] {
  return listPublicRepositories(process.env.GITHUB_REPOSITORY_OWNER ?? "")
    .filter((repository) => repository !== process.env.GITHUB_REPOSITORY)
    .map((repository) => {
      const clone = path.join(directory, repository);
      const url = `https://github.com/${repository}.git`;
      git(".", "clone", "--quiet", "--depth", "1", "--no-tags", "--", url, clone);
      return { repository, clone };
    })
    .filter(isCaller);
}

function checkOutStandards(commit: string, directory: string): string {
  git(".", "clone", "--quiet", "--shared", "--no-checkout", "--", ".", directory);
  git(directory, "checkout", "--quiet", "--detach", commit);
  return directory;
}

async function attempt(check: SharedCheck, standards: string, caller: string) {
  try {
    const findings = await check.findBlocking(standards, caller);
    return { count: findings.length, findings, label: String(findings.length) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { count: Number.POSITIVE_INFINITY, findings: [], label: `cannot run (${reason})` };
  }
}

const ruleOf = ({ rule, code }: Finding): string => rule ?? code ?? "";

async function compareRules(
  check: SharedCheck,
  baseStandards: string,
  { repository, clone }: Caller,
): Promise<{ readonly before: number; readonly after: number }> {
  const before = await attempt(check, baseStandards, clone);
  const after = await attempt(check, process.cwd(), clone);
  process.stdout.write(`${check.name} ${repository}: ${before.label} -> ${after.label}\n`);
  const known = Map.groupBy(before.findings, ruleOf);
  for (const [rule, found] of Map.groupBy(after.findings, ruleOf)) {
    const count = known.get(rule)?.length ?? 0;
    const [{ file, line, message }] = found as [Finding];
    const place = line === undefined ? file : `${file}:${String(line)}`;
    if (found.length > count) {
      process.stdout.write(
        `  ${rule}: ${String(count)} -> ${String(found.length)}, as in ${place}: ${message}\n`,
      );
    }
  }
  return { before: before.count, after: after.count };
}

async function listWorsenedCallers(
  check: SharedCheck,
  baseStandards: string,
  callers: readonly Caller[],
): Promise<string[]> {
  const worsened: string[] = [];
  let compared = 0;
  for (const caller of callers) {
    const { before, after } = await compareRules(check, baseStandards, caller);
    if (before < Number.POSITIVE_INFINITY) compared += 1;
    if (after > before) worsened.push(caller.repository);
  }
  if (compared === 0) throw new Error(`${check.name} could read no public caller`);
  return worsened;
}

async function main(): Promise<void> {
  const branch = (process.env.BASE_REF ?? "").replace(/^refs\/heads\//u, "");
  if (!branch) return;
  const base = git(".", "merge-base", `origin/${branch}`, "HEAD").trim();
  const checks = listChangedChecks(base);
  if (checks.length === 0) return;

  const work = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "callers-"));
  try {
    const baseStandards = checkOutStandards(base, path.join(work, "standards"));
    const callers = cloneCallers(path.join(work, "clones"));
    for (const check of checks) {
      const worsened = await listWorsenedCallers(check, baseStandards, callers);
      if (worsened.length === 0) continue;
      process.exitCode = 1;
      process.stdout.write(
        `::error title=Callers::The ${check.name} rules of this change give more blocking findings than those of ${branch} in ${worsened.join(", ")}, listed above. Fix: correct the rule, make it judge only what a change adds, or first merge the corrections in those repositories. Not a fix: removing this check.\n`,
      );
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
