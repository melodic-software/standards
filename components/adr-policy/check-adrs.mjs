#!/usr/bin/env node

import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  listRepoFiles,
  loadReferencedFiles,
  readTextIfExists,
  runGit,
} from "../glossary-policy/lib/markdown-files.mjs";
import { DEFAULT_POLICY_PATH, loadConfig, REPO_CONFIG_RELATIVE_PATH } from "./lib/config.mjs";
import { assertRepoPath } from "./lib/config-schema.mjs";
import { readHistory } from "./lib/git-history.mjs";
import { adrFileMatcher } from "./lib/parse-adr.mjs";
import { validateAdrs } from "./lib/validate.mjs";

export const CHECK_ID = "adr-policy";
export const PREFLIGHT_SCHEMA_VERSION = "preflight.provider.v1";

const VALID_FORMATS = new Set(["text", "json", "preflight"]);
const LINE_BREAK_RE = /\r?\n/u;
const IGNORED_DIRECTORIES = [".git", "node_modules"];
const HELP = `Usage: node components/adr-policy/check-adrs.mjs [options]
  --repo <path>                Repository root (default .)
  --config <path>              Apply a final policy override
  --format text|json|preflight Output format (default text)
  --files-stdin                Read changed paths, one per line
  --changed-file <path>        Include a changed repo-relative path (repeatable)
  --help                       Show this help
`;

function repositoryReader(root, configPath) {
  const explicit = configPath && path.resolve(configPath);
  return (file) => {
    if (file !== DEFAULT_POLICY_PATH && file !== explicit && existsSync(file)) {
      const relative = path.relative(root, realpathSync(file)).replaceAll("\\", "/");
      assertRepoPath(relative, file);
    }
    return readTextIfExists(file);
  };
}

export async function checkRepository({
  repoRoot,
  configPath = "",
  changedFiles = null,
  readFilePort,
  listFilesPort = listRepoFiles,
  gitPort = runGit,
}) {
  if (!repoRoot?.trim() || !existsSync(repoRoot) || !statSync(repoRoot).isDirectory()) {
    throw new Error(`--repo path is not an existing directory: ${repoRoot}`);
  }
  const root = realpathSync(repoRoot);
  const readFile = readFilePort ?? repositoryReader(root, configPath);
  const { config, sources, configFile } = await loadConfig({
    repoRoot: root,
    configPath,
    readFile,
  });
  if (changedFiles?.length === 0) {
    return { config, notes: [], findings: [], stats: { adrCount: 0, findingCount: 0 } };
  }
  const trackedPaths = await listFilesPort(root, IGNORED_DIRECTORIES);
  const isAdr = adrFileMatcher(config);
  const seedPaths = trackedPaths.filter(isAdr);
  const files = await loadReferencedFiles({
    repoRoot: root,
    trackedPaths,
    seedPaths,
    readFilePort: readFile,
    checkRelativeLinks: config.checkRelativeLinks,
  });
  const canReuseNumber = (file) =>
    isAdr(file) || file === REPO_CONFIG_RELATIVE_PATH || file === configFile;
  const needsHistory = seedPaths.length > 0 && (changedFiles?.some(canReuseNumber) ?? true);
  const { retiredNumbers, notes } = needsHistory
    ? readHistory({
        config,
        hasGit: existsSync(path.join(root, ".git")),
        git: (args) => gitPort(root, args),
      })
    : { retiredNumbers: new Set(), notes: [] };
  const result = validateAdrs({
    files,
    trackedPaths,
    config,
    sources,
    configFile,
    retiredNumbers,
    changedFiles,
  });
  return { ...result, config, notes };
}

async function changedPaths(values, stdin) {
  if (!values["files-stdin"] && !values["changed-file"]) return null;
  const input = values["files-stdin"] ? await text(stdin) : "";
  const paths = input
    .split(LINE_BREAK_RE)
    .map((line) => line.trim())
    .filter(Boolean);
  paths.push(...(values["changed-file"] ?? []));
  return paths.map((file) => assertRepoPath(file.replaceAll("\\", "/"), "Input file path"));
}

function writeOutput({ format, result, ok, stdout, stderr }) {
  const { stats, findings, notes } = result;
  if (format === "json") {
    stdout.write(`${JSON.stringify({ ok, stats, findings, notes }, null, 2)}\n`);
    return;
  }
  for (const note of notes) stderr.write(`${CHECK_ID}: ${note}\n`);
  if (format === "preflight") {
    const diagnostics = findings.map((item) => ({ checkId: CHECK_ID, ...item }));
    stdout.write(`${JSON.stringify({ schemaVersion: PREFLIGHT_SCHEMA_VERSION, diagnostics })}\n`);
    return;
  }
  if (findings.length === 0) {
    stdout.write(`${CHECK_ID}: 0 findings (${stats.adrCount} ADR file(s)).\n`);
  }
  for (const item of findings) {
    stderr.write(
      `${item.file}:${item.line}: ${item.severity} [${item.rule}] ${item.message} ${item.remediation}\n`,
    );
  }
}

export async function main(argv = process.argv.slice(2), io = process) {
  const { stdout, stderr, stdin } = io;
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        repo: { type: "string", default: "." },
        config: { type: "string" },
        format: { type: "string", default: "text" },
        "files-stdin": { type: "boolean" },
        "changed-file": { type: "string", multiple: true },
        help: { type: "boolean" },
      },
    });
    if (values.help) {
      stdout.write(HELP);
      return 0;
    }
    if (!VALID_FORMATS.has(values.format)) {
      throw new Error(`Invalid --format "${values.format}" (expected text, json or preflight).`);
    }
    const result = await checkRepository({
      repoRoot: values.repo,
      configPath: values.config,
      changedFiles: await changedPaths(values, stdin),
    });
    const ok = !result.findings.some((item) => item.severity === "error");
    writeOutput({ format: values.format, result, ok, stdout, stderr });
    return ok ? 0 : 1;
  } catch (error) {
    stderr.write(`${CHECK_ID}: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main();
}
