import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import {
  CI_WORKFLOWS_REMEDIATION,
  findInCiWorkflows,
  isRegularFile,
} from "./ci-workflows-checkout.mjs";
import { makeDiagnostic, makeNotCheckedDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "automation-schema";
const AUTOMATION_FILES = new Set(["automation.json", ".github/automation.json"]);
const SCHEMA_REL = "schemas/v1/automation.schema.json";
const SCHEMA_FILE_SUFFIX = ".schema.json";
const REMEDIATION =
  "Align automation.json with melodic-software/ci-workflows schemas/v1/automation.schema.json.";

const require = createRequire(import.meta.url);
const validatorCache = new Map();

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

  const schemaPath = findInCiWorkflows(SCHEMA_REL, env);
  if (!schemaPath) {
    return [
      makeNotCheckedDiagnostic({
        checkId: CHECK_ID,
        rule: "schema-unavailable",
        message: "Skipped automation-schema: ci-workflows checkout not found locally.",
        remediation: CI_WORKFLOWS_REMEDIATION,
      }),
    ];
  }

  const validate = getValidator(schemaPath);
  return existing.flatMap((relPath) => validateAutomationFile(repoRoot, relPath, validate));
}
