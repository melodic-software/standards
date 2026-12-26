import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../..");
const CHECK_DEFAULTS_PATH = path.join(
  STANDARDS_ROOT,
  "components/check-defaults/check-defaults.json",
);
const AUTOMATION_CANDIDATES = ["automation.json", ".github/automation.json"];

let cachedDefaults = null;

export function getStandardsRoot() {
  return STANDARDS_ROOT;
}

function loadCheckDefaults() {
  if (cachedDefaults !== null) {
    return cachedDefaults;
  }
  cachedDefaults = JSON.parse(readFileSync(CHECK_DEFAULTS_PATH, "utf8"));
  return cachedDefaults;
}

export function loadRepoAutomation(repoRoot) {
  for (const candidate of AUTOMATION_CANDIDATES) {
    const fullPath = path.join(repoRoot, candidate);
    if (!existsSync(fullPath)) {
      continue;
    }
    const raw = readFileSync(fullPath, "utf8");
    const data = JSON.parse(raw);
    return { present: true, path: candidate, data };
  }
  return { present: false, path: "", data: {} };
}

function toCamelCase(name) {
  return name.replace(/-(\w)/gu, (_, letter) => letter.toUpperCase());
}

export function isRunCheckEnabled(automation, checkName) {
  const defaults = loadCheckDefaults();
  const camel = toCamelCase(checkName);
  const checks = automation?.data?.checks ?? {};
  const runToggle = checks.runChecks?.[camel];
  if (typeof runToggle === "boolean") {
    return runToggle;
  }
  if (runToggle && typeof runToggle === "object" && typeof runToggle.enabled === "boolean") {
    return runToggle.enabled;
  }
  const toolToggle = checks.staticAnalysis?.tools?.[checkName]?.enabled;
  if (typeof toolToggle === "boolean") {
    return toolToggle;
  }
  const legacyToggle = checks.tools?.[checkName];
  if (typeof legacyToggle === "boolean") {
    return legacyToggle;
  }
  const defaultValue = defaults.runChecks?.[camel];
  return typeof defaultValue === "boolean" ? defaultValue : true;
}

export function getRunCheckOption(automation, key) {
  return automation?.data?.checks?.runChecks?.[key];
}

export function resolveStaticAnalysisMode(automation, toolName) {
  const defaults = loadCheckDefaults();
  const camel = toCamelCase(toolName);
  const checks = automation?.data?.checks ?? {};
  return (
    checks.runChecks?.[`${camel}Mode`] ??
    checks.staticAnalysis?.tools?.[toolName]?.mode ??
    checks.staticAnalysis?.mode ??
    defaults.staticAnalysis?.tools?.[toolName]?.mode ??
    defaults.staticAnalysis?.mode ??
    "enforcing"
  );
}

export function isLanguageEnabled(automation, language) {
  const languages = automation?.data?.checks?.languages;
  if (!Array.isArray(languages)) {
    return true;
  }
  return languages.some((item) => typeof item === "string" && item.toLowerCase() === language);
}

export function getToolExcludeGlobs(automation, toolName) {
  const entries = automation?.data?.checks?.staticAnalysis?.tools?.[toolName]?.exclude;
  if (!Array.isArray(entries)) {
    return [];
  }
  const globs = [];
  for (const entry of entries) {
    if (typeof entry === "string" && entry.trim().length > 0) {
      globs.push(entry.trim());
    } else if (entry && typeof entry.glob === "string" && entry.glob.trim().length > 0) {
      globs.push(entry.glob.trim());
    }
  }
  return globs;
}

export function filterExcludedFiles(files, excludeGlobs) {
  if (!Array.isArray(excludeGlobs) || excludeGlobs.length === 0) {
    return files;
  }
  return files.filter((file) => {
    const normalized = file.replaceAll("\\", "/");
    return !excludeGlobs.some((glob) => path.posix.matchesGlob(normalized, glob));
  });
}
