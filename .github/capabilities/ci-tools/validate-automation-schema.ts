import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { Ajv2020 } from "ajv/dist/2020.js";

import { downloadWithRetry, type FailedDownload, type Wait } from "./download-with-retry.ts";

const CI_WORKFLOWS_MAIN_URL =
  "https://raw.githubusercontent.com/melodic-software/ci-workflows/main/";
const DEFAULT_REMOTE_AUTOMATION_SCHEMA_URL = `${CI_WORKFLOWS_MAIN_URL}schemas/v1/automation.schema.json`;

const FALLBACK_RATCHET_SCHEMA_ID =
  "https://standards.melodic.software/policy-ratchets/ratchet-overrides.schema.json";
const HTTP_NOT_FOUND = 404;
const HTTP_GONE = 410;

export interface AutomationSchemaValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export interface ValidateAutomationDocumentInput {
  readonly automationDoc: unknown;
  readonly remoteSchema: Record<string, unknown>;
  readonly localRatchetSchema: Record<string, unknown>;
  readonly referencedSchemas?: ReadonlyMap<string, Record<string, unknown>>;
}

export interface ValidateRepoAutomationSchemaOptions {
  readonly rootDir?: string;
  readonly automationPath?: string;
  readonly localRatchetSchemaPath?: string;
  readonly ciWorkflowsDir?: string | undefined;
  readonly remoteSchemaUrl?: string;
  readonly remoteSchema?: Record<string, unknown>;
  readonly fetchImpl?: typeof fetch;
  readonly wait?: Wait;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatAjvError(error: {
  readonly instancePath?: string;
  readonly keyword?: string;
  readonly message?: string;
  readonly params?: Record<string, unknown>;
}): string {
  const basePath =
    error.instancePath && error.instancePath.length > 0
      ? `automation.json${error.instancePath
          .split("/")
          .slice(1)
          .map((segment) => `.${segment.replaceAll("~1", "/").replaceAll("~0", "~")}`)
          .join("")}`
      : "automation.json";
  if (
    error.keyword === "additionalProperties" &&
    typeof error.params?.additionalProperty === "string"
  ) {
    return `${basePath}.${error.params.additionalProperty}: additional property is not allowed`;
  }
  if (error.keyword === "propertyNames" && typeof error.params?.propertyName === "string") {
    return `${basePath}.${error.params.propertyName}: ${error.message ?? "invalid property name"}`;
  }
  return `${basePath}: ${error.message ?? "schema validation error"}`;
}

function composeAutomationSchema(
  remoteSchema: Record<string, unknown>,
  localRatchetSchema: Record<string, unknown>,
): {
  readonly composedSchema: Record<string, unknown>;
  readonly ratchetSchema: Record<string, unknown>;
} {
  const composedSchema = structuredClone(remoteSchema);
  composedSchema.$id ??= DEFAULT_REMOTE_AUTOMATION_SCHEMA_URL;
  const rootProps = composedSchema.properties;
  if (!isPlainObject(rootProps) || !isPlainObject(rootProps.checks)) {
    throw new Error("Remote automation schema is missing properties.checks");
  }
  const checksProps = rootProps.checks.properties;
  if (!isPlainObject(checksProps) || !Object.hasOwn(checksProps, "ratchets")) {
    throw new Error("Remote automation schema is missing properties.checks.properties.ratchets");
  }

  const ratchetSchema = structuredClone(localRatchetSchema);
  const ratchetId =
    typeof ratchetSchema.$id === "string" && ratchetSchema.$id.trim().length > 0
      ? ratchetSchema.$id.trim()
      : FALLBACK_RATCHET_SCHEMA_ID;
  ratchetSchema.$id = ratchetId;

  if (composedSchema.$id === ratchetId) {
    throw new Error(`Remote automation schema and ratchet schema share $id '${ratchetId}'`);
  }

  checksProps.ratchets = { $ref: ratchetId };
  return { composedSchema, ratchetSchema };
}

function relativeSchemaUrls(node: unknown, baseUrl: string): string[] {
  if (Array.isArray(node)) {
    return node.flatMap((item) => relativeSchemaUrls(item, baseUrl));
  }
  if (!isPlainObject(node)) {
    return [];
  }
  return Object.entries(node).flatMap(([key, value]) =>
    key === "$ref" && typeof value === "string" && /^\.{1,2}\//u.test(value)
      ? [new URL(value.replace(/#.*$/u, ""), baseUrl).href]
      : relativeSchemaUrls(value, baseUrl),
  );
}

async function loadReferencedSchemas(
  schema: Record<string, unknown>,
  loadSchema: (url: string) => Promise<Record<string, unknown>>,
): Promise<ReadonlyMap<string, Record<string, unknown>>> {
  const schemas = new Map<string, Record<string, unknown>>();
  const pending = relativeSchemaUrls(schema, String(schema.$id));
  for (let url = pending.pop(); url !== undefined; url = pending.pop()) {
    if (!schemas.has(url)) {
      const referenced = await loadSchema(url);
      schemas.set(url, referenced);
      pending.push(...relativeSchemaUrls(referenced, url));
    }
  }
  return schemas;
}

export function validateAutomationDocument(
  input: ValidateAutomationDocumentInput,
): AutomationSchemaValidationResult {
  const { composedSchema, ratchetSchema } = composeAutomationSchema(
    input.remoteSchema,
    input.localRatchetSchema,
  );
  const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: false });
  ajv.addSchema(ratchetSchema);
  for (const [url, schema] of input.referencedSchemas ?? []) {
    ajv.addSchema(schema, url);
  }
  const validate = ajv.compile(composedSchema);
  const valid = validate(input.automationDoc);
  if (valid) {
    return { ok: true, errors: [] };
  }
  const errors = (validate.errors ?? []).map((err) => formatAjvError(err));
  return { ok: false, errors };
}

function downloadError(url: string, { reason, status, attempts, cause }: FailedDownload): Error {
  const isFileMissing = status === HTTP_NOT_FOUND || status === HTTP_GONE;
  const fix = isFileMissing
    ? "correct the $ref or DEFAULT_REMOTE_AUTOMATION_SCHEMA_URL that names this file, or restore the file"
    : `re-run this job later, when ${new URL(url).host} serves this file again`;
  return new Error(
    `Could not download the automation schema ${url}: ${reason}, attempts: ${String(attempts)}. ` +
      `automation.json was not checked, so this is not about its settings. Fix: ${fix}. ` +
      "Not a fix: editing automation.json, or skipping this check.",
    cause === undefined ? undefined : { cause },
  );
}

function parseSchema(source: string, text: string): Record<string, unknown> {
  const invalid = `Automation schema ${source} must be a JSON object. Fix: correct that file in its own repository. Not a fix: editing automation.json, or skipping this check.`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(invalid, { cause: error });
  }
  if (!isPlainObject(parsed)) {
    throw new Error(invalid);
  }
  return parsed;
}

export async function fetchRemoteAutomationSchema(
  url = DEFAULT_REMOTE_AUTOMATION_SCHEMA_URL,
  fetchImpl?: typeof fetch,
  wait?: Wait,
): Promise<Record<string, unknown>> {
  const headers = { Accept: "application/json" };
  const download = await downloadWithRetry(url, { headers, fetchImpl, wait });
  if ("failure" in download) {
    throw downloadError(url, download.failure);
  }
  return parseSchema(url, download.text);
}

function readCheckedOutSchema(ciWorkflowsDir: string, url: string): Record<string, unknown> {
  const file = path.join(ciWorkflowsDir, url.replace(CI_WORKFLOWS_MAIN_URL, ""));
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(
      `The ci-workflows checkout has no automation schema ${file}, so automation.json was not checked. ` +
        "Fix: check out /schemas of melodic-software/ci-workflows at main there; if main no longer has the file, correct the $ref or DEFAULT_REMOTE_AUTOMATION_SCHEMA_URL that names it. " +
        "Not a fix: editing automation.json, or skipping this check.",
      { cause: error },
    );
  }
  return parseSchema(file, text);
}

