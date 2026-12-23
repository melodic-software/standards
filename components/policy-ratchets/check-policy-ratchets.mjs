#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { decodeBidiCandidateBytes, isBinaryPath, isKnownTextPath } from "./lib/code-scanners.mjs";
import {
  DEFAULT_RATCHETS,
  evaluatePolicyRatchets,
  mergeEvaluations,
  resolvePolicyRatchetSettings,
  strictestMode,
  strictestResult,
} from "./lib/evaluator.mjs";

export {
  DEFAULT_RATCHETS,
  evaluatePolicyRatchets,
  mergeEvaluations,
  resolvePolicyRatchetSettings,
  strictestMode,
  strictestResult,
};

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SKIP_PATH_PATTERN = /(?:^|\/)(?:node_modules|vendor|fixtures|testdata|__snapshots__)\//u;
const GITHUB_FIXTURES_PATTERN = /^\.github\/(?:workflows|actions)\/(?:.+\/)?fixtures\//u;
const CONFIG_PROBE_ORDER = ["automation.json", ".github/automation.json"];
const REGULAR_FILE_MODES = new Set(["100644", "100755"]);
const VALID_MODES = new Set(["auto", "enforcing", "advisory"]);

export class ConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigurationError";
  }
}

function normalizeConfigPath(explicitPath) {
  const raw = String(explicitPath ?? "").trim();
  if (!raw) return "";
  const normalized = path.posix.normalize(raw.replaceAll("\\", "/"));
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.endsWith("/") ||
    path.posix.isAbsolute(normalized)
  ) {
    throw new ConfigurationError(
      `policy-ratchets: --config ${raw} must be a repository-relative path to a file.`,
    );
  }
  return normalized;
}

