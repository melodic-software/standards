#!/usr/bin/env node

import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  DDD_CONVENTION_RELATIVE_PATH,
  DEFAULT_POLICY_PATH,
  loadConfig,
  REPO_CONFIG_RELATIVE_PATH,
} from "./lib/config.mjs";
import { createGitTreeSource } from "./lib/git-tree-source.mjs";
import { listRepoFiles, loadReferencedFiles, readTextIfExists } from "./lib/markdown-files.mjs";
import { filterFindingsForChangedFiles, README_PATH, validateGlossaries } from "./lib/validate.mjs";

export const CHECK_ID = "glossary-policy";
export const PREFLIGHT_SCHEMA_VERSION = "preflight.provider.v1";

const VALID_FORMATS = new Set(["text", "json", "preflight"]);

const EMPTY_STATS = Object.freeze({
  glossaryCount: 0,
  canonicalGlossaryCount: 0,
  additionalGlossaryCount: 0,
  termCount: 0,
  hasMap: false,
  sharedTermCount: 0,
  findingCount: 0,
});

function collectSeedPaths(trackedPaths, config) {
  const ignoreSet = new Set(config.ignoreDirectories);
  const additionalSet = new Set(config.additionalGlossaryPaths);
  const mapPath = config.glossaryMapPath ?? config.glossaryMapFileName;
  const seeds = [];

  for (const relPath of trackedPaths) {
    if (relPath === mapPath || additionalSet.has(relPath)) {
      seeds.push(relPath);
      continue;
    }
    const segments = relPath.split("/");
    if (segments.slice(0, -1).some((segment) => ignoreSet.has(segment))) {
      continue;
    }
    if (path.posix.basename(relPath) === config.glossaryFileName) {
      seeds.push(relPath);
    }
  }
  if (config.requireReadmePointer && trackedPaths.includes(README_PATH)) {
    seeds.push(README_PATH);
  }
  return seeds;
}

function toPublicFinding({ rule, file, line, message, remediation }) {
  return { rule, file, line, message, remediation };
}

function toPreflightDiagnostics(findings) {
  return findings.map((item) => ({
    checkId: CHECK_ID,
    rule: item.rule,
    severity: "error",
    file: item.file,
    line: item.line,
    message: item.message,
    remediation: item.remediation,
  }));
}

// Why: the default policy and explicit --config belong to the caller, so they stay disk reads.
function createRefReadPort({ repoRoot, configPath, source }) {
  const diskPaths = new Set([DEFAULT_POLICY_PATH]);
  if (configPath) {
    diskPaths.add(path.resolve(configPath));
  }
  return async (absPath) =>
    diskPaths.has(absPath)
      ? readTextIfExists(absPath)
      : source.readFilePort(path.relative(repoRoot, absPath).replaceAll("\\", "/"));
}

async function checkWithPorts({ repoRoot, configPath, changedFiles, readFilePort, listFilesPort }) {
  const config = await loadConfig({ repoRoot, configPath, readFile: readFilePort });
  if (Array.isArray(changedFiles) && changedFiles.length === 0) {
    return { findings: [], stats: { ...EMPTY_STATS }, config };
  }
  const trackedPaths = await listFilesPort(repoRoot, config.ignoreDirectories);
  const files = await loadReferencedFiles({
    repoRoot,
    trackedPaths,
    seedPaths: collectSeedPaths(trackedPaths, config),
    readFilePort,
  });
  const result = validateGlossaries({ files, trackedPaths, config });
  const scoped = filterFindingsForChangedFiles(result.findings, changedFiles, [
    REPO_CONFIG_RELATIVE_PATH,
    DDD_CONVENTION_RELATIVE_PATH,
    config.glossaryMapPath ?? config.glossaryMapFileName,
  ]).map(toPublicFinding);
  return { findings: scoped, stats: { ...result.stats, findingCount: scoped.length }, config };
}

