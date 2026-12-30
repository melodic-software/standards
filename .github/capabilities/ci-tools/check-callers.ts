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
  readonly level?: string;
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
const CHECK_DEFAULTS = "components/check-defaults/check-defaults.json";
const LANGUAGE_COVERAGE_ENGINE = "components/check-defaults/check-language-coverage.mjs";
const RATCHET_ENGINE = "components/policy-ratchets/check-policy-ratchets.mjs";
const STATIC_ANALYSIS = ".github/actions/check-static-analysis/run.mjs";
const RUN_CHECKS_OPTIONS = ".github/actions/resolve-run-checks-options/resolve.ts";
const BIOME_CONFIG_NAMES = ["biome.json", "biome.jsonc", ".biome.json", ".biome.jsonc"];

const { GH_TOKEN: _token, GITHUB_REPOSITORY: _repository, ...callerEnv } = process.env;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: MAX_BUFFER });
}

function runEngine(engine: string, caller: string, options: readonly string[]): unknown {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [engine, "--root", caller, ...options],
    { env: callerEnv, encoding: "utf8", maxBuffer: MAX_BUFFER },
  );
  if (stdout === "") throw new Error(stderr.trim() || `exit code ${String(status)}`);
  return JSON.parse(stdout);
}

async function findRatchetBreaches(standards: string, caller: string): Promise<Finding[]> {
  const engine = path.join(standards, RATCHET_ENGINE);
  const report = runEngine(engine, caller, ["--base-ref", "HEAD", "--json"]);
  return (report as { blockingFindings: Finding[] }).blockingFindings;
}

function readLocalExtends(settings: unknown, file: string, tracked: ReadonlySet<string>): string[] {
  const { extends: names } = (settings ?? {}) as { readonly extends?: unknown };
  return (Array.isArray(names) ? names : [names])
    .filter((name): name is string => typeof name === "string" && name.startsWith("."))
    .map((name) => path.posix.join(path.posix.dirname(file), name))
    .filter((name) => tracked.has(name));
}

export function removeBiomePlugins(caller: string): void {
  const files = git(caller, "ls-files", "-z").split("\0").filter(Boolean);
  const tracked = new Set(files.filter((file) => fs.existsSync(path.join(caller, file))));
  const configs = [...tracked].filter((file) =>
    BIOME_CONFIG_NAMES.includes(path.posix.basename(file)),
  );
  const loaded = configs.filter((file) => !file.includes("/"));
  for (const file of loaded) {
    const config = path.join(caller, file);
    const settings: unknown = parseJsonc(fs.readFileSync(config, "utf8"));
    const kept = readLocalExtends(settings, file, tracked);
    loaded.push(...kept.filter((name) => !loaded.includes(name)));
    const safe = JSON.stringify(settings, (key, value: unknown) =>
      key === "plugins" || key === "extends" ? undefined : value,
    );
    const relative = kept.map((name) => `./${path.posix.relative(path.posix.dirname(file), name)}`);
    fs.rmSync(config);
    fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(safe), extends: relative }));
  }
  for (const file of configs) {
    if (!loaded.includes(file)) fs.rmSync(path.join(caller, file));
  }
}

async function importFromCiWorkflows(file: string): Promise<unknown> {
  const module = path.resolve(process.env.CI_WORKFLOWS_DIR ?? "", file);
  return await import(pathToFileURL(module).href);
}

async function findStaticAnalysisBreaches(
  tool: string,
  standards: string,
  caller: string,
  extraOptions: Readonly<Record<string, unknown>> = {},
): Promise<Finding[]> {
  const { resolveRunChecksOptions } = (await importFromCiWorkflows(RUN_CHECKS_OPTIONS)) as {
    readonly resolveRunChecksOptions: (
      opts: Readonly<Record<string, unknown>>,
    ) => Readonly<Record<string, string>>;
  };
  const checkDefaults: unknown = JSON.parse(
    fs.readFileSync(path.join(standards, CHECK_DEFAULTS), "utf8"),
  );
  const options = resolveRunChecksOptions({ rootDir: caller, checkDefaults });
  if (options[tool] === "false") return [];
  const mode = options[`${tool}-mode`];
  if (options[tool] !== "true" || !mode) {
    throw new Error(`resolve-run-checks-options returned no switch and mode for ${tool}`);
  }

  const { runStaticAnalysisCheck } = (await importFromCiWorkflows(STATIC_ANALYSIS)) as {
    readonly runStaticAnalysisCheck: (
      opts: Readonly<Record<string, unknown>>,
    ) => { readonly blockingFindings?: Finding[] } | undefined;
  };
  const result = runStaticAnalysisCheck({
    tool,
    rootDir: caller,
    standardsDir: standards,
    env: callerEnv,
    modesByTool: { [tool]: mode },
    ...extraOptions,
  });
  if (!Array.isArray(result?.blockingFindings)) {
    throw new Error("check-static-analysis returned no list of blocking findings");
  }
  return result.blockingFindings;
}