function gitOutput(rootDir, args) {
  try {
    return execFileSync("git", args, {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

function gitTreeExists(rootDir, ref) {
  if (!ref || ref.startsWith("-")) return false;
  return gitOutput(rootDir, ["rev-parse", "--verify", "--quiet", `${ref}^{tree}`]) !== null;
}

function resolveBaseRef(rootDir, rawBaseRef) {
  const trimmed = String(rawBaseRef ?? "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("-")) {
    throw new ConfigurationError(`policy-ratchets: invalid --base-ref ${trimmed}`);
  }
  if (gitTreeExists(rootDir, trimmed)) return trimmed;
  const remoteRef = `refs/remotes/origin/${trimmed}`;
  if (gitTreeExists(rootDir, remoteRef)) return remoteRef;
  const branch = trimmed.replace(/^(?:refs\/remotes\/)?origin\//u, "");
  throw new ConfigurationError(
    `base ref ${trimmed} does not resolve in ${rootDir}. Fix: run git fetch origin ${branch}:refs/remotes/origin/${branch}, then run again. Not a fix: running without --base-ref.`,
  );
}

function listTrackedFiles(rootDir) {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: rootDir,
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.replaceAll("\\", "/"));
}

function listChangedTrackedFiles(rootDir, baseRef) {
  const diffTarget = baseRef || "HEAD";
  const out = execFileSync("git", ["diff", "--name-only", "-z", diffTarget], {
    cwd: rootDir,
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
  });
  return out
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.replaceAll("\\", "/"));
}

function resolveExplicitFiles(rootDir, explicitFiles) {
  if (!explicitFiles || explicitFiles.length === 0) return null;
  const resolved = [];
  for (const raw of explicitFiles) {
    const abs = path.resolve(rootDir, raw);
    const rel = path.relative(rootDir, abs).replaceAll("\\", "/");
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new ConfigurationError(`--files path escapes rootDir: ${raw}`);
    }
    resolved.push(rel);
  }
  return [...new Set(resolved)];
}

function resolveAttrSource(rootDir, baseRef) {
  if (baseRef && gitTreeExists(rootDir, baseRef)) return baseRef;
  return gitTreeExists(rootDir, "origin/HEAD") ? "origin/HEAD" : "";
}

function parseGitAttrBinaryPaths(stdout) {
  const binarySet = new Set();
  const tokens = stdout.toString("utf8").split("\0");
  for (let i = 0; i + 2 < tokens.length; i += 3) {
    const file = tokens[i]?.replaceAll("\\", "/") ?? "";
    const attr = tokens[i + 1] ?? "";
    const val = tokens[i + 2] ?? "";
    const isBinary = (attr === "binary" && val === "set") || (attr === "text" && val === "unset");
    if (file && isBinary) binarySet.add(file);
  }
  return binarySet;
}

export function collectGitBinaryPaths(rootDir, candidates, baseRef = "") {
  const unknownPaths = candidates.filter((p) => !isBinaryPath(p) && !isKnownTextPath(p));
  if (unknownPaths.length === 0) return new Set();
  const attrSource = resolveAttrSource(rootDir, baseRef);
  const args = attrSource
    ? ["check-attr", `--source=${attrSource}`, "--stdin", "-z", "binary", "text"]
    : ["check-attr", "--stdin", "-z", "binary", "text"];
  const res = spawnSync("git", args, {
    cwd: rootDir,
    input: `${unknownPaths.join("\0")}\0`,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.status !== 0 || !res.stdout) return new Set();
  return parseGitAttrBinaryPaths(res.stdout);
}

function readScanEntry(rootDir, normalized) {
  const full = path.join(rootDir, normalized);
  if (!existsSync(full)) return null;
  const stat = lstatSync(full);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) return null;
  const raw = readFileSync(full);
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  return { path: normalized, content: decodeBidiCandidateBytes(bytes), bytes };
}

function collectPolicyScanFiles(rootDir, trackedFiles) {
  const files = [];
  const bidiFiles = [];
  for (const normalized of trackedFiles) {
    if (isBinaryPath(normalized)) continue;
    const isGithubFixture = GITHUB_FIXTURES_PATTERN.test(normalized);
    const isSkipped = SKIP_PATH_PATTERN.test(normalized);
    if (isSkipped && !isGithubFixture) continue;
    const entry = readScanEntry(rootDir, normalized);
    if (!entry) continue;
    bidiFiles.push(entry);
    if (!isSkipped) files.push(entry);
  }
  return { files, bidiFiles };
}

function requireValidMode(source, key, mode) {
  if (mode === undefined || VALID_MODES.has(mode)) return;
  throw new ConfigurationError(
    `${source}: ${key} is ${JSON.stringify(mode)}. Fix: delete the key to use the shared mode, or set it to enforcing. Not a fix: advisory or auto, which let findings through.`,
  );
}

function extractRatchetsFromAutomationJson(parsed, source) {
  const ratchets = parsed?.checks?.ratchets ?? {};
  const modeOverride = parsed?.checks?.runChecks?.policyRatchetsMode;
  requireValidMode(source, "checks.ratchets.mode", ratchets.mode);
  requireValidMode(source, "checks.runChecks.policyRatchetsMode", modeOverride);
  return modeOverride === undefined ? ratchets : { ...ratchets, mode: modeOverride };
}

function configCandidates(normalized) {
  if (!normalized || normalized === "automation.json") return CONFIG_PROBE_ORDER;
  return [normalized, ...CONFIG_PROBE_ORDER.filter((c) => c !== normalized)];
}

function loadWorkingTreeConfig(rootDir, explicitPath) {
  const normalized = normalizeConfigPath(explicitPath);
  const found = configCandidates(normalized).find((c) => existsSync(path.join(rootDir, c)));
  if (!found) {
    return { ratchets: {}, source: "working tree (no config file; shipped defaults)" };
  }
  const parsed = JSON.parse(readFileSync(path.join(rootDir, found), "utf8"));
  return {
    ratchets: extractRatchetsFromAutomationJson(parsed, found),
    source: `working tree:${found}`,
  };
}

function findConfigBlob(rootDir, baseRef, filePath) {
  const listing = gitOutput(rootDir, ["ls-tree", "-z", baseRef, "--", filePath]);
  if (!listing) return null;
  for (const record of listing.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0 || record.slice(tab + 1) !== filePath) continue;
    const [mode, , oid] = record.slice(0, tab).split(" ");
    if (!REGULAR_FILE_MODES.has(mode ?? "")) {
      throw new ConfigurationError(
        `policy-ratchets: ${baseRef}:${filePath} has mode ${String(mode)}; base config must be a regular file.`,
      );
    }
    return oid ?? null;
  }
  return null;
}

function loadBaseConfig(rootDir, baseRef, explicitPath) {
  const normalized = normalizeConfigPath(explicitPath);
  for (const candidate of configCandidates(normalized)) {
    const oid = findConfigBlob(rootDir, baseRef, candidate);
    if (!oid) continue;
    const raw = gitOutput(rootDir, ["cat-file", "blob", oid]);
    if (raw === null) continue;
    try {
      return {
        ratchets: extractRatchetsFromAutomationJson(JSON.parse(raw), candidate),
        source: `${baseRef}:${candidate}`,
      };
    } catch (error) {
      return {
        ratchets: {},
        source: `${baseRef}:${candidate} (invalid; shipped defaults)`,
        warning: `policy-ratchets: ${baseRef}:${candidate} is invalid (${error.message}); using shipped defaults plus head settings.`,
      };
    }
  }
  return { ratchets: {}, source: `${baseRef} (no config file; shipped defaults)` };
}

function collectBaseSnapshot(rootDir, baseRef, headFiles) {
  const mergeBase = gitOutput(rootDir, ["merge-base", baseRef, "HEAD"])?.trim() || baseRef;
  const changedFiles = listChangedTrackedFiles(rootDir, mergeBase);
  const changedSet = new Set(changedFiles);
  const baseFiles = [];
  for (const file of headFiles) {
    if (!changedSet.has(file.path)) {
      baseFiles.push({ path: file.path, content: file.content });
      continue;
    }
    const content = gitOutput(rootDir, ["show", `${mergeBase}:${file.path}`]);
    if (content !== null) {
      baseFiles.push({ path: file.path, content });
    }
  }
  return { baseFiles, changedFiles };
}

function loadMutationReport(rootDir, reportPath) {
  if (!reportPath) return undefined;
  const full = path.isAbsolute(reportPath) ? reportPath : path.join(rootDir, reportPath);
  if (!existsSync(full)) return undefined;
  return JSON.parse(readFileSync(full, "utf8"));
}

export function runPolicyRatchets(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const baseRef = options.baseRef ? resolveBaseRef(rootDir, options.baseRef) : "";
  const headSettings = loadWorkingTreeConfig(rootDir, options.configPath);
  const baseSettings = baseRef ? loadBaseConfig(rootDir, baseRef, options.configPath) : null;

  const explicitFiles = resolveExplicitFiles(rootDir, options.files);
  const trackedFiles =
    explicitFiles ??
    (options.changedOnly ? listChangedTrackedFiles(rootDir, "") : listTrackedFiles(rootDir));
  const gitBinaryPaths = collectGitBinaryPaths(rootDir, trackedFiles, baseRef);
  const { files, bidiFiles } = collectPolicyScanFiles(rootDir, trackedFiles);
  const baseSnapshot = baseRef ? collectBaseSnapshot(rootDir, baseRef, files) : undefined;
  const mutationReport = loadMutationReport(rootDir, options.mutationReportPath);
  const mode = VALID_MODES.has(options.mode) ? options.mode : "auto";

  const evaluateWith = (settings) =>
    evaluatePolicyRatchets({
      files,
      bidiFiles,
      gitBinaryPaths,
      ...(baseSnapshot
        ? { baseFiles: baseSnapshot.baseFiles, changedFiles: baseSnapshot.changedFiles }
        : {}),
      ...(mutationReport ? { mutationReport } : {}),
      ratchets: settings.ratchets,
      mode,
    });

  if (!baseSettings) {
    return {
      ...evaluateWith(headSettings),
      configSource: headSettings.source,
    };
  }
  const baseEval = evaluateWith(baseSettings);
  const headEval = evaluateWith(headSettings);
  return {
    ...mergeEvaluations(baseEval, headEval),
    configSource: baseSettings.source,
    ...(baseSettings.warning ? { configWarning: baseSettings.warning } : {}),
  };
}

function consumeOptionValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new ConfigurationError(`${flag} requires a value`);
  }
  return value;
}

