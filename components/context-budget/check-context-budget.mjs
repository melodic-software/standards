#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { globToRegExp } from "../max-file-lines/check-max-file-lines.mjs";

const MODULE_DIRECTORY = import.meta.dirname;
export const DEFAULT_POLICY_PATH = path.join(MODULE_DIRECTORY, "policy.json");
const DEFAULT_CONFIG_REL = ".github/context-budget.json";
const BYTES_PER_KB = 1024;

export function derivePolicyRatchetDefaults(policy) {
  const byId = new Map((policy?.budgets ?? []).map((entry) => [entry.id, entry]));
  const instructions = byId.get("always-loaded-instructions");
  const prompts = byId.get("ci-prompts");
  const workflows = byId.get("workflows");
  const contextBudgetsKb = {};
  if (typeof instructions?.maxBytes === "number" && instructions.maxBytes >= BYTES_PER_KB) {
    contextBudgetsKb["AGENTS.md"] = Math.floor(instructions.maxBytes / BYTES_PER_KB);
  }
  if (typeof prompts?.maxBytes === "number" && prompts.maxBytes >= BYTES_PER_KB) {
    contextBudgetsKb.prompts = Math.floor(prompts.maxBytes / BYTES_PER_KB);
  }
  const result = { contextBudgetsKb, contextBudgets: {} };
  if (typeof instructions?.maxLines === "number" && instructions.maxLines > 0) {
    result.contextBudgets["AGENTS.md"] = { maxLines: instructions.maxLines };
  }
  if (typeof prompts?.maxLines === "number" && prompts.maxLines > 0) {
    result.contextBudgets.prompts = { maxLines: prompts.maxLines };
  }
  if (typeof workflows?.maxLines === "number" && workflows.maxLines > 0) {
    result.maxWorkflowLines = workflows.maxLines;
  }
  return result;
}

function isValidCeiling(value) {
  return Number.isInteger(value) && value >= 0;
}

function validateCeilings(entry, location) {
  if (entry.maxBytes === undefined && entry.maxLines === undefined) {
    throw new Error(`${location} must include maxBytes or maxLines`);
  }
  if (entry.maxBytes !== undefined && !isValidCeiling(entry.maxBytes)) {
    throw new Error(`${location}.maxBytes must be a non-negative integer`);
  }
  if (entry.maxLines !== undefined && !isValidCeiling(entry.maxLines)) {
    throw new Error(`${location}.maxLines must be a non-negative integer`);
  }
}

function countLines(text) {
  if (text.length === 0) {
    return 0;
  }
  const normalized = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
  return normalized.length === 0 ? 0 : normalized.split("\n").length;
}

export function validatePolicy(policy, location = "policy") {
  if (
    policy === null ||
    typeof policy !== "object" ||
    policy.schemaVersion !== 1 ||
    !Array.isArray(policy.budgets) ||
    policy.budgets.length === 0
  ) {
    throw new Error(`${location} must be an object with schemaVersion 1 and non-empty budgets`);
  }
  for (const budget of policy.budgets) {
    if (
      budget === null ||
      typeof budget !== "object" ||
      typeof budget.id !== "string" ||
      budget.id.length === 0 ||
      !Array.isArray(budget.globs) ||
      budget.globs.length === 0 ||
      !budget.globs.every((glob) => typeof glob === "string" && glob.length > 0)
    ) {
      throw new Error(`${location} contains an invalid budget entry`);
    }
    validateCeilings(budget, `${location}.budgets["${budget.id}"]`);
  }
  return policy;
}

export function validateConfig(config, location = "config") {
  if (config === null || typeof config !== "object" || config.schemaVersion !== 1) {
    throw new Error(`${location} must be an object with schemaVersion 1`);
  }
  const ratchets = config.ratchets ?? {};
  if (ratchets === null || typeof ratchets !== "object" || Array.isArray(ratchets)) {
    throw new Error(`${location}.ratchets must be an object`);
  }
  for (const [file, entry] of Object.entries(ratchets)) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      typeof entry.reason !== "string" ||
      entry.reason.trim().length === 0
    ) {
      throw new Error(
        `${location}.ratchets["${file}"] must include maxBytes or maxLines and a non-empty reason`,
      );
    }
    validateCeilings(entry, `${location}.ratchets["${file}"]`);
  }
  return { schemaVersion: 1, ratchets };
}

