import { readdir } from "node:fs/promises";
import path from "node:path";

const YAML_EXTENSION = /\.ya?ml$/u;
const PLATFORM_YAML_PATHS = [
  /^\.github\/workflows\/[^/]+\.ya?ml$/u,
  /^(?:\.github\/actions\/.+\/)?action\.ya?ml$/u,
  /^\.github\/dependabot\.ya?ml$/u,
  /^\.github\/zizmor\.ya?ml$/u,
  /^\.github\/ISSUE_TEMPLATE\/[^/]+\.ya?ml$/u,
];
const CONTEXT_ROOTS = [".github", "docs/conventions"];
const IGNORED_SEGMENTS = new Set(["node_modules", "fixtures", ".git"]);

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
    if (IGNORED_SEGMENTS.has(entry.name)) {
      continue;
    }
    const nextRel = `${relativeDir}/${entry.name}`;
    if (entry.isDirectory()) {
      await collectYamlFiles(root, nextRel, results);
    } else if (entry.isFile() && YAML_EXTENSION.test(entry.name)) {
      results.push(nextRel);
    }
  }
}

async function rootActionYamlFiles(root) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  return entries
    .filter(
      (entry) => entry.isFile() && (entry.name === "action.yml" || entry.name === "action.yaml"),
    )
    .map((entry) => entry.name);
}

function isPlatformYaml(file) {
  return PLATFORM_YAML_PATHS.some((pattern) => pattern.test(file));
}

function contextKeyFor(file) {
  if (file.startsWith(".github/workflows/")) {
    return ".github/workflows";
  }
  if (file.startsWith(".github/ISSUE_TEMPLATE/")) {
    return ".github/ISSUE_TEMPLATE";
  }
  if (file === "action.yml" || file === "action.yaml") {
    return "action-root";
  }
  if (file.startsWith(".github/actions/")) {
    return path.posix.dirname(file);
  }
  if (file === ".github/dependabot.yml" || file === ".github/zizmor.yml") {
    return ".github-platform-root";
  }
  if (file.startsWith(".github/")) {
    const dir = path.posix.dirname(file);
    return dir === ".github" ? ".github-nonplatform-root" : dir;
  }
  return "docs/conventions";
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

export async function platformBoundaryFindings(root, isWaived) {
  const files = [...(await rootActionYamlFiles(root))];
  for (const dir of CONTEXT_ROOTS) {
    await collectYamlFiles(root, dir, files);
  }
  const sorted = [...new Set(files)].sort((left, right) => left.localeCompare(right));
  const findings = [];
  const contextExtensions = new Map();

  for (const file of sorted) {
    if (isWaived(file, "yaml-platform-boundary")) {
      continue;
    }
    const ext = file.endsWith(".yml") ? ".yml" : ".yaml";
    const platform = isPlatformYaml(file);
    if (platform && ext !== ".yml") {
      findings.push({
        level: "error",
        rule: "yaml-platform-boundary",
        file,
        line: 1,
        message: `GitHub platform file \`${file}\` must use \`.yml\` (RFC 9512 clean platform boundary)`,
      });
    } else if (!platform && ext !== ".yaml") {
      findings.push({
        level: "error",
        rule: "yaml-platform-boundary",
        file,
        line: 1,
        message: `non-platform YAML file \`${file}\` must use \`.yaml\` (RFC 9512 clean platform boundary)`,
      });
    }

    const contextKey = contextKeyFor(file);
    const seen = contextExtensions.get(contextKey) ?? { yml: [], yaml: [] };
    seen[ext === ".yml" ? "yml" : "yaml"].push(file);
    contextExtensions.set(contextKey, seen);
  }

  for (const [contextKey, seen] of contextExtensions.entries()) {
    if (seen.yml.length > 0 && seen.yaml.length > 0) {
      const flagged = isPlatformYaml(seen.yml[0]) ? seen.yaml : seen.yml;
      for (const file of flagged) {
        if (findings.some((item) => item.file === file)) {
          continue;
        }
        findings.push({
          level: "error",
          rule: "yaml-platform-boundary",
          file,
          line: 1,
          message: `context \`${contextKey}\` mixes \`.yml\` and \`.yaml\` extensions`,
        });
      }
    }
  }

  return findings;
}
