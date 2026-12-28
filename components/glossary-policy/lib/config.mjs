import { readFile as readFileFromDisk } from "node:fs/promises";
import path from "node:path";

import {
  assertRepoRelativePath,
  assertSingleFileName,
  validatePolicyOverride,
} from "./config-schema.mjs";

export { validatePolicyOverride };

export const DEFAULT_POLICY_PATH = path.join(import.meta.dirname, "..", "policy.json");
export const REPO_CONFIG_RELATIVE_PATH = ".github/glossary-policy.json";
export const DDD_CONVENTION_RELATIVE_PATH = "docs/conventions/domain-driven-design.yaml";
const DDD_GLOSSARY_FILE_KEY = "glossary_file";
const DDD_GLOSSARY_MAP_FILE_KEY = "glossary_map_file";

const YAML_SCALAR_RE = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/u;

function parseYamlScalarValue(rawValue) {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0 || trimmed === "null" || trimmed === "~") {
    return null;
  }
  const first = trimmed[0];
  if (first === '"' || first === "'") {
    const closeIdx = trimmed.indexOf(first, 1);
    return closeIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, closeIdx);
  }
  const commentIdx = trimmed.search(/\s+#/u);
  return (commentIdx === -1 ? trimmed : trimmed.slice(0, commentIdx)).trim();
}

function applyDddEntry({ key, parsed, source, overrides, additionalPaths }) {
  if (key === DDD_GLOSSARY_FILE_KEY) {
    if (parsed.includes("/")) {
      additionalPaths.push(assertRepoRelativePath(parsed, DDD_GLOSSARY_FILE_KEY, source));
      return;
    }
    overrides.glossaryFileName = assertSingleFileName(parsed, DDD_GLOSSARY_FILE_KEY, source);
    return;
  }
  if (parsed.includes("/")) {
    const relMapPath = assertRepoRelativePath(parsed, DDD_GLOSSARY_MAP_FILE_KEY, source);
    overrides.glossaryMapPath = relMapPath;
    overrides.glossaryMapFileName = path.posix.basename(relMapPath);
    return;
  }
  overrides.glossaryMapFileName = assertSingleFileName(parsed, DDD_GLOSSARY_MAP_FILE_KEY, source);
}

export function parseDddConventionOverrides(yamlText, source = DDD_CONVENTION_RELATIVE_PATH) {
  const overrides = {};
  const additionalPaths = [];
  for (const rawLine of yamlText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    const match = YAML_SCALAR_RE.exec(rawLine);
    if (!match) {
      continue;
    }
    const [, key, rawVal] = match;
    if (key !== DDD_GLOSSARY_FILE_KEY && key !== DDD_GLOSSARY_MAP_FILE_KEY) {
      continue;
    }
    const parsed = parseYamlScalarValue(rawVal);
    if (parsed) {
      applyDddEntry({ key, parsed, source, overrides, additionalPaths });
    }
  }
  if (additionalPaths.length > 0) {
    overrides.additionalGlossaryPaths = additionalPaths;
  }
  return overrides;
}

function mergePolicyConfigs(base, ...layers) {
  let merged = {
    ...base,
    mapSections: { ...base.mapSections },
    additionalGlossaryPaths: [...base.additionalGlossaryPaths],
  };
  for (const layer of layers) {
    if (!layer) {
      continue;
    }
    const nextAdditional = layer.additionalGlossaryPaths
      ? [...new Set([...merged.additionalGlossaryPaths, ...layer.additionalGlossaryPaths])]
      : merged.additionalGlossaryPaths;
    const resetMapPath =
      layer.glossaryMapFileName !== undefined && layer.glossaryMapPath === undefined;
    merged = {
      ...merged,
      ...layer,
      ...(resetMapPath ? { glossaryMapPath: null } : {}),
      mapSections: {
        ...merged.mapSections,
        ...(layer.mapSections ?? {}),
      },
      additionalGlossaryPaths: nextAdditional,
    };
  }
  return merged;
}

function parseJsonObject(text, source) {
  try {
    return JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${source}: invalid JSON (${detail}).`);
  }
}

export async function loadDefaultPolicy({
  defaultPolicyPath = DEFAULT_POLICY_PATH,
  readFile = (file) => readFileFromDisk(file, "utf8"),
} = {}) {
  const baseText = await readFile(defaultPolicyPath);
  if (baseText === null) {
    throw new Error(`Default glossary policy not found at ${defaultPolicyPath}.`);
  }
  return validatePolicyOverride(parseJsonObject(baseText, defaultPolicyPath), defaultPolicyPath, {
    requireAll: true,
  });
}

export async function loadConfig({ repoRoot, configPath = "", defaultPolicyPath, readFile }) {
  if (typeof readFile !== "function") {
    throw new Error("loadConfig requires an injected readFile port.");
  }
  const baseConfig = await loadDefaultPolicy({ defaultPolicyPath, readFile });

  const dddText = await readFile(path.join(repoRoot, DDD_CONVENTION_RELATIVE_PATH));
  const dddLayer =
    dddText === null ? null : parseDddConventionOverrides(dddText, DDD_CONVENTION_RELATIVE_PATH);

  const repoCfgText = await readFile(path.join(repoRoot, REPO_CONFIG_RELATIVE_PATH));
  const repoLayer =
    repoCfgText === null
      ? null
      : validatePolicyOverride(
          parseJsonObject(repoCfgText, REPO_CONFIG_RELATIVE_PATH),
          REPO_CONFIG_RELATIVE_PATH,
        );

  let cliLayer = null;
  if (configPath) {
    const cliText = await readFile(path.resolve(configPath));
    if (cliText === null) {
      throw new Error(`Configured glossary policy file not found: ${configPath}`);
    }
    cliLayer = validatePolicyOverride(parseJsonObject(cliText, configPath), configPath);
  }

  return mergePolicyConfigs(baseConfig, dddLayer, repoLayer, cliLayer);
}
