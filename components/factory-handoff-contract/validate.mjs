#!/usr/bin/env node

import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const HANDOFF_MARKER = "<!-- factory-handoff:v1 -->";
export const SCHEMA_VERSION = 1;
export const DEFAULT_SCHEMA_PATH = path.join(import.meta.dirname, "schema.json");
export const MAX_HOLD_REASON_LENGTH = 500;

export const ALLOWED_KEYS = Object.freeze(
  new Set([
    "schemaVersion",
    "headSha",
    "specRef",
    "dossierBranch",
    "verifiedCommands",
    "holdReason",
  ]),
);

const HEAD_SHA_RE = /^[0-9a-f]{40}$/u;
const ISSUE_REF_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[1-9][0-9]*$/u;
const RELATIVE_SPEC_PATH_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u;
const DOT_SEGMENT_RE = /(?:^|\/)\.{1,2}(?:\/|$)/u;
const DOSSIER_BRANCH_RE = /^dossier\/pr-[1-9][0-9]*$/u;
const NON_WHITESPACE_RE = /\S/u;

const HELP_TEXT = `Usage: validate.mjs [--file <path> | --markdown <text> | --stdin] [--raw-json] [--expected-head-sha <sha>] [--json]

Validate a <!-- factory-handoff:v1 --> markdown handoff envelope or raw JSON
payload against components/factory-handoff-contract/schema.json.

Exit codes:
  0  Envelope satisfies the v1 contract
  1  One or more contract violations
  2  Invalid arguments or I/O error
`;

export class HandoffContractCliError extends Error {
  constructor(message) {
    super(message);
    this.name = "HandoffContractCliError";
  }
}

function makeError(code, field, message) {
  return { code, field, message };
}

function matchFenceOpen(line) {
  const match = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u.exec(line);
  if (match === null) return null;
  if (match[1][0] === "`" && match[2].includes("`")) return null;
  return {
    char: match[1][0],
    length: match[1].length,
    info: match[2].trim(),
  };
}

function isFenceClose(line, fence) {
  const match = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u.exec(line);
  return (
    match !== null &&
    match[1][0] === fence.char &&
    match[1].length >= fence.length &&
    /^\s*$/u.test(match[2])
  );
}

function findMarkerIndices(lines) {
  const indices = [];
  let fence = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (fence !== null) {
      if (isFenceClose(line, fence)) fence = null;
      continue;
    }
    const opened = matchFenceOpen(line);
    if (opened !== null) {
      fence = opened;
      continue;
    }
    if (line.trim() === HANDOFF_MARKER) {
      indices.push(index);
    }
  }
  return indices;
}

function readFollowingJsonFence(lines, markerIndex) {
  let cursor = markerIndex + 1;
  while (cursor < lines.length && lines[cursor].trim() === "") {
    cursor += 1;
  }
  if (cursor >= lines.length) {
    return {
      ok: false,
      error: makeError(
        "missing-json-fence",
        "envelope",
        `${HANDOFF_MARKER} must be followed by a fenced json block.`,
      ),
    };
  }
  const fence = matchFenceOpen(lines[cursor]);
  const lang = fence?.info.split(/\s+/u)[0]?.toLowerCase() ?? "";
  if (fence === null || lang !== "json") {
    return {
      ok: false,
      error: makeError(
        "missing-json-fence",
        "envelope",
        `${HANDOFF_MARKER} must be immediately followed by a \`\`\`json code fence.`,
      ),
    };
  }

  const bodyLines = [];
  for (let index = cursor + 1; index < lines.length; index += 1) {
    if (isFenceClose(lines[index], fence)) {
      return { ok: true, rawJson: bodyLines.join("\n") };
    }
    bodyLines.push(lines[index]);
  }
  return {
    ok: false,
    error: makeError(
      "unclosed-json-fence",
      "envelope",
      `Unclosed json code fence after ${HANDOFF_MARKER}.`,
    ),
  };
}

