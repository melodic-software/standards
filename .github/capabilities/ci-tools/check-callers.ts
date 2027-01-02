import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { parse as parseJsonc } from "jsonc-parser";
import { parse as parseYaml } from "yaml";

import { findPlace, type ZizmorFinding } from "../shared/zizmor-findings.ts";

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
const CHECK_DEFAULTS_READER = ".github/actions/resolve-run-checks-options/check-defaults.ts";
const ZIZMOR_CONFIG_RESOLVER = ".github/actions/resolve-zizmor-config";
const ZIZMOR_INPUTS = ".github/actions/zizmor/collected-files.sh";
const ZIZMOR_AUDITED = [0, 11, 12, 13, 14];
const ZIZMOR_NOT_BLOCKING: Readonly<Record<string, readonly string[]>> = {
  low: [],
  medium: ["Informational", "Low"],
  high: ["Informational", "Low", "Medium"],
};
const BIOME_CONFIG_NAMES = ["biome.json", "biome.jsonc", ".biome.json", ".biome.jsonc"];

const { GH_TOKEN: _token, GITHUB_REPOSITORY: _repository, ...callerEnv } = process.env;

export function git(cwd: string, ...args: string[]): string {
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

const inCiWorkflows = (file: string): string =>
  path.resolve(process.env.CI_WORKFLOWS_DIR ?? "", file);

async function importFromCiWorkflows(file: string): Promise<unknown> {
  return await import(pathToFileURL(inCiWorkflows(file)).href);
}

async function resolveCallerOptions(
  standards: string,
  caller: string,
  optionsJson = "{}",
): Promise<Readonly<Record<string, string>>> {
  const { resolveRunChecksOptions } = (await importFromCiWorkflows(RUN_CHECKS_OPTIONS)) as {
    readonly resolveRunChecksOptions: (
      opts: Readonly<Record<string, unknown>>,
    ) => Readonly<Record<string, string>>;
  };
  const { readCheckDefaults } = (await importFromCiWorkflows(CHECK_DEFAULTS_READER)) as {
    readonly readCheckDefaults: (standardsRoot: string) => unknown;
  };
  const checkDefaults = readCheckDefaults(standards);
  return resolveRunChecksOptions({ rootDir: caller, checkDefaults, optionsJson });
}

async function findStaticAnalysisBreaches(
  tool: string,
  standards: string,
  caller: string,
  extraOptions: Readonly<Record<string, unknown>> = {},
): Promise<Finding[]> {
  const options = await resolveCallerOptions(standards, caller);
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

interface WorkflowJob {
  readonly uses?: string;
  readonly with?: { readonly repository?: string; readonly "options-json"?: string };
}

function listRunChecksOptions(caller: string): string[] {
  const files = git(caller, "ls-files", "-z", "--", ".github/workflows").split("\0");
  const calls = files
    .filter((file) => /\.ya?ml$/u.test(file))
    .flatMap((file) => {
      const text = fs.readFileSync(path.join(caller, file), "utf8");
      const { jobs } = (parseYaml(text) ?? {}) as { jobs?: Record<string, WorkflowJob> | null };
      return Object.values(jobs ?? {});
    })
    .filter(({ uses = "" }) => /\/\.github\/workflows\/run-checks\.yml(?:@|$)/u.test(uses))
    .filter((job) => job.with?.repository === undefined);
  return [...new Set(calls.map((job) => job.with?.["options-json"] ?? "{}"))];
}

function runInCaller(
  caller: string,
  command: string,
  args: readonly string[],
  {
    env = {},
    passing = [0],
  }: { env?: Readonly<Record<string, string>>; passing?: readonly number[] } = {},
): string {
  const { error, status, stdout, stderr } = spawnSync(command, args, {
    cwd: caller,
    env: { ...callerEnv, ...env },
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
  });
  if (error) throw error;
  if (status === null || !passing.includes(status)) {
    throw new Error(`${stdout}${stderr}`.trim() || `${command}: exit code ${String(status)}`);
  }
  return stdout;
}

function resolveZizmorConfig(standards: string, caller: string, scratch: string): string {
  const output = path.join(scratch, "output");
  const run = (script: string, name: string, env: Readonly<Record<string, string>>): string => {
    runInCaller(caller, "bash", [inCiWorkflows(path.join(ZIZMOR_CONFIG_RESOLVER, script))], {
      env: { ...env, RUNNER_TEMP: scratch, GITHUB_OUTPUT: output },
    });
    const lines = fs.readFileSync(output, "utf8").split("\n");
    const line = lines.find((it) => it.startsWith(`${name}=`));
    if (line === undefined) throw new Error(`${script} wrote no output ${name}`);
    return line.slice(name.length + 1);
  };
  const file = run("find-caller-config.sh", "file", { BASE_SHA: "", REPOSITORY: caller });
  return run("resolve-effective-config.sh", "config", {
    CALLER_CONFIG: file,
    STANDARDS_CHECKOUT: standards,
  });
}

function listZizmorInputs(caller: string, paths: string): string[] {
  const targets = paths
    .split(/\s+/u)
    .filter((it) => it && (it !== ".github/actions" || fs.existsSync(path.join(caller, it))));
  const collect = 'source "$1"; shift; for target; do collected "$target"; done';
  const args = ["-euo", "pipefail", "-c", collect, "bash", inCiWorkflows(ZIZMOR_INPUTS)];
  const files = runInCaller(caller, "bash", [...args, ...targets]).split("\0");
  return [...new Set(files.filter(Boolean))];
}

function runZizmor(caller: string, config: string, paths: string): ZizmorFinding[] {
  const report = runInCaller(
    caller,
    "zizmor",
    [
      ...["--offline", "--format=json-v1", "--strict-collection", "--persona=regular"],
      ...["--color=never", "--no-progress", `--config=${config}`, "--"],
      ...listZizmorInputs(caller, paths),
    ],
    { passing: ZIZMOR_AUDITED },
  );
  return JSON.parse(report) as ZizmorFinding[];
}

async function findZizmorBreaches(standards: string, caller: string): Promise<Finding[]> {
  const breaches: Finding[] = [];
  const scratch = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "zizmor-"));
  try {
    for (const optionsJson of listRunChecksOptions(caller)) {
      const options = await resolveCallerOptions(standards, caller, optionsJson);
      const threshold = options["zizmor-fail-on-severity"] ?? "";
      if (options.zizmor === "false" || threshold === "never") continue;
      const notBlocking = ZIZMOR_NOT_BLOCKING[threshold];
      const paths = options["zizmor-paths"];
      if (options.zizmor !== "true" || !notBlocking || !paths) {
        throw new Error(
          `resolve-run-checks-options returned no switch, paths and known threshold for zizmor: "${threshold}"`,
        );
      }
      const config = resolveZizmorConfig(standards, caller, scratch);
      const blocking = runZizmor(caller, config, paths).filter(
        ({ ignored, determinations }) =>
          !ignored && !notBlocking.includes(determinations?.severity ?? ""),
      );
      for (const finding of blocking) {
        const { file = "", line } = findPlace(finding);
        breaches.push({ file, line, rule: finding.ident ?? "", message: finding.desc ?? "" });
      }
    }
    return breaches;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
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
  {
    name: "zizmor",
    sources: [CHECK_DEFAULTS, ".github/zizmor.yaml"],
    findBlocking: findZizmorBreaches,
  },
  workflowPolicyCheck(
    "naming-lint",
    "components/github-actions-conventions",
    ["--mode", "enforcing", "--format", "json"],
    ["schemas/v1/domain-enums.schema.json"],
  ),
  workflowPolicyCheck(
    "workflow-contracts",
    "components/workflow-contracts",
    ["--json"],
    ["components/github-actions-conventions/first-party-refs.mjs"],
  ),
  workflowPolicyCheck(
    "concurrency-policy",
    "components/concurrency-policy",
    ["--json"],
    [
      "components/github-actions-conventions/first-party-refs.mjs",
      "components/workflow-contracts/policy-input.mjs",
      "components/workflow-contracts/slices/constants.mjs",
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

export interface Caller {
  readonly repository: string;
  readonly clone: string;
}

function isCaller({ clone }: Caller): boolean {
  const args = ["grep", "-qF", "workflows/run-checks.yml", "HEAD", "--", ".github/workflows"];
  return spawnSync("git", args, { cwd: clone }).status === 0;
}

export function clonePublicRepositories(directory: string): Caller[] {
  return listPublicRepositories(process.env.GITHUB_REPOSITORY_OWNER ?? "")
    .filter((repository) => repository !== process.env.GITHUB_REPOSITORY)
    .map((repository) => {
      const clone = path.join(directory, repository);
      const url = `https://github.com/${repository}.git`;
      git(".", "clone", "--quiet", "--depth", "1", "--no-tags", "--", url, clone);
      return { repository, clone };
    });
}

export function checkOutStandards(commit: string, directory: string): string {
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

const placeOf = ({ file, line }: Finding): string =>
  line === undefined ? file : `${file}:${String(line)}`;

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
    const knownPlaces = known.get(rule)?.map(placeOf) ?? [];
    const count = knownPlaces.length;
    const [first] = found as [Finding];
    const example = found.find((it) => !knownPlaces.includes(placeOf(it))) ?? first;
    if (found.length > count) {
      process.stdout.write(
        `  ${toOneLine(`${rule}: ${String(count)} -> ${String(found.length)}, as in ${placeOf(example)}: ${example.message}`)}\n`,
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
    "needs-zizmor": String(names.has("zizmor")),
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
    const callers = clonePublicRepositories(path.join(work, "clones")).filter(isCaller);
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
