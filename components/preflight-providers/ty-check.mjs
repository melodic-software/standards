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

const CHECK_ID = "ty";
const STANDARDS_COMPONENTS_DIR = path.join(getStandardsRoot(), "components");
const PYTHON_EXT_RE = /\.pyi?$/iu;
const TY_CONCISE_RE = /^(.+?):(\d+):(\d+):\s*(error|warning)\[([^\]]+)\]\s*(.+)$/u;
const REMEDIATION = "Fix the Python type error reported by ty (see https://docs.astral.sh/ty/).";

function hasLocalTyConfig(repoRoot) {
  if (existsSync(path.join(repoRoot, "ty.toml"))) {
    return true;
  }
  const pyproject = path.join(repoRoot, "pyproject.toml");
  if (!existsSync(pyproject)) {
    return false;
  }
  try {
    return /\[tool\.ty(?:\.|\])/u.test(readFileSync(pyproject, "utf8"));
  } catch {
    return false;
  }
}

function shouldRunTy(repoRoot, automation) {
  if (!isRunCheckEnabled(automation, "ty")) {
    return false;
  }
  if (hasLocalTyConfig(repoRoot)) {
    return true;
  }
  if (!automation.present) {
    return false;
  }
  return isLanguageEnabled(automation, "python");
}

function filterExistingPythonFiles(repoRoot, files, excludeGlobs) {
  if (files === null) {
    return null;
  }
  const pyFiles = files.filter((relPath) => PYTHON_EXT_RE.test(relPath));
  const included = filterExcludedFiles(pyFiles, excludeGlobs);
  const existing = [];
  for (const relPath of included) {
    try {
      if (lstatSync(path.join(repoRoot, relPath)).isFile()) {
        existing.push(relPath);
      }
    } catch {}
  }
  return existing;
}

export function parseTyConciseOutput(outputText, repoRoot) {
  const diagnostics = [];
  for (const rawLine of outputText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    const match = TY_CONCISE_RE.exec(line);
    if (!match) {
      continue;
    }
    const [, rawFile, lineNum, , level, rule, message] = match;
    const abs = path.isAbsolute(rawFile) ? rawFile : path.resolve(repoRoot, rawFile);
    const rel = path.relative(repoRoot, abs).replaceAll("\\", "/");
    const file = rel.startsWith("../") ? rawFile.replaceAll("\\", "/") : rel;
    diagnostics.push(
      makeDiagnostic({
        checkId: CHECK_ID,
        rule,
        severity: level === "warning" ? "warning" : "error",
        file,
        line: Number.parseInt(lineNum, 10),
        message,
        remediation: REMEDIATION,
      }),
    );
  }
  return diagnostics;
}

export async function runTyCheck({ repoRoot, files, env }) {
  const automation = loadRepoAutomation(repoRoot);
  if (!shouldRunTy(repoRoot, automation)) {
    return [];
  }

  const excludeGlobs = getToolExcludeGlobs(automation, "ty");
  const targets = filterExistingPythonFiles(repoRoot, files, excludeGlobs);
  if (Array.isArray(targets) && targets.length === 0) {
    return [];
  }

  const args = ["check", "--output-format", "concise", "--no-progress"];
  if (Array.isArray(targets)) {
    args.push("--", ...targets);
  }

  const res = spawnSync("ty", args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      ...env,
      XDG_CONFIG_HOME: STANDARDS_COMPONENTS_DIR,
      APPDATA: STANDARDS_COMPONENTS_DIR,
    },
  });
  if (res.error) {
    if (res.error.code === "ENOENT") {
      return [
        makeDiagnostic({
          checkId: CHECK_ID,
          rule: "tool-unavailable",
          severity: "warning",
          message: "ty is not installed on PATH; skipped Python type check.",
          remediation:
            "Install Astral ty (https://docs.astral.sh/ty/) for local Python type parity.",
        }),
      ];
    }
    throw res.error;
  }

  if (res.status === 0) {
    return [];
  }
  const combined = `${res.stdout || ""}\n${res.stderr || ""}`;
  const diagnostics = parseTyConciseOutput(combined, repoRoot);
  if (diagnostics.length > 0) {
    return diagnostics;
  }
  return [
    makeDiagnostic({
      checkId: CHECK_ID,
      rule: "ty-execution-error",
      severity: "error",
      message: combined.trim() || `ty exited ${res.status}`,
      remediation: REMEDIATION,
    }),
  ];
}
