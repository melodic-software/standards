import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { findRepositoryFile } from "../lefthook/lib/biome-layers.mjs";
import { getStandardsRoot, isRunCheckEnabled, loadRepoAutomation } from "./automation-config.mjs";
import {
  CI_WORKFLOWS_REMEDIATION,
  findInCiWorkflows,
  throwOnVersionSkew,
} from "./ci-workflows-checkout.mjs";
import { makeDiagnostic, makeNotCheckedDiagnostic } from "./diagnostic.mjs";
import { findBase, isFullRun, resolveBase } from "./git-base.mjs";

const RESOLVER = ".github/actions/resolve-run-checks-options/resolve.ts";
const ENGINE = ".github/actions/check-static-analysis/run.mjs";
const OPTIONS_OUTPUT = "repo-code-static-analysis-options-json";
const JUDGED_OUTCOMES = new Set(["success", "failure", "skipped"]);
const FINDING_RE = /^\[(?<level>error|warning|advisory)\] (?<text>.+)$/u;
const HIDDEN_ADVISORIES_RE = /^[a-z-]+: \d+ more advisory finding\(s\) not shown$/u;
const LEVEL_RE = /^\[[a-z]+\] /u;
const LOCATION_RE = /^(?<file>[^:]+)(?::(?<line>\d+))?: (?<message>.+)$/u;
const OUTCOME_RE = /^(?<tool>[a-z-]+)-outcome=(?<outcome>.+)$/u;
const OUTPUT_LINES_SHOWN = 5;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

function runNode([script, ...args], env, repoRoot) {
  const logs = ["stdout", "stderr"].map((name) => path.join(env.RUNNER_TEMP, name));
  const descriptors = logs.map((log) => openSync(log, "w"));
  try {
    const { error, status } = spawnSync(process.execPath, [script, ...args], {
      cwd: repoRoot,
      env,
      stdio: ["pipe", ...descriptors],
    });
    if (error) throw error;
    return { status, lines: logs.flatMap((log) => readFileSync(log, "utf8").split(/\r?\n/u)) };
  } finally {
    for (const descriptor of descriptors) closeSync(descriptor);
  }
}

const lastLines = (lines) =>
  lines
    .filter((line) => line.trim())
    .slice(-OUTPUT_LINES_SHOWN)
    .join("\n");

function readOutput(file, name) {
  const prefix = `${name}=`;
  const line = readFileSync(file, "utf8")
    .split("\n")
    .find((entry) => entry.startsWith(prefix));
  return line?.slice(prefix.length) ?? "";
}

function parseFinding(line) {
  if (HIDDEN_ADVISORIES_RE.test(line)) return { severity: "warning", text: line };
  const { level, text } = FINDING_RE.exec(line)?.groups ?? {};
  return text && { severity: level === "advisory" ? "warning" : level, text };
}

function toFinding({ severity, text }, { checkId, repoRoot }) {
  const location = LOCATION_RE.exec(text)?.groups;
  if (!location || !existsSync(path.join(repoRoot, location.file))) {
    return makeDiagnostic({ checkId, severity, message: text });
  }
  const { file, line, message } = location;
  return makeDiagnostic({ checkId, severity, file, line: Number(line), message });
}

function explainNotJudged(tool, lines) {
  const ofTool = lines.filter((line) =>
    [`${tool}:`, `${tool} (`].some((prefix) => line.replace(LEVEL_RE, "").startsWith(prefix)),
  );
  return lastLines(ofTool.length > 0 ? ofTool : lines);
}

const namesStandardsCheckout = (text) =>
  [getStandardsRoot(), JSON.stringify(getStandardsRoot()).slice(1, -1)].some((root) =>
    text.includes(root),
  );

function findUnreadableSettings({ status, lines }, outcomes) {
  const stopped = status !== 0 && outcomes.length === 0 ? lines : [];
  const notJudged = outcomes
    .filter(({ outcome }) => !JUDGED_OUTCOMES.has(outcome))
    .map(({ tool }) => explainNotJudged(tool, lines));
  return [...stopped, ...notJudged].find(namesStandardsCheckout);
}

function toDiagnostics({ status, lines }, outcomes, { checkId, repoRoot }) {
  const findings = lines
    .map(parseFinding)
    .filter(Boolean)
    .map((finding) => toFinding(finding, { checkId, repoRoot }));
  const notJudged = outcomes
    .filter(({ outcome }) => !JUDGED_OUTCOMES.has(outcome))
    .map(({ tool, outcome }) =>
      makeNotCheckedDiagnostic({
        checkId,
        message: `${tool} did not judge this change (${outcome}): ${explainNotJudged(tool, lines)}`,
        remediation: "Correct the cause that the message names, then run the check again.",
      }),
    );
  if (status === 0 && outcomes.length === 0) {
    const silent = makeNotCheckedDiagnostic({
      checkId,
      message:
        "check-static-analysis passed but named no tool, so nothing shows that it judged this change.",
      remediation: "Update the ci-workflows and standards checkouts, then run the check again.",
    });
    return [...findings, silent];
  }
  const diagnostics = [...findings, ...notJudged];
  if (status === 0 || diagnostics.some(({ severity }) => severity === "error")) return diagnostics;
  const unexplained = makeDiagnostic({
    checkId,
    rule: "engine-error",
    message: `check-static-analysis exited ${status}: ${lastLines(lines)}`,
    remediation: "Correct the cause that the output names, then run the check again.",
  });
  return [...diagnostics, unexplained];
}

function listNewFiles(repoRoot, files) {
  if (!existsSync(path.join(repoRoot, ".git"))) return [];
  const { error, status, stdout, stderr } = spawnSync(
    "git",
    ["ls-files", "--others", "--exclude-standard", "-z"],
    { cwd: repoRoot, encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES },
  );
  if (error) throw error;
  if (status !== 0) throw new Error(`git ls-files failed: ${stderr.trim()}`);
  const wanted = new Set(files);
  return stdout.split("\0").filter((file) => wanted.has(file));
}

