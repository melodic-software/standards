import path from "node:path";

import { validatePolicyOverride } from "./config-schema.mjs";

export { validatePolicyOverride };

export const DEFAULT_POLICY_PATH = path.join(import.meta.dirname, "..", "policy.json");
export const REPO_CONFIG_RELATIVE_PATH = ".github/adr-policy.json";

function parsePolicy(text, source, requireAll = false) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${source}: invalid JSON (${error.message}).`, { cause: error });
  }
  return validatePolicyOverride(raw, source, { requireAll });
}

export async function loadConfig({
  repoRoot,
  configPath = "",
  defaultPolicyPath = DEFAULT_POLICY_PATH,
  readFile,
}) {
  const base = await readFile(defaultPolicyPath);
  if (base === null) {
    throw new Error(`Default ADR policy not found at ${defaultPolicyPath}.`);
  }
  const config = parsePolicy(base, defaultPolicyPath, true);
  const sources = new Map();
  const apply = (text, source) => {
    const overrides = parsePolicy(text, source);
    for (const [key, value] of Object.entries(overrides)) {
      config[key] = value;
      sources.set(key, source);
    }
  };
  const repo = await readFile(path.join(repoRoot, REPO_CONFIG_RELATIVE_PATH));
  if (repo !== null) {
    apply(repo, REPO_CONFIG_RELATIVE_PATH);
  }
  const configFile =
    configPath && path.relative(repoRoot, path.resolve(configPath)).replaceAll("\\", "/");
  if (configPath) {
    const explicit = await readFile(path.resolve(configPath));
    if (explicit === null) {
      throw new Error(`Configured ADR policy file not found: ${configPath}`);
    }
    apply(explicit, configFile);
  }
  validatePolicyOverride(config, "merged ADR policy", { requireAll: true });
  return { config, sources, configFile };
}