async function findBiomeBreaches(standards: string, caller: string): Promise<Finding[]> {
  const copy = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "biome-caller-"));
  try {
    fs.cpSync(caller, copy, { recursive: true, verbatimSymlinks: true });
    removeBiomePlugins(copy);
    return await findStaticAnalysisBreaches("biome", standards, copy, { includePlugins: false });
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

const staticAnalysisCheck = (name: string, sources: readonly string[]): SharedCheck => ({
  name,
  sources: [CHECK_DEFAULTS, ...sources],
  findBlocking: (standards, caller) => findStaticAnalysisBreaches(name, standards, caller),
});

const workflowPolicyCheck = (
  name: string,
  component: string,
  options: readonly string[],
  sharedSources: readonly string[],
): SharedCheck => ({
  name,
  sources: [component, ...sharedSources],
  findBlocking: async (standards, caller) => {
    const engine = path.join(standards, component, `${name}.mjs`);
    const { findings } = runEngine(engine, caller, options) as { findings: Finding[] };
    return findings.filter(({ level = "error" }) => level === "error");
  },
});

export const SHARED_CHECKS: readonly SharedCheck[] = [
  {
    name: "policy-ratchets",
    sources: [
      "components/policy-ratchets",
      "components/bidi-unicode",
      "components/biome/biome.json",
      "components/dotnet-analysis/Directory.Build.props",
      "components/dotnet-analysis/Directory.Build.targets",
      "components/github-actions-conventions/first-party-refs.mjs",
      "components/literal-ban-policy",
      "components/max-file-lines",
      "components/trusted-actors",
    ],
    findBlocking: findRatchetBreaches,
  },
  {
    name: "biome",
    sources: [
      CHECK_DEFAULTS,
      "components/biome/biome.json",
      "components/biome/biome-complexity.json",
      "components/lefthook/lib/biome-includes.mjs",
      "components/lefthook/lib/biome-layers.mjs",
    ],
    findBlocking: findBiomeBreaches,
  },
  {
    name: "language-coverage",
    sources: [
      "components/check-defaults",
      "components/biome/biome.json",
      "components/lefthook/lib/biome-includes.mjs",
      "components/lefthook/lib/biome-layers.mjs",
      "components/lefthook/lib/check-settings.mjs",
      "components/lefthook/lib/static-analysis-scope.mjs",
      "components/lefthook/lib/static-analysis-skipped-folders.json",
      "components/literal-ban-policy",
      "components/max-file-lines",
      "components/policy-ratchets/lib",
    ],
    findBlocking: async (standards, caller) => {
      const engine = path.join(standards, LANGUAGE_COVERAGE_ENGINE);
      return (runEngine(engine, caller, ["--json"]) as { findings: Finding[] }).findings;
    },
  },
  staticAnalysisCheck("ruff", ["components/ruff/ruff-complexity.toml", "ruff.toml"]),
  staticAnalysisCheck("complexipy", ["components/complexipy/complexipy.toml"]),
  staticAnalysisCheck("golangci", [
    "components/go-analysis/golangci-complexity.yml",
    ".golangci.yml",
  ]),
  staticAnalysisCheck("ast-grep", ["components/ast-grep"]),
  staticAnalysisCheck("ty", ["components/ty/ty.toml"]),
  staticAnalysisCheck("hadolint", [".hadolint.yaml"]),
  staticAnalysisCheck("yamllint", [".yamllint.yaml"]),
  workflowPolicyCheck(
    "naming-lint",
    "components/github-actions-conventions",
    ["--mode", "enforcing", "--format", "json"],
    ["schemas/v1/domain-enums.schema.json"],
  ),
  workflowPolicyCheck(
    "runner-policy",
    "components/runner-policy",
    ["--json"],
    ["components/github-actions-conventions/first-party-refs.mjs"],
  ),
  workflowPolicyCheck(
    "concurrency-policy",
    "components/concurrency-policy",
    ["--json"],
    [
      "components/github-actions-conventions/first-party-refs.mjs",
      "components/runner-policy/policy-input.mjs",
      "components/runner-policy/slices/constants.mjs",
    ],
  ),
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
  fs.symlinkSync(path.resolve("node_modules"), path.join(directory, "node_modules"));
  return directory;
}

interface RuleVersions {
  readonly base: string;
  readonly changed: string;
}

async function attempt(check: SharedCheck, standards: string, caller: string) {
  try {
    const findings = await check.findBlocking(standards, caller);
    return { count: findings.length, findings, label: String(findings.length) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      count: Number.POSITIVE_INFINITY,
      findings: [],
      label: `cannot run (${toOneLine(reason)})`,
    };
  }
}

const toOneLine = (text: string): string => text.replace(/[\r\n]+/gu, " ");

const ruleOf = ({ rule, code }: Finding): string => rule ?? code ?? "";

async function compareRules(
  check: SharedCheck,
  { base, changed }: RuleVersions,
  { repository, clone }: Caller,
): Promise<{ readonly before: number; readonly after: number }> {
  const before = await attempt(check, base, clone);
  const after = await attempt(check, changed, clone);
  process.stdout.write(`${check.name} ${repository}: ${before.label} -> ${after.label}\n`);
  const known = Map.groupBy(before.findings, ruleOf);
  for (const [rule, found] of Map.groupBy(after.findings, ruleOf)) {
    const count = known.get(rule)?.length ?? 0;
    const [{ file, line, message }] = found as [Finding];
    const place = line === undefined ? file : `${file}:${String(line)}`;
    if (found.length > count) {
      process.stdout.write(
        `  ${toOneLine(`${rule}: ${String(count)} -> ${String(found.length)}, as in ${place}: ${message}`)}\n`,
      );
    }
  }
  return { before: before.count, after: after.count };
}

async function listWorsenedCallers(
  check: SharedCheck,
  versions: RuleVersions,
  callers: readonly Caller[],
): Promise<string[]> {
  const worsened: string[] = [];
  const unread: string[] = [];
  for (const caller of callers) {
    const { before, after } = await compareRules(check, versions, caller);
    if (Math.min(before, after) === Number.POSITIVE_INFINITY) unread.push(caller.repository);
    if (after > before) worsened.push(caller.repository);
  }
  if (unread.length < callers.length && unread.length > 0) {
    process.stdout.write(
      `::warning title=Callers::The ${check.name} rules could not be compared in ${unread.join(", ")}, neither before nor after this change. Fix: correct the reason named above in that repository.\n`,
    );
  }
  if (unread.length === callers.length) {
    process.exitCode = 1;
    process.stdout.write(
      `::error title=Callers::The ${check.name} rules could read no public caller, neither before nor after this change. Fix: correct the reason named above for each caller. Not a fix: removing this check.\n`,
    );
  }
  return worsened;
}

const UV_CHECKS = new Set(["ruff", "complexipy", "ty", "yamllint"]);

export function probeNeededTools(checks: readonly SharedCheck[]): Record<string, string> {
  const names = new Set(checks.map(({ name }) => name));
  const needsGo = names.has("golangci");
  return {
    "needs-uv": String([...names].some((name) => UV_CHECKS.has(name))),
    "needs-go": String(needsGo),
    "needs-golangci": String(needsGo),
    "needs-hadolint": String(names.has("hadolint")),
  };
}

function writeProbeOutputs(checks: readonly SharedCheck[]): void {
  const lines = Object.entries(probeNeededTools(checks)).map(([k, v]) => `${k}=${v}\n`);
  const target = process.env.GITHUB_OUTPUT;
  if (target) fs.appendFileSync(target, lines.join(""));
  else process.stdout.write(lines.join(""));
}

async function main(): Promise<void> {
  const branch = (process.env.BASE_REF ?? "").replace(/^refs\/heads\//u, "");
  const isProbe = process.argv.includes("--probe");
  if (!branch) {
    if (isProbe) writeProbeOutputs([]);
    return;
  }
  const base = git(".", "merge-base", `origin/${branch}`, "HEAD").trim();
  const checks = listChangedChecks(base);
  if (isProbe) {
    writeProbeOutputs(checks);
    return;
  }
  if (checks.length === 0) return;

  const work = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "callers-"));
  try {
    const versions = {
      base: checkOutStandards(base, path.join(work, "base")),
      changed: checkOutStandards("HEAD", path.join(work, "changed")),
    };
    const callers = cloneCallers(path.join(work, "clones"));
    for (const check of checks) {
      const worsened = await listWorsenedCallers(check, versions, callers);
      if (worsened.length === 0) continue;
      process.exitCode = 1;
      process.stdout.write(
        `::error title=Callers::The ${check.name} rules of this change give more blocking findings than those of ${branch} in ${worsened.join(", ")}, listed above. Fix: correct the rule, or first merge the corrections in those repositories. Not a fix: removing this check.\n`,
      );
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
