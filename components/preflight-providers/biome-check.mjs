import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { findRepositoryFile, writeLayeredConfig } from "../lefthook/lib/biome-layers.mjs";
import {
  filterExcludedFiles,
  getToolExcludeGlobs,
  isRunCheckEnabled,
  loadRepoAutomation,
  resolveStaticAnalysisMode,
} from "./automation-config.mjs";
import { makeDiagnostic, makeNotCheckedDiagnostic } from "./diagnostic.mjs";
import { resolveDefaultBaseRef, resolveGitSha, resolveMergeBase } from "./git-base.mjs";

const CHECK_ID = "biome";
const BIOME_EXT_RE = /\.(?:[cm]?[jt]sx?|jsonc?|css|html?)$/iu;
const LOCKFILE_RE = /(?:^|\/)(?:package-lock|packages\.lock)\.json$/iu;
const NEWLINE_CHAR_CODE = 10;
const MAX_REPORT_BYTES = 256 * 1024 * 1024;
const MODE_ENFORCING = "enforcing";
const MODE_AUTO = "auto";
const MODE_ADVISORY = "advisory";
const REMEDIATION = "Run `biome check --write` or fix the reported Biome diagnostic.";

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

function extractBiomePath(item) {
  const locPath = item?.location?.path;
  if (typeof locPath === "string") {
    return locPath;
  }
  return typeof locPath?.file === "string" ? locPath.file : "";
}

function mapBiomeDiagnostic(item, repoRoot) {
  const rule = typeof item?.category === "string" ? item.category : "biome";
  return makeDiagnostic({
    checkId: CHECK_ID,
    rule,
    severity: item?.severity === "warning" ? "warning" : "error",
    file: normalizeRepoFile(repoRoot, extractBiomePath(item)),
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

function countRuleOccurrences(diagnostics) {
  const counts = new Map();
  for (const d of diagnostics) {
    if (d.severity !== "error") {
      continue;
    }
    const key = `${d.file ?? ""}\0${d.rule ?? ""}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function stageBaseBlobs(repoRoot, baseCommit, files, baseTempDir) {
  const staged = [];
  for (const relPath of files) {
    if (path.isAbsolute(relPath) || relPath.startsWith("..")) {
      continue;
    }
    const blobRes = spawnSync("git", ["-C", repoRoot, "show", `${baseCommit}:${relPath}`], {
      encoding: "utf8",
    });
    if (blobRes.status !== 0) {
      continue;
    }
    const dest = path.join(baseTempDir, relPath);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, blobRes.stdout, "utf8");
    staged.push(relPath);
  }
  return staged;
}

function startBiome({ cwd, configPath, targets, env }) {
  return spawnSync(
    "biome",
    [
      "check",
      "--reporter=json",
      "--no-errors-on-unmatched",
      `--config-path=${path.relative(cwd, configPath)}`,
      ...targets,
    ],
    { cwd, encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: MAX_REPORT_BYTES },
  );
}

function countBaseErrors({ repoRoot, baseCommit, files, configPath, env }) {
  const baseTempDir = mkdtempSync(path.join(os.tmpdir(), "preflight-biome-base-"));
  try {
    const staged = stageBaseBlobs(repoRoot, baseCommit, files, baseTempDir);
    if (staged.length === 0) {
      return new Map();
    }
    const res = startBiome({ cwd: baseTempDir, configPath, targets: staged, env });
    if (res.status === 0 || res.error) {
      return new Map();
    }
    return countRuleOccurrences(parseBiomeJsonOutput(res.stdout || "", baseTempDir));
  } catch {
    return new Map();
  } finally {
    rmSync(baseTempDir, { recursive: true, force: true });
  }
}

function filterAutoModeDiagnostics({ diagnostics, repoRoot, baseRef, configPath, env }) {
  const headSha = resolveGitSha(repoRoot, "HEAD");
  const effectiveBase = baseRef || resolveDefaultBaseRef(repoRoot);
  const baseCommit = resolveMergeBase(repoRoot, headSha, effectiveBase) || headSha;
  if (!baseCommit) {
    return diagnostics;
  }

  const errorFiles = [
    ...new Set(diagnostics.filter((d) => d.severity === "error" && d.file).map((d) => d.file)),
  ];
  const baseCounts = countBaseErrors({
    repoRoot,
    baseCommit,
    files: errorFiles,
    configPath,
    env,
  });
  const seenHeadCounts = new Map();
  return diagnostics.map((diag) => {
    if (diag.severity !== "error" || !diag.file) {
      return diag;
    }
    const key = `${diag.file}\0${diag.rule ?? ""}`;
    const baseCount = baseCounts.get(key) ?? 0;
    const seen = (seenHeadCounts.get(key) ?? 0) + 1;
    seenHeadCounts.set(key, seen);
    if (seen <= baseCount) {
      return { ...diag, severity: "warning" };
    }
    return diag;
  });
}

function applyEnforcementMode({ diagnostics, mode, repoRoot, baseRef, configPath, env }) {
  if (mode === MODE_ADVISORY) {
    return diagnostics.map((d) => ({ ...d, severity: "warning" }));
  }
  if (mode === MODE_AUTO) {
    return filterAutoModeDiagnostics({ diagnostics, repoRoot, baseRef, configPath, env });
  }
  if (mode !== MODE_ENFORCING) {
    return diagnostics.map((d) => ({ ...d, severity: "warning" }));
  }
  return diagnostics;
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

function resolveGitDir(repoRoot) {
  const res = spawnSync("git", ["-C", repoRoot, "rev-parse", "--absolute-git-dir"], {
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`${repoRoot} is not a Git repository: ${(res.stderr ?? "").trim()}`);
  }
  return res.stdout.trim();
}

export async function runBiomeCheck({ repoRoot, files, baseRef, env }) {
  const automation = loadRepoAutomation(repoRoot);
  const hasLocalConfig = findRepositoryFile(repoRoot) !== undefined;
  if ((!automation.present && !hasLocalConfig) || !isRunCheckEnabled(automation, "biome")) {
    return [];
  }

  const targets = collectBiomeTargets(repoRoot, files, getToolExcludeGlobs(automation, "biome"));
  if (Array.isArray(targets) && targets.length === 0) {
    return [];
  }

  const layerDir = mkdtempSync(path.join(resolveGitDir(repoRoot), "biome-preflight."));
  try {
    const configPath = path.join(layerDir, "biome.json");
    const config = writeLayeredConfig({
      repositoryRoot: repoRoot,
      configPath,
      withComplexity: true,
    });
    const baseConfigPath = path.join(layerDir, "biome-base.json");
    writeFileSync(baseConfigPath, JSON.stringify({ ...config, vcs: { enabled: false } }), "utf8");
    const res = startBiome({ cwd: repoRoot, configPath, targets: targets ?? ["."], env });
    if (res.error) {
      if (res.error.code === "ENOENT") {
        return [
          makeNotCheckedDiagnostic({
            checkId: CHECK_ID,
            message: "biome is not installed on PATH; skipped JS/TS/JSON lint and format check.",
            remediation: "Install it: mise use -g biome",
          }),
        ];
      }
      throw res.error;
    }

    const rawDiagnostics = handleBiomeResult(res, repoRoot);
    if (rawDiagnostics.length === 0) {
      return [];
    }
    const mode = resolveStaticAnalysisMode(automation, "biome");
    return applyEnforcementMode({
      diagnostics: rawDiagnostics,
      mode,
      repoRoot,
      baseRef,
      configPath: baseConfigPath,
      env,
    });
  } finally {
    rmSync(layerDir, { recursive: true, force: true });
  }
}
