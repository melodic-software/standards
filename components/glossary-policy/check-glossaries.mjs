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
import { discoverGlossaryTargets } from "./lib/discovery.mjs";
import { createGitTreeSource } from "./lib/git-tree-source.mjs";
import {
  listRepoFiles,
  loadReferencedFiles,
  readRegularTextIfExists,
  readTextIfExists,
} from "./lib/markdown-files.mjs";
import { findUnreferencedTerms } from "./lib/term-usage.mjs";
import {
  compareFindings,
  filterFindingsForChangedFiles,
  README_PATH,
  validateGlossaries,
} from "./lib/validate.mjs";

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
function createRefConfigPort(configPath, readFilePort) {
  const diskPaths = new Set([DEFAULT_POLICY_PATH]);
  if (configPath) {
    diskPaths.add(path.resolve(configPath));
  }
  return (absPath) => (diskPaths.has(absPath) ? readTextIfExists(absPath) : readFilePort(absPath));
}

async function checkWithPorts({
  repoRoot,
  configPath,
  changedFiles,
  readFilePort,
  listFilesPort,
  readConfigPort = readFilePort,
  readReferenceFilePort = readFilePort,
}) {
  const config = await loadConfig({ repoRoot, configPath, readFile: readConfigPort });
  if (Array.isArray(changedFiles) && changedFiles.length === 0) {
    return { findings: [], stats: { ...EMPTY_STATS }, config };
  }
  const trackedPaths = await listFilesPort(repoRoot, config.ignoreDirectories);
  const tracked = new Set(trackedPaths);
  const targets = discoverGlossaryTargets(tracked, config);
  const seedPaths = [...targets.activeGlossaries];
  if (targets.hasMap) seedPaths.push(targets.mapPath);
  if (config.requireReadmePointer && tracked.has(README_PATH)) seedPaths.push(README_PATH);
  const files = await loadReferencedFiles({
    repoRoot,
    trackedPaths,
    seedPaths,
    readFilePort,
  });
  const { findings, stats, terms } = validateGlossaries({ files, trackedPaths, config, targets });
  const inScope = (items) =>
    filterFindingsForChangedFiles(items, changedFiles, [
      REPO_CONFIG_RELATIVE_PATH,
      DDD_CONVENTION_RELATIVE_PATH,
      targets.mapPath,
    ]);
  const scoped = inScope(findings);
  if (config.forbidUnreferencedTerms) {
    const unused = await findUnreferencedTerms({
      terms: inScope(terms),
      referencePaths: targets.referencePaths,
      readFilePort: (file) => readReferenceFilePort(path.join(repoRoot, file)),
    });
    scoped.push(...unused);
    scoped.sort(compareFindings);
  }
  return {
    findings: scoped.map(toPublicFinding),
    stats: { ...stats, findingCount: scoped.length },
    config,
  };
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
    const readReferenceFilePort =
      readFilePort === readTextIfExists ? readRegularTextIfExists : readFilePort;
    return checkWithPorts({ ...options, readFilePort, listFilesPort, readReferenceFilePort });
  }
  const source = createGitTreeSource({ repoRoot: resolvedRoot, ref });
  try {
    const readTreeFile = (absPath) =>
      source.readFilePort(path.relative(resolvedRoot, absPath).replaceAll("\\", "/"));
    return await checkWithPorts({
      ...options,
      readFilePort: readTreeFile,
      readConfigPort: createRefConfigPort(configPath, readTreeFile),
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
