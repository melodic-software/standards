import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import {
  filterExcludedFiles,
  getStandardsRoot,
  getToolExcludeGlobs,
  isRunCheckEnabled,
  loadRepoAutomation,
  resolveStaticAnalysisMode,
} from "./automation-config.mjs";
import { makeDiagnostic, makeNotCheckedDiagnostic } from "./diagnostic.mjs";
import { resolveDefaultBaseRef, resolveGitSha, resolveMergeBase } from "./git-base.mjs";

const CHECK_ID = "biome";
const STANDARDS_ROOT = getStandardsRoot();
const STANDARDS_BIOME_CONFIG = path.join(STANDARDS_ROOT, "components/biome/biome.json");
const BIOME_INCLUDES_HELPER = path.join(
  STANDARDS_ROOT,
  "components/lefthook/lib/biome-includes.mjs",
);
const REPO_BIOME_CONFIGS = ["biome.json", "biome.jsonc", ".github/standards/biome/biome.json"];
const BIOME_EXT_RE = /\.(?:[cm]?[jt]sx?|jsonc?|css|html?)$/iu;
const LOCKFILE_RE = /(?:^|\/)(?:package-lock|packages\.lock)\.json$/iu;
const INCLUDES_OR_EXTENDS_RE = /"(?:includes|extends)"/u;
const NEWLINE_CHAR_CODE = 10;
const MODE_ENFORCING = "enforcing";
const MODE_AUTO = "auto";
const MODE_ADVISORY = "advisory";
const REMEDIATION = "Run `biome check --write` or fix the reported Biome diagnostic.";

function findRepoBiomeConfig(repoRoot) {
  for (const candidate of REPO_BIOME_CONFIGS) {
    const fullPath = path.join(repoRoot, candidate);
    if (existsSync(fullPath)) {
      return { relPath: candidate, fullPath };
    }
  }
  return null;
}

function parseJsonOrDefault(raw, fallback) {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function resolveRepositoryBiomeLayer(repoRoot, repoConfig, tempDir) {
  const defaults = {
    repositoryLayer: repoConfig.fullPath,
    overrides: [],
    scannedIncludes: ["**"],
  };
  const rawRepoConfig = readFileSync(repoConfig.fullPath, "utf8");
  if (!INCLUDES_OR_EXTENDS_RE.test(rawRepoConfig) || !existsSync(BIOME_INCLUDES_HELPER)) {
    return defaults;
  }
  const helperRes = spawnSync(
    process.execPath,
    [BIOME_INCLUDES_HELPER, repoConfig.relPath, tempDir],
    { cwd: repoRoot, encoding: "utf8" },
  );
  if (helperRes.status !== 0) {
    return defaults;
  }
  const [includesLine, overridesLine, layerPath] = helperRes.stdout.split(/\r?\n/u);
  const parsedIncludes = parseJsonOrDefault(
    includesLine ? `[${includesLine.replace(/,\s*$/u, "")}]` : "",
    [],
  );
  const rawOverrides = parseJsonOrDefault(overridesLine, defaults.overrides);
  const overrides = Array.isArray(rawOverrides)
    ? rawOverrides.map((entry) =>
        entry && Array.isArray(entry.includes)
          ? {
              ...entry,
              includes: entry.includes.map((pattern) =>
                typeof pattern === "string" &&
                !pattern.startsWith("!") &&
                !pattern.startsWith("**/") &&
                !pattern.includes("/")
                  ? `**/${pattern}`
                  : pattern,
              ),
            }
          : entry,
      )
    : defaults.overrides;
  return {
    repositoryLayer: layerPath || defaults.repositoryLayer,
    overrides,
    scannedIncludes: Array.isArray(parsedIncludes) ? parsedIncludes : defaults.scannedIncludes,
  };
}

export function buildLayeredBiomeConfig(repoRoot, standardsBiomeConfig = STANDARDS_BIOME_CONFIG) {
  const repoConfig = findRepoBiomeConfig(repoRoot);
  if (!existsSync(standardsBiomeConfig)) {
    return { configPath: repoConfig?.fullPath ?? "", tempDir: "" };
  }
  const hasDistinctRepoConfig =
    repoConfig !== null && path.resolve(repoConfig.fullPath) !== path.resolve(standardsBiomeConfig);

  const tempDir = mkdtempSync(path.join(os.tmpdir(), "preflight-biome-cfg-"));
  const { repositoryLayer, overrides, scannedIncludes } = hasDistinctRepoConfig
    ? resolveRepositoryBiomeLayer(repoRoot, repoConfig, tempDir)
    : { repositoryLayer: "", overrides: [], scannedIncludes: ["**"] };
  const sharedLayers = [
    standardsBiomeConfig,
    path.join(path.dirname(standardsBiomeConfig), "biome-complexity.json"),
  ];
  const extendsList = repositoryLayer ? [...sharedLayers, repositoryLayer] : sharedLayers;
  const layeredConfigPath = path.join(tempDir, "biome.json");
  const payload = {
    root: true,
    extends: extendsList,
    vcs: { enabled: false },
    files: { includes: [...scannedIncludes, "!!.claude/worktrees"] },
    overrides,
  };
  writeFileSync(layeredConfigPath, JSON.stringify(payload, null, 2), "utf8");
  return { configPath: layeredConfigPath, tempDir };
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

function countBaseErrors({ repoRoot, baseCommit, files, configPath, env }) {
  const baseTempDir = mkdtempSync(path.join(os.tmpdir(), "preflight-biome-base-"));
  try {
    const staged = stageBaseBlobs(repoRoot, baseCommit, files, baseTempDir);
    if (staged.length === 0) {
      return new Map();
    }
    const args = ["check", "--reporter=json", "--no-errors-on-unmatched"];
    if (configPath) {
      args.push(`--config-path=${configPath}`);
    }
    args.push(...staged);
    const res = spawnSync("biome", args, {
      cwd: baseTempDir,
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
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

export async function runBiomeCheck({ repoRoot, files, baseRef, env }) {
  const automation = loadRepoAutomation(repoRoot);
  const hasLocalConfig = findRepoBiomeConfig(repoRoot) !== null;
  if ((!automation.present && !hasLocalConfig) || !isRunCheckEnabled(automation, "biome")) {
    return [];
  }

  const targets = collectBiomeTargets(repoRoot, files, getToolExcludeGlobs(automation, "biome"));
  if (Array.isArray(targets) && targets.length === 0) {
    return [];
  }

  const { configPath, tempDir } = buildLayeredBiomeConfig(repoRoot);
  try {
    const args = ["check", "--reporter=json", "--no-errors-on-unmatched"];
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
          makeNotCheckedDiagnostic({
            checkId: CHECK_ID,
            message: "biome is not installed on PATH; skipped JS/TS/JSON lint and format check.",
            remediation:
              "Install it: npm ci if package.json lists @biomejs/biome, otherwise mise use -g biome",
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
      configPath,
      env,
    });
  } finally {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}
