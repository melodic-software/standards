#!/usr/bin/env node
/**
 * Local pre-commit Biome complexity ratchet matching CI's `check-static-analysis`
 * (`biome-complexity.json`: `noExcessiveCognitiveComplexity <= 15`, `useMaxParams <= 5`).
 *
 * Compares staged JS/TS files against `HEAD` so legacy files with pre-existing
 * complexity findings do not block unrelated edits, while new violations fail fast locally.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const JS_TS_RE = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
const COMPLEXITY_RULES = new Set([
  "lint/complexity/noExcessiveCognitiveComplexity",
  "lint/complexity/useMaxParams",
]);

function gitOutput(args, cwd) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return res.status === 0 ? res.stdout : null;
}

export function resolveComplexityConfig(rootDir) {
  const localSynced = path.join(rootDir, ".github", "standards", "biome", "biome-complexity.json");
  if (fs.existsSync(localSynced)) return localSynced;

  const rawCommon = gitOutput(["rev-parse", "--git-common-dir"], rootDir);
  if (!rawCommon) return "";
  const trimmed = rawCommon.trim();
  const commonDir = path.isAbsolute(trimmed) ? trimmed : path.resolve(rootDir, trimmed);
  const cached = path.join(
    commonDir,
    "info",
    "lefthook-remotes",
    "standards-main",
    "components",
    "biome",
    "biome-complexity.json",
  );
  return fs.existsSync(cached) ? cached : "";
}

export function extractComplexityDiagnostics(jsonText) {
  const trimmed = String(jsonText || "").trim();
  if (!trimmed) {
    throw new Error("biome produced empty JSON output");
  }
  const parsed = JSON.parse(trimmed);
  if (parsed === null || typeof parsed !== "object" || !Array.isArray(parsed.diagnostics)) {
    throw new Error("biome JSON output missing diagnostics array");
  }
  return parsed.diagnostics
    .filter((item) => COMPLEXITY_RULES.has(String(item?.category || "")))
    .map((item) => {
      const rawPath = item.location?.path;
      const file = typeof rawPath === "string" ? rawPath : String(rawPath?.file || "");
      const messageParts = Array.isArray(item.message)
        ? item.message.map((part) => String(part?.content || "")).join("")
        : "";
      return {
        rule: String(item.category || ""),
        file,
        message: String(item.description || messageParts || "").trim(),
      };
    })
    .filter((item) => item.file !== "");
}

function createLayeredConfigDir(rootDir, complexityPath) {
  const baseConfig = path.join(rootDir, "biome.json");
  const extendsList = fs.existsSync(baseConfig) ? [baseConfig, complexityPath] : [complexityPath];
  const cfgDir = fs.mkdtempSync(path.join(rootDir, ".lh-biome-cfg-"));
  fs.writeFileSync(
    path.join(cfgDir, "biome.json"),
    JSON.stringify({ root: false, extends: extendsList }),
    "utf8",
  );
  return cfgDir;
}

function parseBiomeCommandOutput(res) {
  const stdout = String(res.stdout || "");
  if (!stdout.trim()) {
    if (res.status === 0) return [];
    throw new Error(
      `biome exited 1 without JSON diagnostics: ${(res.stderr || "").trim() || "no stderr"}`,
    );
  }
  try {
    return extractComplexityDiagnostics(stdout);
  } catch (error) {
    const detail = (res.stderr || "").trim();
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`biome emitted invalid JSON (${reason})${detail ? `: ${detail}` : ""}`);
  }
}

function runBiomeLint({ rootDir, configPath, targets, biomeCmd = "biome" }) {
  if (targets.length === 0) return [];
  const res = spawnSync(
    biomeCmd,
    [
      "lint",
      "--reporter=json",
      "--no-errors-on-unmatched",
      `--config-path=${configPath}`,
      ...targets,
    ],
    {
      cwd: rootDir,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (res.error) throw res.error;
  if (res.status !== 0 && res.status !== 1) {
    throw new Error(`biome exited ${String(res.status)}: ${(res.stderr || "").trim()}`);
  }
  return parseBiomeCommandOutput(res);
}

function countByFile(diagnostics, rootDir) {
  const counts = new Map();
  for (const item of diagnostics) {
    const rel = path.relative(rootDir, path.resolve(rootDir, item.file));
    counts.set(rel, (counts.get(rel) ?? 0) + 1);
  }
  return counts;
}

function readHeadFile(rootDir, relPath) {
  return gitOutput(["show", `HEAD:${relPath}`], rootDir);
}

function countBaseFindings({ rootDir, files, complexityPath, biomeCmd }) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-biome-base-"));
  const written = [];
  const pathMap = new Map();
  try {
    for (const relPath of files) {
      if (!relPath) continue;
      const content = readHeadFile(rootDir, relPath);
      if (content === null) continue;
      const dest = path.join(tempRoot, relPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, "utf8");
      written.push(dest);
      pathMap.set(path.resolve(dest), relPath);
    }
    if (written.length === 0) return new Map();
    const baseCfgPath = path.join(tempRoot, "biome.json");
    fs.writeFileSync(
      baseCfgPath,
      JSON.stringify({ root: true, extends: [complexityPath] }),
      "utf8",
    );
    const diags = runBiomeLint({
      rootDir: tempRoot,
      configPath: baseCfgPath,
      targets: written,
      biomeCmd,
    });
    const counts = new Map();
    for (const item of diags) {
      const rel = pathMap.get(path.resolve(tempRoot, item.file));
      if (rel) counts.set(rel, (counts.get(rel) ?? 0) + 1);
    }
    return counts;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

export function evaluateComplexityRatchet({ headDiagnostics, baseCounts, rootDir }) {
  const headCounts = countByFile(headDiagnostics, rootDir);
  const regressions = [];
  for (const [relPath, headCount] of headCounts.entries()) {
    const baseCount = baseCounts.get(relPath) ?? 0;
    if (headCount > baseCount) {
      regressions.push({ file: relPath, baseCount, headCount });
    }
  }
  return regressions;
}

function hasBiome(biomeCmd) {
  const res = spawnSync(biomeCmd, ["--version"], { encoding: "utf8" });
  return res.status === 0;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  if ((env.HOOK_BIOME_COMPLEXITY_ENABLED ?? "true") !== "true") return 0;
  const rootDir = (
    gitOutput(["rev-parse", "--show-toplevel"], process.cwd()) || process.cwd()
  ).trim();
  const staged = argv
    .map((file) => file.replace(/\\/gu, "/"))
    .filter((file) => JS_TS_RE.test(file) && fs.existsSync(path.join(rootDir, file)));
  if (staged.length === 0) return 0;

  const rawBiomeCmd = env.BIOME_BIN || "biome";
  const biomeCmd = /[/\\]/u.test(rawBiomeCmd) ? path.resolve(rootDir, rawBiomeCmd) : rawBiomeCmd;
  if (!hasBiome(biomeCmd)) {
    process.stderr.write("biome-complexity: skipped — biome not on PATH (CI backstops)\n");
    return 0;
  }
  const rawComplexityPath = env.BIOME_COMPLEXITY_CONFIG || resolveComplexityConfig(rootDir);
  const complexityPath = rawComplexityPath ? path.resolve(rootDir, rawComplexityPath) : "";
  if (!complexityPath) {
    process.stderr.write(
      "biome-complexity: skipped — biome-complexity.json not cached yet (run lefthook install; CI backstops)\n",
    );
    return 0;
  }

  const cfgDir = createLayeredConfigDir(rootDir, complexityPath);
  const cfgPath = path.join(cfgDir, "biome.json");
  try {
    const headDiagnostics = runBiomeLint({
      rootDir,
      configPath: cfgPath,
      targets: staged,
      biomeCmd,
    });
    if (headDiagnostics.length === 0) return 0;

    const filesWithHits = [
      ...new Set(
        headDiagnostics.map((item) => path.relative(rootDir, path.resolve(rootDir, item.file))),
      ),
    ];
    const baseCounts = countBaseFindings({
      rootDir,
      files: filesWithHits,
      complexityPath,
      biomeCmd,
    });
    const regressions = evaluateComplexityRatchet({
      headDiagnostics,
      baseCounts,
      rootDir,
    });
    if (regressions.length === 0) return 0;

    const regressedFiles = regressions.map((item) => item.file);
    spawnSync(
      biomeCmd,
      ["lint", "--no-errors-on-unmatched", `--config-path=${cfgPath}`, ...regressedFiles],
      { cwd: rootDir, stdio: "inherit" },
    );
    for (const reg of regressions) {
      process.stderr.write(
        `biome-complexity: ${reg.file} complexity findings increased (${String(reg.baseCount)} -> ${String(reg.headCount)})\n`,
      );
    }
    return 1;
  } finally {
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
