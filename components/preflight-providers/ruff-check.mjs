import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  filterExcludedFiles,
  getStandardsRoot,
  getToolExcludeGlobs,
  isLanguageEnabled,
  isRunCheckEnabled,
  loadRepoAutomation,
} from "./automation-config.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "ruff";
const STANDARDS_RUFF_CONFIG = path.join(getStandardsRoot(), "ruff.toml");
const REPO_RUFF_CONFIGS = ["ruff.toml", ".ruff.toml"];
const PYPROJECT_RUFF_SECTION_RE = /^\[tool\.ruff(?:\]|\.)/mu;
const PYTHON_EXT_RE = /\.pyi?$/iu;
const REMEDIATION = "Run `ruff check --fix` / `ruff format` or address the reported Ruff finding.";

export function hasRepoRuffConfig(repoRoot) {
  if (REPO_RUFF_CONFIGS.some((name) => existsSync(path.join(repoRoot, name)))) {
    return true;
  }
  const pyprojectPath = path.join(repoRoot, "pyproject.toml");
  if (!existsSync(pyprojectPath)) {
    return false;
  }
  try {
    return PYPROJECT_RUFF_SECTION_RE.test(readFileSync(pyprojectPath, "utf8"));
  } catch {
    return false;
  }
}

function shouldRunRuff(repoRoot, automation) {
  if (!isRunCheckEnabled(automation, "ruff")) {
    return false;
  }
  if (hasRepoRuffConfig(repoRoot) || existsSync(path.join(repoRoot, "pyproject.toml"))) {
    return true;
  }
  if (!automation.present) {
    return false;
  }
  return isLanguageEnabled(automation, "python");
}

function collectPythonTargets(repoRoot, files, excludeGlobs) {
  if (!Array.isArray(files)) {
    return null;
  }
  const filtered = filterExcludedFiles(
    files.filter((file) => PYTHON_EXT_RE.test(file)),
    excludeGlobs,
  );
  const existing = [];
  for (const relPath of filtered) {
    try {
      if (lstatSync(path.join(repoRoot, relPath)).isFile()) {
        existing.push(relPath);
      }
    } catch {}
  }
  return existing;
}

export function parseRuffJsonOutput(stdoutText, repoRoot) {
  const trimmed = stdoutText.trim();
  if (trimmed.length === 0) {
    return [];
  }
  const items = JSON.parse(trimmed);
  if (!Array.isArray(items)) {
    return [];
  }
  return items.map((item) => {
    const rawFile = item?.filename ?? "";
    const abs = rawFile
      ? path.isAbsolute(rawFile)
        ? rawFile
        : path.resolve(repoRoot, rawFile)
      : "";
    const file = abs ? path.relative(repoRoot, abs).replaceAll("\\", "/") : "";
    const code = item?.code || "ruff";
    return makeDiagnostic({
      checkId: CHECK_ID,
      rule: code,
      severity: "error",
      file,
      line: item?.location?.row,
      message: `[${code}] ${item?.message ?? "Ruff lint violation"}`,
      remediation: REMEDIATION,
    });
  });
}

export async function runRuffCheck({ repoRoot, files, env }) {
  const automation = loadRepoAutomation(repoRoot);
  if (!shouldRunRuff(repoRoot, automation)) {
    return [];
  }

  const targets = collectPythonTargets(repoRoot, files, getToolExcludeGlobs(automation, "ruff"));
  if (Array.isArray(targets) && targets.length === 0) {
    return [];
  }

  const args = ["check", "--output-format=json"];
  if (!hasRepoRuffConfig(repoRoot) && existsSync(STANDARDS_RUFF_CONFIG)) {
    args.push("--config", STANDARDS_RUFF_CONFIG);
  }
  args.push("--", ...(targets ?? ["."]));

  const res = spawnSync("ruff", args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  if (res.error) {
    if (res.error.code === "ENOENT") {
      return [
        makeDiagnostic({
          checkId: CHECK_ID,
          rule: "tool-unavailable",
          severity: "warning",
          message: "ruff is not installed on PATH; skipped Python lint check.",
          remediation: "Install ruff (https://docs.astral.sh/ruff/) for local Python lint parity.",
        }),
      ];
    }
    throw res.error;
  }

  if (res.status === 0) {
    return [];
  }
  let diagnostics = [];
  try {
    diagnostics = parseRuffJsonOutput(res.stdout || "", repoRoot);
  } catch {
    diagnostics = [];
  }
  if (diagnostics.length > 0) {
    return diagnostics;
  }
  return [
    makeDiagnostic({
      checkId: CHECK_ID,
      rule: "ruff-execution-error",
      severity: "error",
      message: (res.stderr || res.stdout || "").trim() || `ruff exited ${res.status}`,
      remediation: REMEDIATION,
    }),
  ];
}
