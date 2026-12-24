#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  DEFAULT_RUNNER_ROLES_PATH,
  loadRunnerRolesManifest,
} from "../runner-roles/runner-roles.mjs";
import { DEFAULT_SWITCHES_PATH, loadSwitchesManifest } from "./switches.mjs";

const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const MODULE_DIR = import.meta.dirname;
export const DEFAULT_ORG_VARS_PATH = path.join(MODULE_DIR, "org-vars.json");
const DEFAULT_REPO_VARS_REL = ".github/repo-vars.json";
const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/u;
const ACTION_FILE_RE = /^\.github\/actions\/.+\/action\.ya?ml$/u;
const VAR_NAME_RE = /^[A-Z][A-Z0-9_]*$/u;
const VAR_REF_RE = /\bvars\.([A-Z][A-Z0-9_]*)\b/gu;
const COMMENT_LINE_RE = /^\s*#/u;
const ALLOW_MARKER_RE = /vars-registry:[ \t]*allow[ \t]+([A-Z][A-Z0-9_]*)[ \t]+(\S[^\n]*)/u;

function isWorkflowOrAction(relPath) {
  return WORKFLOW_FILE_RE.test(relPath) || ACTION_FILE_RE.test(relPath);
}

function normalizePath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
}

export function validateRepoVarsManifest(manifest, location = DEFAULT_REPO_VARS_REL) {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`${location} must be a JSON object`);
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(
      `${location}: unsupported schemaVersion ${JSON.stringify(manifest.schemaVersion)}`,
    );
  }
  if (!Array.isArray(manifest.vars)) {
    throw new Error(`${location}: vars must be an array`);
  }
  const names = new Set();
  for (const entry of manifest.vars) {
    const name = typeof entry === "string" ? entry : entry?.name;
    if (typeof name !== "string" || !VAR_NAME_RE.test(name)) {
      throw new Error(`${location}: invalid variable name ${JSON.stringify(name)}`);
    }
    if (names.has(name)) {
      throw new Error(`${location}: duplicate variable name ${name}`);
    }
    names.add(name);
  }
  return { schemaVersion: 1, vars: [...names] };
}

async function loadOptionalRepoVars(root, explicitPath) {
  const target = explicitPath ?? path.join(root, DEFAULT_REPO_VARS_REL);
  if (!existsSync(target)) {
    if (explicitPath !== null) {
      throw new Error(`repo-vars file not found: ${target}`);
    }
    return { present: false, path: null, vars: [] };
  }
  const parsed = JSON.parse(await readFile(target, "utf8"));
  const validated = validateRepoVarsManifest(parsed, target);
  return { present: true, path: target, vars: validated.vars };
}

async function listTrackedFiles(root, { useGit = true } = {}) {
  if (useGit) {
    try {
      const stdout = execFileSync("git", ["-C", root, "ls-files", "-z"], {
        encoding: "utf8",
        maxBuffer: GIT_MAX_BUFFER,
      });
      return stdout
        .split("\0")
        .filter((entry) => entry.length > 0)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return walkFiles(root);
    }
  }
  return walkFiles(root);
}

async function walkFiles(root) {
  const results = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  }
  await walk(root);
  return results.sort((a, b) => a.localeCompare(b));
}

function isAllowedInline(lines, index, varName) {
  for (const candidate of [lines[index], lines[index - 1]]) {
    const match = ALLOW_MARKER_RE.exec(candidate ?? "");
    if (match && match[1] === varName) return true;
  }
  return false;
}

export function extractVarReferences(text, relPath) {
  const refs = [];
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (COMMENT_LINE_RE.test(line)) continue;
    VAR_REF_RE.lastIndex = 0;
    let match = VAR_REF_RE.exec(line);
    while (match !== null) {
      const name = match[1];
      if (!isAllowedInline(lines, index, name)) {
        refs.push({ name, file: relPath, line: index + 1 });
      }
      match = VAR_REF_RE.exec(line);
    }
  }
  return refs;
}

export function validateOrgVarsManifest(manifest, location = DEFAULT_ORG_VARS_PATH) {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`${location} must be a JSON object`);
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(
      `${location}: unsupported schemaVersion ${JSON.stringify(manifest.schemaVersion)}`,
    );
  }
  if (!Array.isArray(manifest.variables)) {
    throw new Error(`${location}: variables must be an array`);
  }
  const names = new Set();
  for (const entry of manifest.variables) {
    const name = entry?.name;
    if (typeof name !== "string" || !VAR_NAME_RE.test(name)) {
      throw new Error(`${location}: invalid variable name ${JSON.stringify(name)}`);
    }
    if (names.has(name)) {
      throw new Error(`${location}: duplicate variable name ${name}`);
    }
    names.add(name);
  }
  return { schemaVersion: 1, variables: [...names] };
}

async function loadOptionalOrgVars(orgVarsPath) {
  if (!orgVarsPath || !existsSync(orgVarsPath)) {
    return { schemaVersion: 1, variables: [] };
  }
  const parsed = JSON.parse(await readFile(orgVarsPath, "utf8"));
  return validateOrgVarsManifest(parsed, orgVarsPath);
}

