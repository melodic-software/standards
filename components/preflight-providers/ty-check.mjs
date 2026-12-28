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
import { findPinFile, installCommand, withPinnedPackages } from "./python-packages.mjs";

const CHECK_ID = "ty";
const STANDARDS_COMPONENTS_DIR = path.join(getStandardsRoot(), "components");
const PYTHON_EXT_RE = /\.pyi?$/iu;
const TY_CONCISE_RE = /^(.+?):(\d+):(\d+):\s*(error|warning)\[([^\]]+)\]\s*(.+)$/u;
const UNRESOLVED_IMPORT_RULE = "import-not-found";
const RELATIVE_IMPORT = /`\./u;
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

const isPackageImport = ({ rule, message }) =>
  rule === UNRESOLVED_IMPORT_RULE && !RELATIVE_IMPORT.test(message);

const asNotChecked = (finding, pinFile, problem) => ({
  ...finding,
  severity: "warning",
  message: `Not checked: ${finding.message}, because the packages in ${pinFile} are not installed: ${problem}`,
  remediation: `CI installs these packages and checks this import. To check it here, install uv (https://docs.astral.sh/uv/) and run: ${installCommand(pinFile)}`,
});

function runTy({ repoRoot, targets, env, packagesFolder }) {
  const args = ["check", "--output-format", "concise", "--no-progress"];
  if (packagesFolder) {
    args.push("--python", packagesFolder);
  }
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

async function checkWithPins({ repoRoot, targets, env, pinFile }) {
  if (pinFile === undefined) {
    return runTy({ repoRoot, targets, env });
  }
  return withPinnedPackages({ repoRoot, pinFile, env }, ({ folder, problem }) => {
    const findings = runTy({ repoRoot, targets, env, packagesFolder: folder });
    return problem === undefined
      ? findings
      : findings.map((finding) =>
          isPackageImport(finding) ? asNotChecked(finding, pinFile, problem) : finding,
        );
  });
}

export async function runTyCheck({ repoRoot, files, env }) {
  const automation = loadRepoAutomation(repoRoot);
  if (!shouldRunTy(repoRoot, automation)) {
    return [];
  }

  const excludeGlobs = getToolExcludeGlobs(automation, "ty");
  const targets = filterExistingPythonFiles(repoRoot, files, excludeGlobs);
  if (targets === null) {
    return runTy({ repoRoot, targets, env });
  }
  const targetsByPins = Map.groupBy(targets, (file) => findPinFile(repoRoot, file));
  const findings = [];
  for (const [pinFile, group] of targetsByPins) {
    findings.push(...(await checkWithPins({ repoRoot, targets: group, env, pinFile })));
  }
  return findings;
}