function speedUpLaterRuns(repoRoot, env) {
  const { status, stdout } = spawnSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
    { cwd: repoRoot, encoding: "utf8", env },
  );
  if (status !== 0) return {};
  const [gitFolder, sharedGitFolder] = stdout.trim().split(/\r?\n/u);
  const inGitFolder = (name) => path.join(gitFolder, name);
  return {
    NODE_COMPILE_CACHE: env.NODE_COMPILE_CACHE ?? inGitFolder("node-compile-cache"),
    AUTOMATION_SA_RESULTS_CACHE_DIR: inGitFolder("static-analysis-cache"),
    AUTOMATION_SA_PACKAGES_CACHE_DIR: path.join(sharedGitFolder, "static-analysis-packages"),
    AUTOMATION_SA_TOOLS_CACHE_DIR:
      env.AUTOMATION_SA_TOOLS_CACHE_DIR ?? inGitFolder("static-analysis-tools"),
  };
}

function runEngine({ checkId, tools, repoRoot, files, base, env, resolver, engine, workDir }) {
  const output = (name, content = "") => {
    const file = path.join(workDir, name);
    writeFileSync(file, content);
    return file;
  };
  const newFiles = listNewFiles(repoRoot, files).map((file) => `${file}\0`);
  const defaultBranch = resolveBase({ repoRoot });
  const shared = {
    ...env,
    ...speedUpLaterRuns(repoRoot, env),
    AUTOMATION_SA_NEW_FILES_LIST: output("new-files", newFiles.join("")),
    BASE_REF: branchName(base),
    CONFIG_PATH: "automation.json",
    GITHUB_STEP_SUMMARY: os.devNull,
    GITHUB_WORKSPACE: repoRoot,
    RUNNER_TEMP: workDir,
    STANDARDS_DIR: getStandardsRoot(),
  };

  const options = output("options");
  const resolved = runNode(
    [resolver],
    { ...shared, GITHUB_OUTPUT: options, OPTIONS_JSON: "{}" },
    repoRoot,
  );
  const optionsJson = readOutput(options, OPTIONS_OUTPUT);
  if (resolved.status !== 0 || !optionsJson) {
    const problem = `resolve-run-checks-options failed: ${lastLines(resolved.lines)}`;
    if (resolved.lines.some(namesStandardsCheckout)) throwOnVersionSkew(problem, env, repoRoot);
    throw new Error(problem);
  }

  const outcomes = output("outcomes");
  const run = runNode(
    tools ? [engine, "--tools", tools.join(",")] : [engine],
    {
      ...shared,
      GITHUB_OUTPUT: outcomes,
      OPTIONS_JSON: optionsJson,
      STATIC_ANALYSIS_DEFAULT_BRANCH: branchName(defaultBranch),
    },
    repoRoot,
  );
  const judged = readFileSync(outcomes, "utf8")
    .split("\n")
    .map((line) => OUTCOME_RE.exec(line)?.groups)
    .filter(Boolean);
  const unreadable = findUnreadableSettings(run, judged);
  if (unreadable) throwOnVersionSkew(unreadable, env, repoRoot);
  return toDiagnostics(run, judged, { checkId, repoRoot });
}

function hasPackageJson(repoRoot) {
  const known = ["--cached", "--others", "--exclude-standard"];
  const { status, stdout } = spawnSync(
    "git",
    ["-C", repoRoot, "ls-files", ...known, ":(glob)**/package.json"],
    { encoding: "utf8" },
  );
  return status !== 0 || stdout !== "";
}

const branchName = (ref) => ref.replace(/^origin\//u, "");

async function runCheck({ checkId, tools }, { repoRoot, files, baseRef, env = process.env }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  const resolver = findInCiWorkflows(RESOLVER, env, repoRoot);
  const engine = findInCiWorkflows(ENGINE, env, repoRoot);
  if (!resolver || !engine) {
    return [
      makeNotCheckedDiagnostic({
        checkId,
        message: "The ci-workflows checkout with the static-analysis engine was not found.",
        remediation: CI_WORKFLOWS_REMEDIATION,
      }),
    ];
  }
  const { base, problems } = isFullRun({ baseRef, env })
    ? { base: "", problems: [] }
    : findBase({ checkId, repoRoot, baseRef });
  if (problems.length > 0) {
    return problems;
  }
  const workDir = mkdtempSync(path.join(os.tmpdir(), "preflight-static-analysis-"));
  try {
    return runEngine({ checkId, tools, repoRoot, files, base, env, resolver, engine, workDir });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function runBiome(options) {
  const { repoRoot } = options;
  const automation = loadRepoAutomation(repoRoot);
  const usesBiome = automation.present || findRepositoryFile(repoRoot) !== undefined;
  return usesBiome && isRunCheckEnabled(automation, "biome")
    ? runCheck({ checkId: "biome", tools: ["biome"] }, options)
    : [];
}

export const runStaticAnalysis = (options) => runCheck({ checkId: "static-analysis" }, options);

export async function runKnip(options) {
  const { repoRoot } = options;
  const isWanted =
    isRunCheckEnabled(loadRepoAutomation(repoRoot), "knip") && hasPackageJson(repoRoot);
  return isWanted ? runCheck({ checkId: "knip", tools: ["knip"] }, options) : [];
}

export async function runGltf(options) {
  return isRunCheckEnabled(loadRepoAutomation(options.repoRoot), "gltf")
    ? runCheck({ checkId: "gltf", tools: ["gltf"] }, options)
    : [];
}
