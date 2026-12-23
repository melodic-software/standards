#!/usr/bin/env node
/**
 * Local pre-commit Biome complexity ratchet matching CI's `check-static-analysis`
 * (`biome-complexity.json`: `noExcessiveCognitiveComplexity <= 15`, `useMaxParams <= 5`).
 *
 * Compares staged JS/TS files against `HEAD` so legacy files with pre-existing
 * complexity findings do not block unrelated edits, while new violations fail fast locally.
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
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
const REGRESSION_FIX =
  "biome-complexity: For noExcessiveCognitiveComplexity, extract named functions or return early. For useMaxParams, group related arguments into one object. Not a fix: biome-ignore, raising the limit, excluding the file, turning the check off, or helpers that only hide the branches.\n";
const FORCE_IGNORES = ["!!.git", "!!.work", "!!.claude/worktrees", "!!**/node_modules"];
const TEMP_CFG_RE = /^\.lh-biome-cfg-(\d+)-[0-9a-f]+\.json$/u;
const STALE_CFG_AGE_MS = 5 * 60 * 1000;
const SIGNAL_NUMBERS = [
  ["SIGINT", 2],
  ["SIGTERM", 15],
  ["SIGHUP", 1],
];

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

const JSONC_COMMENT_RE = /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu;
const JSONC_TRAILING_COMMA_RE = /"(?:\\.|[^"\\])*"|,(\s*[}\]])/gu;

export function parseJsonc(source) {
  const withoutComments = source.replace(JSONC_COMMENT_RE, (match) =>
    match.startsWith('"') ? match : "",
  );
  const cleaned = withoutComments.replace(JSONC_TRAILING_COMMA_RE, (match, closing) =>
    closing ? closing : match,
  );
  return JSON.parse(cleaned);
}

function findRepoBiomeConfig(rootDir) {
  for (const name of ["biome.json", "biome.jsonc"]) {
    const candidate = path.join(rootDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return "";
}

function readRepoIncludes(baseConfig) {
  if (!baseConfig) return null;
  try {
    const parsed = parseJsonc(fs.readFileSync(baseConfig, "utf8"));
    if (Array.isArray(parsed?.files?.includes)) {
      return parsed.files.includes.filter((item) => typeof item === "string");
    }
  } catch {
    return null;
  }
  return null;
}

export function buildLayeredConfig(rootDir, complexityPath) {
  const baseConfig = findRepoBiomeConfig(rootDir);
  const extendsList = baseConfig ? [baseConfig, complexityPath] : [complexityPath];
  const repoIncludes = readRepoIncludes(baseConfig);
  const includes = repoIncludes && repoIncludes.length > 0 ? [...repoIncludes] : ["**"];
  for (const pattern of FORCE_IGNORES) {
    if (!includes.includes(pattern)) {
      includes.push(pattern);
    }
  }
  return {
    root: true,
    extends: extendsList,
    files: { includes },
  };
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

export function sweepStaleConfigs(targetDir, nowMs = Date.now()) {
  let entries;
  try {
    entries = fs.readdirSync(targetDir);
  } catch {
    return;
  }
  for (const name of entries) {
    const match = TEMP_CFG_RE.exec(name);
    if (!match) continue;
    const fullPath = path.join(targetDir, name);
    try {
      const stat = fs.lstatSync(fullPath);
      if (!stat.isFile()) continue;
      const pid = Number(match[1]);
      if (!isProcessAlive(pid) || nowMs - stat.mtimeMs > STALE_CFG_AGE_MS) {
        fs.rmSync(fullPath, { force: true });
      }
    } catch {}
  }
}

function resolveConfigTargetDir(rootDir) {
  const gitPath = path.join(rootDir, ".git");
  try {
    if (fs.lstatSync(gitPath).isDirectory()) {
      return gitPath;
    }
  } catch {
    return rootDir;
  }
  return rootDir;
}

function writeExclusiveTempConfig(targetDir, configObj) {
  const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY;
  const payload = JSON.stringify(configObj);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const rand = crypto.randomBytes(6).toString("hex");
    const cfgPath = path.join(targetDir, `.lh-biome-cfg-${String(process.pid)}-${rand}.json`);
    try {
      const fd = fs.openSync(cfgPath, flags, 0o600);
      try {
        fs.writeFileSync(fd, payload, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      return cfgPath;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  throw new Error(`failed to allocate exclusive temp config in ${targetDir}`);
}

function withFlatTempConfig(rootDir, complexityPath, callback) {
  const targetDir = resolveConfigTargetDir(rootDir);
  sweepStaleConfigs(targetDir);
  const cfgPath = writeExclusiveTempConfig(targetDir, buildLayeredConfig(rootDir, complexityPath));
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      fs.rmSync(cfgPath, { force: true });
    } catch {
      return;
    }
  };
  const onExit = () => cleanup();
  const signalHandlers = SIGNAL_NUMBERS.map(([signal, code]) => {
    const handler = () => {
      unregister();
      cleanup();
      process.exit(128 + code);
    };
    return [signal, handler];
  });
  const unregister = () => {
    process.off("exit", onExit);
    for (const [signal, handler] of signalHandlers) {
      process.off(signal, handler);
    }
  };
  process.on("exit", onExit);
  for (const [signal, handler] of signalHandlers) {
    process.on(signal, handler);
  }
  try {
    return callback(cfgPath);
  } finally {
    unregister();
    cleanup();
  }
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

function readRenamedPaths(rootDir) {
  const output = gitOutput(
    ["diff", "--cached", "--find-renames", "--diff-filter=R", "--name-status", "-z", "HEAD"],
    rootDir,
  );
  const fields = (output ?? "").split("\0");
  const oldPathByNewPath = new Map();
  for (let index = 0; index + 2 < fields.length; index += 3) {
    oldPathByNewPath.set(fields[index + 2], fields[index + 1]);
  }
  return oldPathByNewPath;
}

function countBaseFindings({ rootDir, files, complexityPath, biomeCmd }) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-biome-base-"));
  const written = [];
  const pathMap = new Map();
  const oldPathByNewPath = readRenamedPaths(rootDir);
  try {
    for (const relPath of files) {
      if (!relPath) continue;
      const headPath = oldPathByNewPath.get(relPath) ?? relPath;
      const content = readHeadFile(rootDir, headPath);
      if (content === null) continue;
      const dest = path.join(tempRoot, headPath);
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

  return withFlatTempConfig(rootDir, complexityPath, (cfgPath) => {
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
    const onlyComplexityRules = [...COMPLEXITY_RULES].map((rule) => `--only=${rule}`);
    spawnSync(
      biomeCmd,
      [
        "lint",
        "--max-diagnostics=none",
        "--no-errors-on-unmatched",
        `--config-path=${cfgPath}`,
        ...onlyComplexityRules,
        ...regressedFiles,
      ],
      { cwd: rootDir, stdio: "inherit" },
    );
    for (const reg of regressions) {
      process.stderr.write(
        `biome-complexity: ${reg.file}: complexity findings rose ${String(reg.baseCount)} -> ${String(reg.headCount)}. Fix functions flagged above until the count is at most ${String(reg.baseCount)}.\n`,
      );
    }
    process.stderr.write(REGRESSION_FIX);
    return 1;
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
