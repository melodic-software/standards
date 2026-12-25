import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

import {
  CapabilityUnavailableError,
  createCheckResult,
  execProcess,
  PreflightConfigurationError,
  SKIP_REASONS,
} from "./contracts.mjs";
import { defaultRegistry } from "./registry.mjs";

const DEFAULT_BASE_CANDIDATES = ["origin/HEAD", "origin/main", "main", "HEAD"];

function splitNullPaths(stdout) {
  return stdout
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.replaceAll("\\", "/"));
}

async function resolveCommit(repoRoot, ref) {
  const result = await execProcess({
    command: "git",
    args: ["-C", repoRoot, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
    cwd: repoRoot,
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

async function resolveDefaultBaseRef(repoRoot) {
  for (const candidate of DEFAULT_BASE_CANDIDATES) {
    if ((await resolveCommit(repoRoot, candidate)) !== null) {
      return candidate;
    }
  }
  return "";
}

async function resolveGitTopLevel(repoRoot) {
  const result = await execProcess({
    command: "git",
    args: ["-C", repoRoot, "rev-parse", "--show-toplevel"],
    cwd: repoRoot,
  });
  return result.status === 0 && result.stdout.trim().length > 0
    ? path.resolve(result.stdout.trim())
    : path.resolve(repoRoot);
}

function assertGitSuccess(result, description) {
  if (result.status === 0) {
    return;
  }
  const detail = (result.stderr || result.stdout || "git command failed").trim().split(/\r?\n/u)[0];
  throw new PreflightConfigurationError(`${description} failed: ${detail}`);
}

export async function discoverChangedFiles({ repoRoot, baseRef = "" }) {
  const topLevel = await resolveGitTopLevel(repoRoot);
  if (baseRef && (await resolveCommit(topLevel, baseRef)) === null) {
    throw new PreflightConfigurationError(
      `Base ref "${baseRef}" could not be resolved in ${topLevel}.`,
    );
  }
  const resolvedBase = baseRef || (await resolveDefaultBaseRef(topLevel));
  const [branchDiff, unstagedDiff, stagedDiff, untracked] = await Promise.all([
    resolvedBase
      ? execProcess({
          command: "git",
          args: ["-C", topLevel, "diff", "--name-only", "-z", `${resolvedBase}...HEAD`],
          cwd: topLevel,
        })
      : Promise.resolve({ status: 0, stdout: "", stderr: "" }),
    execProcess({
      command: "git",
      args: ["-C", topLevel, "diff", "--name-only", "-z"],
      cwd: topLevel,
    }),
    execProcess({
      command: "git",
      args: ["-C", topLevel, "diff", "--cached", "--name-only", "-z"],
      cwd: topLevel,
    }),
    execProcess({
      command: "git",
      args: ["-C", topLevel, "ls-files", "--others", "--exclude-standard", "-z"],
      cwd: topLevel,
    }),
  ]);

  if (resolvedBase) {
    assertGitSuccess(branchDiff, `git diff ${resolvedBase}...HEAD`);
  }
  assertGitSuccess(unstagedDiff, "git diff");
  assertGitSuccess(stagedDiff, "git diff --cached");
  assertGitSuccess(untracked, "git ls-files --others");

  const combined = new Set([
    ...splitNullPaths(branchDiff.stdout),
    ...splitNullPaths(unstagedDiff.stdout),
    ...splitNullPaths(stagedDiff.stdout),
    ...splitNullPaths(untracked.stdout),
  ]);

  const files = [...combined].sort((left, right) => left.localeCompare(right));

  return { repoRoot: topLevel, baseRef: resolvedBase, files };
}

async function walkDirectoryFiles(rootDir) {
  const collected = [];
  async function walk(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        collected.push(path.relative(rootDir, fullPath).split(path.sep).join("/"));
      }
    }
  }
  await walk(rootDir);
  return collected.sort((left, right) => left.localeCompare(right));
}

async function discoverAllFiles({ repoRoot }) {
  const tracked = await execProcess({
    command: "git",
    args: ["-C", repoRoot, "ls-files", "-z"],
    cwd: repoRoot,
  });
  if (tracked.status === 0) {
    return splitNullPaths(tracked.stdout)
      .filter((relPath) => existsSync(path.join(repoRoot, relPath)))
      .sort((left, right) => left.localeCompare(right));
  }
  return walkDirectoryFiles(repoRoot);
}

export function runDescribe({ repoRoot = process.cwd(), registry = defaultRegistry } = {}) {
  const startedAt = performance.now();
  const resolvedRoot = path.resolve(repoRoot);
  const repoContext = { repoRoot: resolvedRoot };
  const adapters = registry.select({ surface: "describe", profile: "full" });
  const descriptions = adapters.map((adapter) => ({
    id: adapter.id,
    surfaces: adapter.surfaces,
    profiles: adapter.profiles,
    ...adapter.describe(repoContext),
  }));
  const prContractEntry = descriptions.find((item) => item.id === "pr-contract") ?? null;
  return {
    repoRoot: resolvedRoot,
    durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
    prContract: prContractEntry?.contract ?? null,
    automationSource: prContractEntry?.automationSource ?? null,
    checks: descriptions,
  };
}

export async function runPrPreflightCheck({
  repoRoot = process.cwd(),
  title,
  body = "",
  registry = defaultRegistry,
}) {
  const startedAt = performance.now();
  const resolvedRoot = path.resolve(repoRoot);
  const adapters = registry.select({ surface: "pr", profile: "fast" });
  if (adapters.length === 0) {
    throw new PreflightConfigurationError("No PR preflight adapter is registered.");
  }
  const repoContext = { repoRoot: resolvedRoot, title, body };
  const results = await Promise.all(
    adapters.map(async (adapter) => {
      const checkStart = performance.now();
      const capability = await adapter.probeCapability(repoContext);
      if (!capability.available) {
        return createCheckResult({
          checkId: adapter.id,
          status: "skipped",
          skipReason: SKIP_REASONS.CAPABILITY_UNAVAILABLE,
          remediation: capability.remediation ?? capability.reason ?? "",
          durationMs: performance.now() - checkStart,
        });
      }
      const diagnostics = await adapter.run([], repoContext);
      const hasErrors = diagnostics.some((item) => item.severity === "error");
      return createCheckResult({
        checkId: adapter.id,
        status: hasErrors ? "failed" : "passed",
        diagnostics,
        durationMs: performance.now() - checkStart,
      });
    }),
  );
  const diagnostics = results.flatMap((item) => item.diagnostics);
  const ok = !diagnostics.some((item) => item.severity === "error");
  return {
    ok,
    repoRoot: resolvedRoot,
    durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
    checks: results,
    diagnostics,
  };
}

async function executeCheckAdapter(adapter, targetFiles, repoContext) {
  const checkStart = performance.now();
  const matchedFiles = adapter.matchFiles(targetFiles, repoContext);
  if (matchedFiles.length === 0) {
    return createCheckResult({
      checkId: adapter.id,
      status: "skipped",
      skipReason: SKIP_REASONS.NO_MATCHING_FILES,
      durationMs: performance.now() - checkStart,
    });
  }
  const capability = await adapter.probeCapability(repoContext);
  if (!capability.available) {
    return createCheckResult({
      checkId: adapter.id,
      status: "skipped",
      skipReason: SKIP_REASONS.CAPABILITY_UNAVAILABLE,
      remediation: capability.remediation ?? capability.reason ?? "",
      durationMs: performance.now() - checkStart,
      matchedFiles,
    });
  }
  let diagnostics;
  try {
    diagnostics = await adapter.run(matchedFiles, repoContext);
  } catch (error) {
    if (error instanceof CapabilityUnavailableError) {
      return createCheckResult({
        checkId: adapter.id,
        status: "skipped",
        skipReason: SKIP_REASONS.CAPABILITY_UNAVAILABLE,
        remediation: error.remediation || error.message,
        durationMs: performance.now() - checkStart,
        matchedFiles,
      });
    }
    throw error;
  }
  const hasErrors = diagnostics.some((item) => item.severity === "error");
  return createCheckResult({
    checkId: adapter.id,
    status: hasErrors ? "failed" : "passed",
    diagnostics,
    durationMs: performance.now() - checkStart,
    matchedFiles,
  });
}

export async function runRepoPreflightChecks({
  repoRoot = process.cwd(),
  changed = true,
  baseRef = "",
  profile = "fast",
  only = [],
  skip = [],
  files = null,
  visibility = "private",
  strict = false,
  env = process.env,
  registry = defaultRegistry,
} = {}) {
  const startedAt = performance.now();
  const resolvedRoot = await resolveGitTopLevel(path.resolve(repoRoot));
  const selectedAdapters = registry.select({
    surface: "check",
    profile,
    only,
    skip,
  });

  let effectiveBaseRef = baseRef;
  let targetFiles;
  if (Array.isArray(files)) {
    targetFiles = [...files].sort((left, right) => left.localeCompare(right));
  } else if (changed) {
    const discovered = await discoverChangedFiles({ repoRoot: resolvedRoot, baseRef });
    effectiveBaseRef = discovered.baseRef;
    targetFiles = discovered.files;
  } else {
    targetFiles = await discoverAllFiles({ repoRoot: resolvedRoot });
  }

  const repoContext = {
    repoRoot: resolvedRoot,
    changed,
    baseRef: effectiveBaseRef,
    visibility,
    strict,
    env,
  };

  const results = await Promise.all(
    selectedAdapters.map((adapter) => executeCheckAdapter(adapter, targetFiles, repoContext)),
  );
  const diagnostics = results.flatMap((item) => item.diagnostics);
  const ok = !diagnostics.some((item) => item.severity === "error");

  return {
    ok,
    repoRoot: resolvedRoot,
    profile,
    changed,
    baseRef: effectiveBaseRef,
    targetFileCount: targetFiles.length,
    durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
    checks: results,
    diagnostics,
  };
}