export async function checkRepository({
  repoRoot,
  configPath = "",
  changedFiles = null,
  ref = "",
  readFilePort = readTextIfExists,
  listFilesPort = listRepoFiles,
}) {
  const resolvedRoot = path.resolve(repoRoot);
  if (!existsSync(resolvedRoot) || !statSync(resolvedRoot).isDirectory()) {
    throw new Error(`--repo path is not an existing directory: ${repoRoot}`);
  }
  const options = { repoRoot: resolvedRoot, configPath, changedFiles };
  if (!ref) {
    return checkWithPorts({ ...options, readFilePort, listFilesPort });
  }
  const source = createGitTreeSource({ repoRoot: resolvedRoot, ref });
  try {
    return await checkWithPorts({
      ...options,
      readFilePort: createRefReadPort({ repoRoot: resolvedRoot, configPath, source }),
      listFilesPort: source.listFilesPort,
    });
  } finally {
    source.close();
  }
}

function parseFilesStdin(rawText, repoRoot) {
  const normalized = [];
  for (const rawLine of rawText.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const posixPath = trimmed.replaceAll("\\", "/");
    if (path.isAbsolute(trimmed) || path.posix.isAbsolute(posixPath)) {
      throw new Error(`Input file path must be repo-relative: ${trimmed}`);
    }
    const abs = path.resolve(repoRoot, posixPath);
    const rel = path.relative(repoRoot, abs).replaceAll("\\", "/");
    if (!rel || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) {
      throw new Error(`Input file path escapes repository root: ${trimmed}`);
    }
    normalized.push(rel);
  }
  return [...new Set(normalized)].sort((a, b) => a.localeCompare(b));
}

async function readStreamText(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseArguments(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      repo: { type: "string", default: "" },
      root: { type: "string", default: "" },
      config: { type: "string", default: "" },
      ref: { type: "string" },
      "files-stdin": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      format: { type: "string", default: "" },
    },
    strict: true,
  });

  const repo = values.repo || values.root || ".";
  if (repo.trim().length === 0) {
    throw new Error("--repo must be a non-empty directory path.");
  }
  const format = values.format || (values.json ? "json" : "text");
  if (!VALID_FORMATS.has(format)) {
    throw new Error(`Invalid --format "${format}" (expected "text", "json", or "preflight").`);
  }
  if (values.ref !== undefined && values.ref.trim().length === 0) {
    throw new Error("--ref must be a non-empty git ref.");
  }
  return {
    repoRoot: path.resolve(repo),
    ref: values.ref ?? "",
    configPath: values.config,
    filesStdin: values["files-stdin"],
    format,
  };
}

function writeOutput(format, result, stdout, stderr) {
  if (format === "preflight") {
    const payload = {
      schemaVersion: PREFLIGHT_SCHEMA_VERSION,
      diagnostics: toPreflightDiagnostics(result.findings),
    };
    stdout.write(`${JSON.stringify(payload)}\n`);
    return;
  }
  if (format === "json") {
    const payload = {
      ok: result.findings.length === 0,
      stats: result.stats,
      findings: result.findings,
    };
    stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  if (result.findings.length === 0) {
    stdout.write(
      `glossary-policy: 0 findings (${result.stats.glossaryCount} glossary file(s), ${result.stats.termCount} term(s)).\n`,
    );
    return;
  }
  for (const item of result.findings) {
    stderr.write(
      `${item.file}:${item.line}: [${item.rule}] ${item.message} Fix: ${item.remediation}\n`,
    );
  }
}

export async function main(argv = process.argv.slice(2), io = process) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const stdin = io.stdin ?? process.stdin;

  try {
    const options = parseArguments(argv);
    const changedFiles = options.filesStdin
      ? parseFilesStdin(await readStreamText(stdin), options.repoRoot)
      : null;
    const result = await checkRepository({
      repoRoot: options.repoRoot,
      configPath: options.configPath,
      changedFiles,
      ref: options.ref,
    });
    writeOutput(options.format, result, stdout, stderr);
    return result.findings.length > 0 ? 1 : 0;
  } catch (error) {
    stderr.write(`glossary-policy: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main();
}
