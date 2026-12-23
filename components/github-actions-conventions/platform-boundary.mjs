import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { parseDocument } from "yaml";

const YAML_EXTENSION = /\.ya?ml$/u;
const PLATFORM_YAML_PATHS = [
  /^\.github\/workflows\/[^/]+\.ya?ml$/u,
  /^(?:\.github\/actions\/.+\/)?action\.ya?ml$/u,
  /^\.github\/dependabot\.ya?ml$/u,
  /^\.github\/ISSUE_TEMPLATE\/[^/]+\.ya?ml$/u,
];
const LEGACY_NON_PLATFORM_YML = [
  /^\.golangci\.yml$/u,
  /^\.yarnrc\.yml$/u,
  /^lefthook(?:-remote)?\.yml$/u,
  /^\.lefthook\/[^/]+\.yml$/u,
  /^distribution\/sync-manifest\.yml$/u,
  /^plugins\/[^/]+\/git-hooks\/lefthook-remote\.yml$/u,
  /^components\/commit-convention\/commit-convention\.yml$/u,
  /^components\/go-analysis\/golangci-complexity\.yml$/u,
  /^components\/lefthook-(?:base|powershell|python|shellcheck|typescript)\/lefthook(?:-remote)?\.yml$/u,
  /^components\/lychee-online\/targets\/[^/]+\.yml$/u,
];
// chezmoi names the target config.yml after these sources: https://www.chezmoi.io/reference/source-state-attributes/
const CHEZMOI_GITHUB_CLI_CONFIG = new Set([
  "dot_config/gh/modify_config.yml",
  "AppData/Roaming/GitHub CLI/modify_config.yml",
]);
const IGNORED_SEGMENTS = new Set([
  "node_modules",
  "fixtures",
  "evals",
  "testdata",
  ".git",
  ".work",
  ".engineering-guidance",
  ".playwright-cli",
]);
const LINKED_WORKTREES = ".claude/worktrees";