const VALUE_FLAG_KEYS = new Map([
  ["--root", "rootDir"],
  ["--config", "configPath"],
  ["--base-ref", "baseRef"],
  ["--mutation-report", "mutationReportPath"],
]);

function applyArgToken(argv, index, state) {
  const arg = argv[index];
  if (arg === "--changed") {
    state.changedOnly = true;
    state.collectingFiles = false;
    return index;
  }
  if (arg === "--json") {
    state.json = true;
    state.collectingFiles = false;
    return index;
  }
  if (arg === "--files") {
    state.collectingFiles = true;
    return index;
  }
  if (arg === "--mode") {
    const value = consumeOptionValue(argv, index, "--mode");
    if (!VALID_MODES.has(value)) {
      throw new ConfigurationError(`--mode must be auto, enforcing, or advisory, got ${value}`);
    }
    state.mode = value;
    state.collectingFiles = false;
    return index + 1;
  }
  const valueKey = VALUE_FLAG_KEYS.get(arg);
  if (valueKey) {
    state[valueKey] = consumeOptionValue(argv, index, arg);
    state.collectingFiles = false;
    return index + 1;
  }
  if (arg.startsWith("--")) throw new ConfigurationError(`Unknown option: ${arg}`);
  if (state.collectingFiles) {
    state.files.push(arg);
    return index;
  }
  throw new ConfigurationError(`Unexpected positional argument: ${arg}`);
}

