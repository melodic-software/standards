import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { Ajv2020 } from "ajv/dist/2020.js";

const DEFAULT_REMOTE_AUTOMATION_SCHEMA_URL =
  "https://raw.githubusercontent.com/melodic-software/ci-workflows/main/schemas/v1/automation.schema.json";

const FALLBACK_RATCHET_SCHEMA_ID =
  "https://standards.melodic.software/policy-ratchets/ratchet-overrides.schema.json";
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 500;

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
  readonly remoteSchemaUrl?: string;
  readonly remoteSchema?: Record<string, unknown>;
  readonly fetchImpl?: typeof fetch;
  readonly retryDelayMs?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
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

async function fetchReferencedSchemas(
  schema: Record<string, unknown>,
  fetchSchema: (url: string) => Promise<Record<string, unknown>>,
): Promise<ReadonlyMap<string, Record<string, unknown>>> {
  const schemas = new Map<string, Record<string, unknown>>();
  const pending = relativeSchemaUrls(schema, String(schema.$id));
  for (let url = pending.pop(); url !== undefined; url = pending.pop()) {
    if (!schemas.has(url)) {
      const referenced = await fetchSchema(url);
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

class NonRetryableSchemaError extends Error {}

async function fetchSchemaOnce(
  url: string,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    const message = `Failed to fetch remote automation schema from ${url}: HTTP ${String(response.status)}`;
    if (response.status >= 400 && response.status < 500) {
      throw new NonRetryableSchemaError(message);
    }
    throw new Error(message);
  }
  const parsed: unknown = await response.json();
  if (!isPlainObject(parsed)) {
    throw new NonRetryableSchemaError(`Remote automation schema from ${url} must be a JSON object`);
  }
  return parsed;
}

export async function fetchRemoteAutomationSchema(
  url = DEFAULT_REMOTE_AUTOMATION_SCHEMA_URL,
  fetchImpl: typeof fetch = fetch,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
): Promise<Record<string, unknown>> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetchSchemaOnce(url, fetchImpl);
    } catch (error) {
      if (error instanceof NonRetryableSchemaError || attempt >= DEFAULT_MAX_ATTEMPTS) {
        throw error;
      }
      await sleep(retryDelayMs * attempt);
    }
  }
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

  const remoteSchema =
    options.remoteSchema ??
    (await fetchRemoteAutomationSchema(
      options.remoteSchemaUrl,
      options.fetchImpl,
      options.retryDelayMs,
    ));

  const { composedSchema } = composeAutomationSchema(remoteSchema, localRatchetRaw);
  const referencedSchemas = await fetchReferencedSchemas(composedSchema, (url) =>
    fetchRemoteAutomationSchema(url, options.fetchImpl, options.retryDelayMs),
  );

  return validateAutomationDocument({
    automationDoc,
    remoteSchema,
    localRatchetSchema: localRatchetRaw,
    referencedSchemas,
  });
}