export async function validateRepoAutomationSchema(
  options: ValidateRepoAutomationSchemaOptions = {},
): Promise<AutomationSchemaValidationResult> {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const automationPath = path.resolve(rootDir, options.automationPath ?? "automation.json");
  const localRatchetSchemaPath = path.resolve(
    rootDir,
    options.localRatchetSchemaPath ?? "components/policy-ratchets/ratchet-overrides.schema.json",
  );

  const automationDoc: unknown = JSON.parse(fs.readFileSync(automationPath, "utf8"));
  const localRatchetRaw: unknown = JSON.parse(fs.readFileSync(localRatchetSchemaPath, "utf8"));
  if (!isPlainObject(localRatchetRaw)) {
    throw new Error(`${localRatchetSchemaPath} must be a JSON object`);
  }

  const { ciWorkflowsDir, remoteSchemaUrl = DEFAULT_REMOTE_AUTOMATION_SCHEMA_URL } = options;
  const loadSchema = async (url: string): Promise<Record<string, unknown>> =>
    ciWorkflowsDir
      ? readCheckedOutSchema(ciWorkflowsDir, url)
      : await fetchRemoteAutomationSchema(url, options.fetchImpl, options.wait);

  const remoteSchema = options.remoteSchema ?? (await loadSchema(remoteSchemaUrl));

  const { composedSchema } = composeAutomationSchema(remoteSchema, localRatchetRaw);
  const referencedSchemas = await loadReferencedSchemas(composedSchema, loadSchema);

  return validateAutomationDocument({
    automationDoc,
    remoteSchema,
    localRatchetSchema: localRatchetRaw,
    referencedSchemas,
  });
}