export function parseArguments(argv, env = process.env) {
  const state = {
    rootDir: env.GITHUB_WORKSPACE || process.cwd(),
    configPath: env.AUTOMATION_CONFIG_PATH || "",
    baseRef: env.BASE_REF || "",
    mode: VALID_MODES.has(env.POLICY_RATCHETS_MODE) ? env.POLICY_RATCHETS_MODE : "auto",
    mutationReportPath: env.MUTATION_REPORT_PATH || "",
    files: [],
    changedOnly: argv.includes("--changed"),
    json: argv.includes("--json"),
    collectingFiles: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    i = applyArgToken(argv, i, state);
  }
  const { collectingFiles: _unused, ...options } = state;
  return options;
}

function writeTextReport(result) {
  for (const item of result.blockingFindings) {
    const loc = item.line ? `:${String(item.line)}` : "";
    process.stderr.write(`[error] ${item.file}${loc}: [${item.rule}] ${item.message}\n`);
  }
  for (const item of result.advisoryFindings) {
    const loc = item.line ? `:${String(item.line)}` : "";
    process.stdout.write(`[advisory] ${item.file}${loc}: [${item.rule}] ${item.message}\n`);
  }
  if (result.configWarning) process.stdout.write(`warning: ${result.configWarning}\n`);
  process.stdout.write(
    `policy-ratchets (${result.mode}): ${String(result.blockingFindings.length)} blocking, ${String(result.advisoryFindings.length)} advisory (${result.configSource}).\n`,
  );
}

function main() {
  try {
    const options = parseArguments(process.argv.slice(2));
    const result = runPolicyRatchets(options);
    if (options.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      writeTextReport(result);
    }
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`policy-ratchets: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
