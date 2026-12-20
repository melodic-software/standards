#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

const ZERO_SHA = /^0+$/u;
const HEX_SHA = /^[0-9a-f]{40}$/iu;

export const FULL_SWEEP_PATHS = new Set([
  ".github/workflows/maintenance-sync-standards.yml",
  "distribution/compute-sync-targets.mjs",
  "distribution/package-lock.json",
  "distribution/package.json",
  "distribution/sync-manifest-git.mjs",
  "distribution/sync-manifest-overrides.mjs",
  "distribution/sync-manifest.mjs",
  "distribution/sync-manifest.schema.json",
  "distribution/sync-manifest.sh",
  "distribution/validate-sync-manifest.mjs",
]);

function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.keys(value)
    .sort((left, right) => left.localeCompare(right))
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  return `{${entries.join(",")}}`;
}

export function computeImpactedTargets({
  eventName,
  inputTargets = "",
  changedFiles,
  beforeManifest,
  afterManifest,
  manifestPath = "distribution/sync-manifest.yml",
}) {
  if (eventName !== "push") {
    return {
      run: true,
      targets: inputTargets.trim(),
      reason: `event:${eventName || "unknown"}`,
    };
  }
  if (!afterManifest?.components || !afterManifest?.targets) {
    return { run: true, targets: "", reason: "missing-after-manifest" };
  }
  if (!Array.isArray(changedFiles)) {
    return { run: true, targets: "", reason: "diff-unavailable" };
  }
  if (changedFiles.some((filePath) => FULL_SWEEP_PATHS.has(filePath))) {
    return { run: true, targets: "", reason: "engine-or-workflow-changed" };
  }

  const changedSet = new Set(changedFiles);
  const impactedComponents = new Set();
  const impactedTargets = new Set();

  if (changedSet.has(manifestPath)) {
    if (!beforeManifest?.components || !beforeManifest?.targets) {
      return { run: true, targets: "", reason: "before-manifest-unavailable" };
    }
    const allComponentNames = new Set([
      ...Object.keys(beforeManifest.components),
      ...Object.keys(afterManifest.components),
    ]);
    for (const component of allComponentNames) {
      if (
        canonicalJson(beforeManifest.components[component] ?? null) !==
        canonicalJson(afterManifest.components[component] ?? null)
      ) {
        impactedComponents.add(component);
      }
    }
    for (const [target, afterTarget] of Object.entries(afterManifest.targets)) {
      const beforeTarget = beforeManifest.targets[target];
      if (
        beforeTarget === undefined ||
        canonicalJson(beforeTarget) !== canonicalJson(afterTarget)
      ) {
        impactedTargets.add(target);
      }
    }
  }

  for (const [component, definition] of Object.entries(afterManifest.components)) {
    const sources = Object.keys(definition?.files ?? {});
    if (sources.some((source) => changedSet.has(source))) {
      impactedComponents.add(component);
    }
  }

  let grew = true;
  while (grew) {
    grew = false;
    for (const [component, definition] of Object.entries(afterManifest.components)) {
      if (impactedComponents.has(component)) continue;
      const deps = definition?.requires ?? [];
      if (deps.some((dep) => impactedComponents.has(dep))) {
        impactedComponents.add(component);
        grew = true;
      }
    }
  }

  const allTargets = Object.keys(afterManifest.targets).sort((left, right) =>
    left.localeCompare(right),
  );
  for (const target of allTargets) {
    const managed = afterManifest.targets[target]?.managed ?? [];
    if (managed.some((component) => impactedComponents.has(component))) {
      impactedTargets.add(target);
    }
  }

  if (impactedTargets.size === 0) {
    return { run: false, targets: "", reason: "no-impacted-targets" };
  }
  if (impactedTargets.size === allTargets.length) {
    return { run: true, targets: "", reason: "all-targets-impacted" };
  }
  const sorted = [...impactedTargets].sort((left, right) => left.localeCompare(right));
  return {
    run: true,
    targets: sorted.join(","),
    reason: `delta:${sorted.length}/${allTargets.length}`,
  };
}

function readGitChangedFiles(cwd, beforeSha, afterSha) {
  if (!beforeSha || ZERO_SHA.test(beforeSha) || !HEX_SHA.test(beforeSha)) {
    return null;
  }
  try {
    const out = execFileSync("git", ["diff", "--name-only", beforeSha, afterSha], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return null;
  }
}

function readGitManifest(cwd, ref, manifestPath) {
  if (!ref || ZERO_SHA.test(ref)) return null;
  try {
    const raw = execFileSync("git", ["show", `${ref}:${manifestPath}`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return parseYaml(raw);
  } catch {
    return null;
  }
}

function writeOutput(key, value) {
  const line = `${key}=${value}\n`;
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, line, "utf8");
  } else {
    process.stdout.write(line);
  }
}

function main() {
  const cwd = process.cwd();
  const eventName = process.env.EVENT_NAME || "";
  const inputTargets = process.env.INPUT_TARGETS || "";
  const beforeSha = (process.env.BEFORE_SHA || "").trim();
  const afterSha = (process.env.AFTER_SHA || "HEAD").trim() || "HEAD";
  const manifestPath = process.env.MANIFEST_PATH || "distribution/sync-manifest.yml";

  let result;
  if (eventName === "push") {
    const afterManifest = parseYaml(readFileSync(path.join(cwd, manifestPath), "utf8"));
    const changedFiles = readGitChangedFiles(cwd, beforeSha, afterSha);
    const beforeManifest =
      changedFiles?.includes(manifestPath) === true
        ? readGitManifest(cwd, beforeSha, manifestPath)
        : null;
    result = computeImpactedTargets({
      eventName,
      inputTargets,
      changedFiles,
      beforeManifest,
      afterManifest,
      manifestPath,
    });
  } else {
    result = computeImpactedTargets({ eventName, inputTargets });
  }

  process.stderr.write(
    `compute-sync-targets: run=${String(result.run)} targets=${result.targets || "<all>"} (${result.reason})\n`,
  );
  writeOutput("run", String(result.run));
  writeOutput("targets", result.targets);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
