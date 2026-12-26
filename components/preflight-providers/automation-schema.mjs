import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";

import { getStandardsRoot } from "./automation-config.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "automation-schema";
const AUTOMATION_FILES = new Set(["automation.json", ".github/automation.json"]);
const SCHEMA_REL = "schemas/v1/automation.schema.json";
const SCHEMA_FILE_SUFFIX = ".schema.json";
const CI_WORKFLOWS_ENV_KEYS = ["PREFLIGHT_CI_WORKFLOWS_DIR", "CI_WORKFLOWS_DIR"];
const GITDIR_PREFIX = "gitdir:";
const WORKTREE_GITDIR_RE = /^(.*)\/\.git\/worktrees\/[^/]+$/u;
const REMEDIATION =
  "Align automation.json with melodic-software/ci-workflows schemas/v1/automation.schema.json.";

const require = createRequire(import.meta.url);
const validatorCache = new Map();

function isRegularFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveWorktreeMainCheckout(dir) {
  const gitFile = path.join(dir, ".git");
  if (!isRegularFile(gitFile)) {
    return null;
  }
  try {
    const firstLine = readFileSync(gitFile, "utf8").split(/\r?\n/u, 1)[0]?.trim() ?? "";
    if (!firstLine.toLowerCase().startsWith(GITDIR_PREFIX)) {
      return null;
    }
    const rawGitDir = firstLine.slice(GITDIR_PREFIX.length).trim();
    if (rawGitDir.length === 0) {
      return null;
    }
    const absGitDir = path.resolve(dir, rawGitDir).replaceAll("\\", "/");
    const match = WORKTREE_GITDIR_RE.exec(absGitDir);
    return match?.[1] ? path.resolve(match[1]) : null;
  } catch {
    return null;
  }
}

export function resolveAutomationSchemaPath(env = process.env) {
  for (const key of CI_WORKFLOWS_ENV_KEYS) {
    const raw = String(env?.[key] ?? "").trim();
    if (raw.length > 0) {
      const candidate = path.join(path.resolve(raw), SCHEMA_REL);
      if (isRegularFile(candidate)) {
        return candidate;
      }
    }
  }
  const standardsRoot = getStandardsRoot();
  const dirs = [path.resolve(standardsRoot, "..", "ci-workflows")];
  const mainCheckout = resolveWorktreeMainCheckout(standardsRoot);
  if (mainCheckout) {
    dirs.push(path.resolve(mainCheckout, "..", "ci-workflows"));
  }
  for (const dir of dirs) {
    const candidate = path.join(dir, SCHEMA_REL);
    if (isRegularFile(candidate)) {
      return candidate;
    }
  }
  return "";
}

function registerSiblingSchema(ajv, schemaDir, entry, baseId) {
  const sibling = JSON.parse(readFileSync(path.join(schemaDir, entry), "utf8"));
  if (sibling.$id) {
    ajv.addSchema(sibling);
  } else if (baseId) {
    ajv.addSchema(sibling, new URL(entry, baseId).href);
  }
  for (const alias of [`./${entry}`, entry]) {
    if (!ajv.getSchema(alias)) {
      ajv.addSchema({ ...sibling, $id: alias });
    }
  }
}

function getValidator(schemaPath) {
  if (validatorCache.has(schemaPath)) {
    return validatorCache.get(schemaPath);
  }
  const Ajv2020Module = require("ajv/dist/2020.js");
  const Ajv2020 = Ajv2020Module.default ?? Ajv2020Module;
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
  const schemaDir = path.dirname(schemaPath);
  const schemaBase = path.basename(schemaPath);
  const baseId = typeof schema.$id === "string" && schema.$id.length > 0 ? schema.$id : "";
  for (const entry of readdirSync(schemaDir)) {
    if (entry.endsWith(SCHEMA_FILE_SUFFIX) && entry !== schemaBase) {
      registerSiblingSchema(ajv, schemaDir, entry, baseId);
    }
  }
  const validate = ajv.compile(schema);
  validatorCache.set(schemaPath, validate);
  return validate;
}

function formatAjvError(err) {
  const location = err.instancePath || "/";
  const extra = err.params?.additionalProperty ? ` (${err.params.additionalProperty})` : "";
  return `${location} ${err.message}${extra}`;
}

function validateAutomationFile(repoRoot, relPath, validate) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path.join(repoRoot, relPath), "utf8"));
  } catch (error) {
    return [
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: "invalid-json",
        severity: "error",
        file: relPath,
        message: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
        remediation: REMEDIATION,
      }),
    ];
  }
  if (validate(parsed)) {
    return [];
  }
  return (validate.errors ?? []).map((err) =>
    makeDiagnostic({
      checkId: CHECK_ID,
      rule: err.keyword || "schema-violation",
      severity: "error",
      file: relPath,
      message: formatAjvError(err),
      remediation: REMEDIATION,
    }),
  );
}

export async function runAutomationSchema({ repoRoot, files, env }) {
  const candidates = Array.isArray(files)
    ? files.filter((file) => AUTOMATION_FILES.has(file))
    : [...AUTOMATION_FILES];
  const existing = candidates.filter((relPath) => isRegularFile(path.join(repoRoot, relPath)));
  if (existing.length === 0) {
    return [];
  }

  const schemaPath = resolveAutomationSchemaPath(env);
  if (!schemaPath) {
    return [
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: "schema-unavailable",
        severity: "info",
        message: "Skipped automation-schema: ci-workflows checkout not found locally.",
        remediation:
          "Clone melodic-software/ci-workflows as a sibling or set PREFLIGHT_CI_WORKFLOWS_DIR.",
      }),
    ];
  }

  const validate = getValidator(schemaPath);
  return existing.flatMap((relPath) => validateAutomationFile(repoRoot, relPath, validate));
}
