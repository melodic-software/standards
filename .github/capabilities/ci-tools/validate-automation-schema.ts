import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { Ajv2020 } from "ajv/dist/2020.js";

const DEFAULT_REMOTE_AUTOMATION_SCHEMA_URL =
  "https://raw.githubusercontent.com/melodic-software/ci-workflows/main/schemas/v1/automation.schema.json";

const FALLBACK_RATCHET_SCHEMA_ID =
  "https://standards.melodic.software/policy-ratchets/ratchet-overrides.schema.json";
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;
const RATE_LIMIT_DELAY_MS = 20_000;
const MAX_TOTAL_WAIT_MS = 60_000;
const HTTP_NOT_FOUND = 404;
const HTTP_REQUEST_TIMEOUT = 408;
const HTTP_GONE = 410;
const HTTP_TOO_MANY_REQUESTS = 429;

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

type Wait = (ms: number) => Promise<void>;

export interface ValidateRepoAutomationSchemaOptions {
  readonly rootDir?: string;
  readonly automationPath?: string;
  readonly localRatchetSchemaPath?: string;
  readonly remoteSchemaUrl?: string;
  readonly remoteSchema?: Record<string, unknown>;
  readonly fetchImpl?: typeof fetch;
  readonly wait?: Wait;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

interface FailedDownload {
  readonly reason: string;
  readonly retryable: boolean;
  readonly fileMissing: boolean;
  readonly minimumDelayMs: number;
  readonly cause?: unknown;
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (header === null) {
    return undefined;
  }
  if (/^\d+$/u.test(header)) {
    return Number(header) * 1000;
  }
  const date = header.endsWith(" GMT") ? Date.parse(header) : Number.NaN;
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function describeRefusal(response: Response): FailedDownload {
  const { status } = response;
  const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
  const asked =
    retryAfterMs === undefined ? "" : ` (retry after ${String(Math.ceil(retryAfterMs / 1000))} s)`;
  return {
    reason: `HTTP ${String(status)}${asked}`,
    retryable:
      status >= 500 || status === HTTP_REQUEST_TIMEOUT || status === HTTP_TOO_MANY_REQUESTS,
    fileMissing: status === HTTP_NOT_FOUND || status === HTTP_GONE,
    minimumDelayMs: retryAfterMs ?? (status === HTTP_TOO_MANY_REQUESTS ? RATE_LIMIT_DELAY_MS : 0),
  };
}

async function downloadText(
  url: string,
  fetchImpl: typeof fetch,
): Promise<{ readonly text: string } | { readonly failure: FailedDownload }> {
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
    });
    return response.ok ? { text: await response.text() } : { failure: describeRefusal(response) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      failure: { reason, retryable: true, fileMissing: false, minimumDelayMs: 0, cause: error },
    };
  }
}

function downloadError(url: string, failure: FailedDownload, attempts: number): Error {
  const fix = failure.fileMissing
    ? "correct the $ref or DEFAULT_REMOTE_AUTOMATION_SCHEMA_URL that names this file, or restore the file"
    : `re-run this job later, when ${new URL(url).host} serves this file again`;
  return new Error(
    `Could not download the automation schema ${url}: ${failure.reason}, attempts: ${String(attempts)}. ` +
      `automation.json was not checked, so this is not about its settings. Fix: ${fix}. ` +
      "Not a fix: editing automation.json, or skipping this check.",
    failure.cause === undefined ? undefined : { cause: failure.cause },
  );
}

function parseRemoteSchema(url: string, text: string): Record<string, unknown> {
  const invalid = `Remote automation schema ${url} must be a JSON object. Fix: correct that file in its own repository. Not a fix: editing automation.json, or skipping this check.`;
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
  fetchImpl: typeof fetch = fetch,
  wait: Wait = sleep,
): Promise<Record<string, unknown>> {
  let waitedMs = 0;
  for (let attempt = 1; ; attempt += 1) {
    const download = await downloadText(url, fetchImpl);
    if ("text" in download) {
      return parseRemoteSchema(url, download.text);
    }
    const { failure } = download;
    const delayMs = Math.max(RETRY_DELAY_MS * attempt, failure.minimumDelayMs);
    if (!failure.retryable || attempt >= MAX_ATTEMPTS || waitedMs + delayMs > MAX_TOTAL_WAIT_MS) {
      throw downloadError(url, failure, attempt);
    }
    await wait(delayMs);
    waitedMs += delayMs;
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
    (await fetchRemoteAutomationSchema(options.remoteSchemaUrl, options.fetchImpl, options.wait));

  const { composedSchema } = composeAutomationSchema(remoteSchema, localRatchetRaw);
  const referencedSchemas = await fetchReferencedSchemas(composedSchema, (url) =>
    fetchRemoteAutomationSchema(url, options.fetchImpl, options.wait),
  );

  return validateAutomationDocument({
    automationDoc,
    remoteSchema,
    localRatchetSchema: localRatchetRaw,
    referencedSchemas,
  });
}
