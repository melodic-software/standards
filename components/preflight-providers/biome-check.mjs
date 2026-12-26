import { spawnSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  filterExcludedFiles,
  getStandardsRoot,
  getToolExcludeGlobs,
  isRunCheckEnabled,
  loadRepoAutomation,
} from "./automation-config.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "biome";
const STANDARDS_BIOME_CONFIG = path.join(getStandardsRoot(), "components/biome/biome.json");
const REPO_BIOME_CONFIGS = ["biome.json", "biome.jsonc", ".github/standards/biome/biome.json"];
const BIOME_EXT_RE = /\.(?:[cm]?[jt]sx?|jsonc?|css|html?)$/iu;
const LOCKFILE_RE = /(?:^|\/)(?:package-lock|packages\.lock)\.json$/iu;
const NEWLINE_CHAR_CODE = 10;
const REMEDIATION = "Run `biome check --write` or fix the reported Biome diagnostic.";

function resolveBiomeConfig(repoRoot) {
  for (const candidate of REPO_BIOME_CONFIGS) {
    const fullPath = path.join(repoRoot, candidate);
    if (existsSync(fullPath)) {
      return fullPath;
    }
  }
  return existsSync(STANDARDS_BIOME_CONFIG) ? STANDARDS_BIOME_CONFIG : "";
}

function collectBiomeTargets(repoRoot, files, excludeGlobs) {
  if (!Array.isArray(files)) {
    return null;
  }
  const filtered = filterExcludedFiles(
    files.filter((file) => BIOME_EXT_RE.test(file) && !LOCKFILE_RE.test(file)),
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

function resolveLineNumber(sourceCode, span) {
  if (typeof sourceCode !== "string" || !Array.isArray(span) || typeof span[0] !== "number") {
    return undefined;
  }
  let line = 1;
  const limit = Math.min(span[0], sourceCode.length);
  for (let i = 0; i < limit; i += 1) {
    if (sourceCode.charCodeAt(i) === NEWLINE_CHAR_CODE) {
      line += 1;
    }
  }
  return line;
}

function normalizeRepoFile(repoRoot, rawFile) {
  if (!rawFile) {
    return "";
  }
  const abs = path.isAbsolute(rawFile) ? rawFile : path.resolve(repoRoot, rawFile);
  return path.relative(repoRoot, abs).replaceAll("\\", "/");
}

function mapBiomeDiagnostic(item, repoRoot) {
  const rule = typeof item?.category === "string" ? item.category : "biome";
  return makeDiagnostic({
    checkId: CHECK_ID,
    rule,
    severity: item?.severity === "warning" ? "warning" : "error",
    file: normalizeRepoFile(repoRoot, item?.location?.path?.file ?? ""),
    line: resolveLineNumber(item?.location?.sourceCode, item?.location?.span),
    message: typeof item?.description === "string" ? item.description : rule,
    remediation: REMEDIATION,
  });
}

export function parseBiomeJsonOutput(stdoutText, repoRoot) {
  const trimmed = stdoutText.trim();
  if (trimmed.length === 0) {
    return [];
  }
  const parsed = JSON.parse(trimmed);
  const rawDiags = Array.isArray(parsed?.diagnostics) ? parsed.diagnostics : [];
  return rawDiags.map((item) => mapBiomeDiagnostic(item, repoRoot));
}

function handleBiomeResult(res, repoRoot) {
  if (res.status === 0) {
    return [];
  }
  let diagnostics = [];
  try {
    diagnostics = parseBiomeJsonOutput(res.stdout || "", repoRoot);
  } catch {
    diagnostics = [];
  }
  if (diagnostics.length > 0) {
    return diagnostics;
  }
  return [
    makeDiagnostic({
      checkId: CHECK_ID,
      rule: "biome-execution-error",
      severity: "error",
      message: (res.stderr || res.stdout || "").trim() || `biome exited ${res.status}`,
      remediation: REMEDIATION,
    }),
  ];
}

export async function runBiomeCheck({ repoRoot, files, env }) {
  const automation = loadRepoAutomation(repoRoot);
  const hasLocalConfig = REPO_BIOME_CONFIGS.some((c) => existsSync(path.join(repoRoot, c)));
  if ((!automation.present && !hasLocalConfig) || !isRunCheckEnabled(automation, "biome")) {
    return [];
  }

  const targets = collectBiomeTargets(repoRoot, files, getToolExcludeGlobs(automation, "biome"));
  if (Array.isArray(targets) && targets.length === 0) {
    return [];
  }

  const args = ["check", "--reporter=json", "--no-errors-on-unmatched"];
  const configPath = resolveBiomeConfig(repoRoot);
  if (configPath) {
    args.push(`--config-path=${configPath}`);
  }
  args.push(...(targets ?? ["."]));

  const res = spawnSync("biome", args, {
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
          message: "biome is not installed on PATH; skipped JS/TS/JSON lint and format check.",
          remediation: "Install biome on PATH for local Biome parity.",
        }),
      ];
    }
    throw res.error;
  }

  return handleBiomeResult(res, repoRoot);
}