export function extractHandoffEnvelope(markdown) {
  if (typeof markdown !== "string") {
    return {
      ok: false,
      rawJson: null,
      envelope: null,
      errors: [makeError("invalid-markdown", "envelope", "Markdown input must be a string.")],
    };
  }

  const lines = markdown.split(/\r?\n/u);
  const markerIndices = findMarkerIndices(lines);

  if (markerIndices.length === 0) {
    return {
      ok: false,
      rawJson: null,
      envelope: null,
      errors: [
        makeError(
          "missing-marker",
          "envelope",
          `Missing ${HANDOFF_MARKER} marker on its own line.`,
        ),
      ],
    };
  }

  if (markerIndices.length > 1) {
    return {
      ok: false,
      rawJson: null,
      envelope: null,
      errors: [
        makeError(
          "duplicate-marker",
          "envelope",
          `Found ${String(markerIndices.length)} ${HANDOFF_MARKER} markers; expected exactly one.`,
        ),
      ],
    };
  }

  const fenced = readFollowingJsonFence(lines, markerIndices[0]);
  if (!fenced.ok) {
    return { ok: false, rawJson: null, envelope: null, errors: [fenced.error] };
  }

  try {
    const envelope = JSON.parse(fenced.rawJson);
    return { ok: true, rawJson: fenced.rawJson, envelope, errors: [] };
  } catch (error) {
    return {
      ok: false,
      rawJson: fenced.rawJson,
      envelope: null,
      errors: [
        makeError(
          "invalid-json",
          "envelope",
          `Invalid JSON inside handoff block: ${error.message}`,
        ),
      ],
    };
  }
}

export function isValidSpecRef(value) {
  if (typeof value !== "string" || value.length === 0) return false;
  if (ISSUE_REF_RE.test(value)) return true;
  return RELATIVE_SPEC_PATH_RE.test(value) && !DOT_SEGMENT_RE.test(value);
}

function validateKeys(envelope, errors) {
  for (const key of ALLOWED_KEYS) {
    if (!Object.hasOwn(envelope, key)) {
      errors.push(makeError("missing-field", key, `Missing required field "${key}".`));
    }
  }
  for (const key of Object.keys(envelope)) {
    if (!ALLOWED_KEYS.has(key)) {
      errors.push(makeError("unknown-field", key, `Unexpected field "${key}" is not allowed.`));
    }
  }
}

function validateHeadSha(headSha, expectedHeadSha, errors) {
  if (typeof headSha !== "string" || !HEAD_SHA_RE.test(headSha)) {
    errors.push(
      makeError("invalid-head-sha", "headSha", "headSha must be a lowercase 40-hex commit SHA."),
    );
    return;
  }
  if (expectedHeadSha !== undefined) {
    if (typeof expectedHeadSha !== "string" || !HEAD_SHA_RE.test(expectedHeadSha)) {
      errors.push(
        makeError(
          "invalid-expected-head-sha",
          "headSha",
          "expectedHeadSha option must be a lowercase 40-hex commit SHA.",
        ),
      );
      return;
    }
    if (headSha !== expectedHeadSha) {
      errors.push(
        makeError(
          "stale-head-sha",
          "headSha",
          `headSha "${headSha}" does not match expected head SHA "${expectedHeadSha}".`,
        ),
      );
    }
  }
}

function validateDossierBranch(dossierBranch, errors) {
  if (dossierBranch === null) return;
  if (typeof dossierBranch !== "string" || !DOSSIER_BRANCH_RE.test(dossierBranch)) {
    errors.push(
      makeError(
        "invalid-dossier-branch",
        "dossierBranch",
        'dossierBranch must be null or match "dossier/pr-<n>" (positive integer).',
      ),
    );
  }
}

function validateVerifiedCommands(verifiedCommands, errors) {
  if (!Array.isArray(verifiedCommands)) {
    errors.push(
      makeError(
        "invalid-verified-commands",
        "verifiedCommands",
        "verifiedCommands must be an array of non-empty command strings.",
      ),
    );
    return;
  }
  for (let index = 0; index < verifiedCommands.length; index += 1) {
    const item = verifiedCommands[index];
    if (typeof item !== "string" || !NON_WHITESPACE_RE.test(item)) {
      errors.push(
        makeError(
          "invalid-verified-command",
          `verifiedCommands[${String(index)}]`,
          `verifiedCommands[${String(index)}] must be a non-empty string.`,
        ),
      );
    }
  }
}

function validateHoldReason(holdReason, errors) {
  if (holdReason === null) return;
  if (
    typeof holdReason !== "string" ||
    !NON_WHITESPACE_RE.test(holdReason) ||
    Array.from(holdReason).length > MAX_HOLD_REASON_LENGTH
  ) {
    errors.push(
      makeError(
        "invalid-hold-reason",
        "holdReason",
        `holdReason must be null or a non-empty string of at most ${String(MAX_HOLD_REASON_LENGTH)} Unicode characters.`,
      ),
    );
  }
}