async function collectYamlFiles(root, relativeDir, results) {
  let entries;
  try {
    entries = await readdir(path.join(root, relativeDir), { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  for (const entry of entries) {
    const nextRel = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
    if (IGNORED_SEGMENTS.has(entry.name) || nextRel === LINKED_WORKTREES) {
      continue;
    }
    if (entry.isDirectory()) {
      await collectYamlFiles(root, nextRel, results);
    } else if (entry.isFile() && YAML_EXTENSION.test(entry.name)) {
      results.push(nextRel);
    }
  }
}

function isPlatformYaml(file) {
  return PLATFORM_YAML_PATHS.some((pattern) => pattern.test(file));
}

function collectPlatformSourcesFromMap(fileMap, sources) {
  if (typeof fileMap !== "object" || fileMap === null) {
    return;
  }
  for (const [source, destination] of Object.entries(fileMap)) {
    if (typeof destination === "string" && isPlatformYaml(destination)) {
      sources.add(source);
    }
  }
}

async function loadSyncedPlatformSources(root) {
  let raw;
  try {
    raw = await readFile(path.join(root, "distribution", "sync-manifest.yml"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return new Set();
    }
    throw error;
  }
  const parsed = parseDocument(raw).toJSON();
  const sources = new Set();
  for (const component of Object.values(parsed?.components ?? {})) {
    collectPlatformSourcesFromMap(component?.files, sources);
  }
  for (const target of Object.values(parsed?.targets ?? {})) {
    for (const mapping of Object.values(target?.["dest-overrides"] ?? {})) {
      collectPlatformSourcesFromMap(mapping, sources);
    }
  }
  return sources;
}

function isAcceptedYml(file, syncedPlatformSources) {
  return (
    CHEZMOI_GITHUB_CLI_CONFIG.has(file) ||
    syncedPlatformSources.has(file) ||
    LEGACY_NON_PLATFORM_YML.some((pattern) => pattern.test(file))
  );
}

function contextKeyFor(file) {
  if (file.startsWith(".github/workflows/")) {
    return ".github/workflows";
  }
  if (file.startsWith(".github/ISSUE_TEMPLATE/")) {
    return ".github/ISSUE_TEMPLATE";
  }
  if (file === "action.yml" || file === "action.yaml") {
    return "action-platform-root";
  }
  if (file.startsWith(".github/actions/")) {
    const dir = path.posix.dirname(file);
    return isPlatformYaml(file) ? `action-platform:${dir}` : dir;
  }
  if (file === ".github/dependabot.yml" || file === ".github/dependabot.yaml") {
    return ".github-platform-root";
  }
  if (file.startsWith(".github/")) {
    const dir = path.posix.dirname(file);
    return dir === ".github" ? ".github-nonplatform-root" : dir;
  }
  if (file.startsWith("config/")) {
    return "config";
  }
  if (file.startsWith("docs/conventions/")) {
    return "docs/conventions";
  }
  const dir = path.posix.dirname(file);
  return dir === "." ? "repo-root" : dir;
}

function crossRepoPrefix(usesText) {
  if (typeof usesText !== "string") {
    return undefined;
  }
  const trimmed = usesText.trim();
  if (trimmed === "" || trimmed.startsWith("./") || trimmed.startsWith("$/")) {
    return undefined;
  }
  const atIndex = trimmed.lastIndexOf("@");
  return atIndex === -1 ? trimmed : trimmed.slice(0, atIndex);
}

export function crossRepoPrivateWorkflowTarget(usesText, prefix = "_") {
  const target = crossRepoPrefix(usesText);
  if (target === undefined) {
    return undefined;
  }
  const lastSlash = target.lastIndexOf("/");
  if (lastSlash === -1) {
    return undefined;
  }
  const basename = target.slice(lastSlash + 1);
  if (!basename.startsWith(prefix) || !YAML_EXTENSION.test(basename)) {
    return undefined;
  }
  return target;
}

function boundaryFinding(file, message) {
  return { level: "error", rule: "yaml-platform-boundary", file, line: 1, message };
}

function extensionBoundaryFinding(file, ext) {
  const platform = isPlatformYaml(file);
  if (platform && ext !== ".yml") {
    return boundaryFinding(
      file,
      `GitHub platform file \`${file}\` must use \`.yml\` (RFC 9512 clean platform boundary)`,
    );
  }
  if (!platform && ext !== ".yaml") {
    return boundaryFinding(
      file,
      `non-platform YAML file \`${file}\` must use \`.yaml\` (RFC 9512 clean platform boundary)`,
    );
  }
  return undefined;
}

function collectMixedExtensionFindings(contextExtensions, existingFindings) {
  const flaggedFiles = new Set(existingFindings.map((item) => item.file));
  const mixed = [];
  for (const [contextKey, seen] of contextExtensions.entries()) {
    if (seen.yml.length === 0 || seen.yaml.length === 0) {
      continue;
    }
    const flagged = isPlatformYaml(seen.yml[0]) ? seen.yaml : seen.yml;
    for (const file of flagged) {
      if (flaggedFiles.has(file)) {
        continue;
      }
      mixed.push(
        boundaryFinding(file, `context \`${contextKey}\` mixes \`.yml\` and \`.yaml\` extensions`),
      );
    }
  }
  return mixed;
}

export async function platformBoundaryFindings(root, isWaived) {
  const files = [];
  const [syncedPlatformSources] = await Promise.all([
    loadSyncedPlatformSources(root),
    collectYamlFiles(root, "", files),
  ]);
  files.sort((left, right) => left.localeCompare(right));
  const findings = [];
  const contextExtensions = new Map();

  for (const file of files) {
    if (isWaived(file, "yaml-platform-boundary") || isAcceptedYml(file, syncedPlatformSources)) {
      continue;
    }
    const ext = file.endsWith(".yml") ? ".yml" : ".yaml";
    const finding = extensionBoundaryFinding(file, ext);
    if (finding !== undefined) {
      findings.push(finding);
    }
    const contextKey = contextKeyFor(file);
    const seen = contextExtensions.get(contextKey) ?? { yml: [], yaml: [] };
    seen[ext === ".yml" ? "yml" : "yaml"].push(file);
    contextExtensions.set(contextKey, seen);
  }

  return [...findings, ...collectMixedExtensionFindings(contextExtensions, findings)];
}