function collectUnusedVarFindings({
  repoVars,
  root,
  referencedNames,
  checkUnusedOrg,
  orgSwitchNames,
  switchesPath,
}) {
  const findings = [];
  const repoVarsRel = repoVars.path
    ? normalizePath(path.relative(root, repoVars.path))
    : DEFAULT_REPO_VARS_REL;
  for (const declared of repoVars.vars) {
    if (referencedNames.has(declared)) continue;
    findings.push({
      rule: "unused-declared-var",
      file: repoVarsRel,
      line: 1,
      name: declared,
      message: `Dead repository variable \`${declared}\` declared in ${repoVarsRel} is never referenced in workflows or actions. Fix: delete the unused entry from ${repoVarsRel}. Not a fix: leaving dead configuration switches declared.`,
    });
  }
  if (!checkUnusedOrg) return findings;
  const switchesRel = normalizePath(path.relative(root, switchesPath));
  for (const declared of orgSwitchNames) {
    if (referencedNames.has(declared)) continue;
    findings.push({
      rule: "unused-org-switch",
      file: switchesRel,
      line: 1,
      name: declared,
      message: `Org switch \`${declared}\` declared in switches.json is not referenced in any scanned workflow or action. Fix: remove the retired switch from switches.json or verify estate coverage. Not a fix: leaving dead switches registered.`,
    });
  }
  return findings;
}

async function scanFileVarRefs({ root, rel, allowedNames, referencedNames, findings }) {
  const full = path.join(root, rel);
  let stat;
  try {
    stat = await lstat(full);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  if (!stat.isFile()) return false;
  const text = await readFile(full, "utf8");
  for (const ref of extractVarReferences(text, rel)) {
    referencedNames.add(ref.name);
    if (allowedNames.has(ref.name)) continue;
    findings.push({
      rule: "unregistered-var",
      file: ref.file,
      line: ref.line,
      name: ref.name,
      message: `Unregistered Actions variable \`vars.${ref.name}\`. Fix: register it in components/configuration-switches/switches.json (org-wide) or .github/repo-vars.json (repo-local), or remove the stale reference. Not a fix: suppressing the check or inventing an alias.`,
    });
  }
  return true;
}

export async function scanVarsRegistry({
  root,
  switchesPath = DEFAULT_SWITCHES_PATH,
  runnerRolesPath = DEFAULT_RUNNER_ROLES_PATH,
  orgVarsPath = DEFAULT_ORG_VARS_PATH,
  repoVarsPath = null,
  checkUnusedOrg = false,
  useGit = true,
}) {
  const [switchesCatalog, runnerRolesManifest, orgVarsManifest, repoVars] = await Promise.all([
    loadSwitchesManifest(switchesPath),
    loadRunnerRolesManifest(runnerRolesPath),
    loadOptionalOrgVars(orgVarsPath),
    loadOptionalRepoVars(root, repoVarsPath),
  ]);

  const orgSwitchNames = new Set(switchesCatalog.switches.map((entry) => entry.name));
  const allowedNames = new Set([
    ...orgSwitchNames,
    ...orgVarsManifest.variables,
    ...runnerRolesManifest.roles.map((entry) => entry.variable),
    ...repoVars.vars,
  ]);

  const allFiles = await listTrackedFiles(root, { useGit });
  const targetFiles = allFiles.map(normalizePath).filter(isWorkflowOrAction);

  const findings = [];
  const referencedNames = new Set();
  let filesScanned = 0;

  for (const rel of targetFiles) {
    if (await scanFileVarRefs({ root, rel, allowedNames, referencedNames, findings })) {
      filesScanned += 1;
    }
  }

  findings.push(
    ...collectUnusedVarFindings({
      repoVars,
      root,
      referencedNames,
      checkUnusedOrg,
      orgSwitchNames,
      switchesPath,
    }),
  );

  return {
    filesScanned,
    referencedVars: [...referencedNames].sort((a, b) => a.localeCompare(b)),
    findings,
  };
}

export function parseArguments(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      root: { default: ".", type: "string" },
      switches: { default: DEFAULT_SWITCHES_PATH, type: "string" },
      "runner-roles": { default: DEFAULT_RUNNER_ROLES_PATH, type: "string" },
      "org-vars": { default: DEFAULT_ORG_VARS_PATH, type: "string" },
      "repo-vars": { type: "string" },
      "check-unused-org": { default: false, type: "boolean" },
      mode: { default: "enforcing", type: "string" },
      json: { default: false, type: "boolean" },
    },
    strict: true,
  });
  if (!["enforcing", "advisory"].includes(values.mode)) {
    throw new Error(`--mode must be enforcing or advisory, got ${values.mode}`);
  }
  return {
    root: path.resolve(values.root),
    switchesPath: path.resolve(values.switches),
    runnerRolesPath: path.resolve(values["runner-roles"]),
    orgVarsPath: path.resolve(values["org-vars"]),
    repoVarsPath: values["repo-vars"] ? path.resolve(values["repo-vars"]) : null,
    checkUnusedOrg: values["check-unused-org"],
    mode: values.mode,
    json: values.json,
  };
}

async function main() {
  try {
    const opts = parseArguments(process.argv.slice(2));
    const { filesScanned, referencedVars, findings } = await scanVarsRegistry(opts);
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: findings.length === 0 || opts.mode === "advisory", mode: opts.mode, filesScanned, referencedVars, findings }, null, 2)}\n`,
      );
    } else if (findings.length === 0) {
      process.stdout.write(
        `vars-registry (${opts.mode}): ${filesScanned} file(s) scanned, ${referencedVars.length} registered var(s) referenced, 0 findings.\n`,
      );
    } else {
      for (const item of findings) {
        process.stderr.write(`${item.file}:${item.line}: ${item.rule}: ${item.message}\n`);
      }
    }
    if (findings.length > 0 && opts.mode === "enforcing") {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`vars-registry: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