async function listTrackedFiles(root, { useGit = true } = {}) {
  if (useGit) {
    try {
      const stdout = execFileSync("git", ["-C", root, "ls-files", "-z"], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      return stdout
        .split("\0")
        .filter((entry) => entry.length > 0)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return walkTrackedFiles(root);
    }
  }
  return walkTrackedFiles(root);
}

async function walkTrackedFiles(root) {
  const results = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") {
        continue;
      }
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

export async function scanRepository({
  root,
  policy,
  config = { schemaVersion: 1, ratchets: {} },
  useGit = true,
}) {
  const files = await listTrackedFiles(root, { useGit });
  const compiled = policy.budgets.map((budget) => ({
    ...budget,
    matchers: budget.globs.map(globToRegExp),
  }));
  const findings = [];
  const trackedSet = new Set(files);
  const checkedFiles = new Set();
  let filesChecked = 0;

  for (const rel of files) {
    const matching = compiled.filter((budget) => budget.matchers.some((re) => re.test(rel)));
    if (matching.length === 0) {
      continue;
    }
    const full = path.join(root, rel);
    const stat = await lstat(full);
    if (!stat.isFile()) {
      continue;
    }
    const raw = await readFile(full);
    const bytes = raw.byteLength;
    const lines = countLines(raw.toString("utf8"));
    const ratchet = config.ratchets[rel];
    filesChecked += 1;
    checkedFiles.add(rel);

    for (const budget of matching) {
      const maxBytes = ratchet?.maxBytes ?? budget.maxBytes;
      const maxLines = ratchet?.maxLines ?? budget.maxLines;
      if (maxBytes !== undefined && bytes > maxBytes) {
        findings.push({
          rule: "context-budget-bytes",
          budgetId: budget.id,
          file: rel,
          actual: bytes,
          limit: maxBytes,
          message: `${rel} is ${bytes} bytes (max ${maxBytes} for ${budget.id}). Trim this file or demote detail to an on-demand spoke linked from a one-line index per standards/engineering/progressive-disclosure.md.`,
        });
      }
      if (maxLines !== undefined && lines > maxLines) {
        findings.push({
          rule: "context-budget-lines",
          budgetId: budget.id,
          file: rel,
          actual: lines,
          limit: maxLines,
          message: `${rel} is ${lines} lines (max ${maxLines} for ${budget.id}). Trim this file or split detail into an on-demand spoke or reusable workflow per standards/engineering/progressive-disclosure.md.`,
        });
      }
    }
  }

  for (const ratchetFile of Object.keys(config.ratchets).sort((a, b) => a.localeCompare(b))) {
    if (checkedFiles.has(ratchetFile)) {
      continue;
    }
    const detail = trackedSet.has(ratchetFile)
      ? "does not match any context budget policy glob"
      : "does not exist in tracked repository files";
    findings.push({
      rule: "context-budget-stale-ratchet",
      budgetId: "ratchets",
      file: ratchetFile,
      actual: 0,
      limit: 0,
      message: `${ratchetFile} has a ratchet entry in .github/context-budget.json but ${detail}. Remove the stale ratchet entry.`,
    });
  }

  return { filesChecked, findings };
}

export function parseArguments(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      root: { default: ".", type: "string" },
      policy: { default: DEFAULT_POLICY_PATH, type: "string" },
      config: { type: "string" },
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
    policyPath: path.resolve(values.policy),
    configPath: values.config ? path.resolve(values.config) : null,
    mode: values.mode,
    json: values.json,
  };
}

async function loadOptionalConfig(root, explicitPath) {
  const target = explicitPath ?? path.join(root, DEFAULT_CONFIG_REL);
  let text;
  try {
    text = await readFile(target, "utf8");
  } catch (error) {
    if (error.code === "ENOENT" && explicitPath === null) {
      return { schemaVersion: 1, ratchets: {} };
    }
    throw error;
  }
  return validateConfig(JSON.parse(text), target);
}

async function main() {
  try {
    const { root, policyPath, configPath, mode, json } = parseArguments(process.argv.slice(2));
    const policy = validatePolicy(JSON.parse(await readFile(policyPath, "utf8")), policyPath);
    const config = await loadOptionalConfig(root, configPath);
    const { filesChecked, findings } = await scanRepository({ root, policy, config });
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ ok: findings.length === 0 || mode === "advisory", mode, filesChecked, findings }, null, 2)}\n`,
      );
    } else if (findings.length === 0) {
      process.stdout.write(
        `context-budget (${mode}): ${filesChecked} budgeted file(s) checked, 0 findings.\n`,
      );
    } else {
      for (const item of findings) {
        process.stderr.write(`${item.file}: ${item.rule}: ${item.message}\n`);
      }
    }
    if (findings.length > 0 && mode === "enforcing") {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`context-budget: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