export function validateHandoffEnvelope(envelope, options = {}) {
  if (envelope === null || typeof envelope !== "object" || Array.isArray(envelope)) {
    return {
      ok: false,
      errors: [makeError("invalid-type", "envelope", "Handoff envelope must be a JSON object.")],
    };
  }

  const errors = [];
  validateKeys(envelope, errors);

  if (Object.hasOwn(envelope, "schemaVersion") && envelope.schemaVersion !== SCHEMA_VERSION) {
    errors.push(
      makeError(
        "unsupported-schema-version",
        "schemaVersion",
        `schemaVersion must equal ${String(SCHEMA_VERSION)} (fail closed on unknown versions).`,
      ),
    );
  }

  if (Object.hasOwn(envelope, "headSha")) {
    validateHeadSha(envelope.headSha, options.expectedHeadSha, errors);
  }

  if (Object.hasOwn(envelope, "specRef") && !isValidSpecRef(envelope.specRef)) {
    errors.push(
      makeError(
        "invalid-spec-ref",
        "specRef",
        "specRef must be an owner/repo#N issue reference or a safe repository-relative path.",
      ),
    );
  }

  if (Object.hasOwn(envelope, "dossierBranch")) {
    validateDossierBranch(envelope.dossierBranch, errors);
  }

  if (Object.hasOwn(envelope, "verifiedCommands")) {
    validateVerifiedCommands(envelope.verifiedCommands, errors);
  }

  if (Object.hasOwn(envelope, "holdReason")) {
    validateHoldReason(envelope.holdReason, errors);
  }

  return { ok: errors.length === 0, errors };
}

export function parseAndValidateHandoffMarkdown(markdown, options = {}) {
  const extracted = extractHandoffEnvelope(markdown);
  if (!extracted.ok) {
    return { ok: false, envelope: null, errors: extracted.errors };
  }
  const validated = validateHandoffEnvelope(extracted.envelope, options);
  return {
    ok: validated.ok,
    envelope: extracted.envelope,
    errors: validated.errors,
  };
}

export function parseCliArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        file: { type: "string" },
        markdown: { type: "string" },
        stdin: { type: "boolean", default: false },
        "raw-json": { type: "boolean", default: false },
        "expected-head-sha": { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", default: false },
      },
      strict: true,
    });
  } catch (error) {
    throw new HandoffContractCliError(error.message);
  }

  const { values } = parsed;
  if (values.help) {
    return { help: true };
  }

  const sources = [values.file !== undefined, values.markdown !== undefined, values.stdin].filter(
    Boolean,
  ).length;
  if (sources !== 1) {
    throw new HandoffContractCliError(
      "Specify exactly one input source: --file <path>, --markdown <text>, or --stdin.",
    );
  }

  return {
    help: false,
    file: values.file,
    markdown: values.markdown,
    stdin: values.stdin,
    rawJson: values["raw-json"],
    expectedHeadSha: values["expected-head-sha"],
    json: values.json,
  };
}

function readInputText(options) {
  if (options.markdown !== undefined) return options.markdown;
  if (options.stdin) return readFileSync(0, "utf8");
  try {
    return readFileSync(options.file, "utf8");
  } catch (error) {
    throw new HandoffContractCliError(`Unable to read ${options.file}: ${error.message}`);
  }
}

function evaluateInput(text, options) {
  const validationOptions =
    options.expectedHeadSha === undefined ? {} : { expectedHeadSha: options.expectedHeadSha };

  if (options.rawJson) {
    try {
      const envelope = JSON.parse(text);
      const validated = validateHandoffEnvelope(envelope, validationOptions);
      return { ok: validated.ok, envelope, errors: validated.errors };
    } catch (error) {
      return {
        ok: false,
        envelope: null,
        errors: [makeError("invalid-json", "envelope", `Invalid JSON input: ${error.message}`)],
      };
    }
  }
  return parseAndValidateHandoffMarkdown(text, validationOptions);
}

function main(argv = process.argv.slice(2)) {
  try {
    const options = parseCliArgs(argv);
    if (options.help) {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    const text = readInputText(options);
    const result = evaluateInput(text, options);

    if (options.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else if (result.ok) {
      process.stdout.write(
        `factory-handoff-contract: ok (headSha=${result.envelope.headSha}, specRef=${result.envelope.specRef}).\n`,
      );
    } else {
      for (const item of result.errors) {
        process.stderr.write(`${item.field}: ${item.code}: ${item.message}\n`);
      }
    }
    return result.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`factory-handoff-contract: ${error.message}\n`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
