#!/usr/bin/env node

import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { listTrackedFiles } from "../literal-ban-policy/check-literal-bans.mjs";
import { isWorkflowOrAction, normalizePath } from "../literal-ban-policy/lib/repository-paths.mjs";
import {
  DEFAULT_RUNNER_ROLES_PATH,
  loadRunnerRolesManifest,
} from "../runner-roles/runner-roles.mjs";
import { DEFAULT_SWITCHES_PATH, loadSwitchesManifest } from "./switches.mjs";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_ORG_VARS_PATH = path.join(MODULE_DIR, "org-vars.json");
const DEFAULT_REPO_VARS_REL = ".github/repo-vars.json";
const VAR_NAME_RE = /^[A-Z][A-Z0-9_]*$/u;
const VAR_REF_RE = /\bvars\.([A-Z][A-Z0-9_]*)\b/gu;
const COMMENT_LINE_RE = /^\s*#/u;
const ALLOW_MARKER_RE = /vars-registry:[ \t]*allow[ \t]+([A-Z][A-Z0-9_]*)[ \t]+(\S[^\n]*)/u;

function readVariableNames({ manifest, location, listKey, readName }) {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`${location} must be a JSON object`);
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(
      `${location}: unsupported schemaVersion ${JSON.stringify(manifest.schemaVersion)}`,
    );
  }
  if (!Array.isArray(manifest[listKey])) {
    throw new Error(`${location}: ${listKey} must be an array`);
  }
  const names = new Set();
  for (const entry of manifest[listKey]) {
    const name = readName(entry);
    if (typeof name !== "string" || !VAR_NAME_RE.test(name)) {
      throw new Error(`${location}: invalid variable name ${JSON.stringify(name)}`);
    }
    if (names.has(name)) {
      throw new Error(`${location}: duplicate variable name ${name}`);
    }
    names.add(name);
  }
  return [...names];
}

export function validateRepoVarsManifest(manifest, location = DEFAULT_REPO_VARS_REL) {
  const readName = (entry) => (typeof entry === "string" ? entry : entry?.name);
  const vars = readVariableNames({ manifest, location, listKey: "vars", readName });
  return { schemaVersion: 1, vars };
}

async function loadOptionalRepoVars(root, explicitPath) {
  const target = explicitPath ?? path.join(root, DEFAULT_REPO_VARS_REL);
  if (!existsSync(target)) {
    if (explicitPath !== null) {
      throw new Error(`repo-vars file not found: ${target}`);
    }
    return { path: null, vars: [] };
  }
  const parsed = JSON.parse(await readFile(target, "utf8"));
  const validated = validateRepoVarsManifest(parsed, target);
  return { path: target, vars: validated.vars };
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
    const line = lines[index];
    if (COMMENT_LINE_RE.test(line)) continue;
    for (const [, name] of line.matchAll(VAR_REF_RE)) {
      if (!isAllowedInline(lines, index, name)) {
        refs.push({ name, file: relPath, line: index + 1 });
      }
    }
  }
  return refs;
}

export function validateOrgVarsManifest(manifest, location = DEFAULT_ORG_VARS_PATH) {
  const readName = (entry) => entry?.name;
  const variables = readVariableNames({ manifest, location, listKey: "variables", readName });
  return { schemaVersion: 1, variables };
}

async function loadOptionalOrgVars(orgVarsPath) {
  if (!orgVarsPath || !existsSync(orgVarsPath)) {
    if (orgVarsPath && orgVarsPath !== DEFAULT_ORG_VARS_PATH) {
      throw new Error(`org-vars file not found: ${orgVarsPath}`);
    }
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
      message: `Unregistered Actions variable \`vars.${ref.name}\`. Fix: correct a misspelled name or remove a stale reference. Register a real variable in one place: .github/repo-vars.json when only this repository uses it, or in components/configuration-switches of melodic-software/standards when the organization sets it or several repositories use it (switches.json for an on/off switch, org-vars.json for any other variable). Not a fix: suppressing the check or inventing an alias.`,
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
  extraFiles = [],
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
  const targetFiles = [
    ...new Set([...allFiles, ...extraFiles].map(normalizePath).filter(isWorkflowOrAction)),
  ].sort((a, b) => a.localeCompare(b));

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
