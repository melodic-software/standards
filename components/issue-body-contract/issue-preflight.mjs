#!/usr/bin/env node

import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { stripRenderedHtmlComments } from "../pr-convention-policy/pr-convention-policy.mjs";

export const DEFAULT_CONTRACT_PATH = path.join(import.meta.dirname, "contract.json");

const HELP_TEXT = `Usage: issue-preflight.mjs --type <type> [--title <title>] [--body <body> | --body-file <path> | --stdin] [--contract <path>] [--json]

Fast (<100ms) local issue-body contract preflight backed directly by
components/issue-body-contract/contract.json.

Exit codes:
  0  Issue satisfies the contract for --type
  1  One or more contract findings
  2  Invalid arguments, unknown type, or configuration error
`;

export class IssuePreflightConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "IssuePreflightConfigError";
  }
}

export function loadIssueContract(contractPath = DEFAULT_CONTRACT_PATH) {
  let raw;
  try {
    raw = readFileSync(contractPath, "utf8");
  } catch (error) {
    throw new IssuePreflightConfigError(
      `Unable to read issue contract at ${contractPath}: ${error.message}`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new IssuePreflightConfigError(
      `Invalid JSON in issue contract at ${contractPath}: ${error.message}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || !parsed.types || typeof parsed.types !== "object") {
    throw new IssuePreflightConfigError(
      `Issue contract at ${contractPath} is missing a "types" map.`,
    );
  }
  return parsed;
}

function extractIssueSection(renderedBody, heading, headingLevels = [2, 3]) {
  const levels = new Set(headingLevels);
  const lines = renderedBody.split(/\r?\n/u);
  const target = heading.trim().toLowerCase();
  const start = lines.findIndex((line) => {
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/u.exec(line.trim());
    return (
      match !== null && levels.has(match[1].length) && match[2].trim().toLowerCase() === target
    );
  });
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const maxHeading = Math.max(...headingLevels, 2);
  const boundaryRe = new RegExp(`^#{1,${String(maxHeading)}}\\s+\\S`, "u");
  const end = rest.findIndex((line) => boundaryRe.test(line.trim()));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
}

function isBlankOrNoResponse(content, emptyAnswer = "_No response_") {
  const trimmed = content.trim();
  return (
    trimmed.length === 0 ||
    trimmed.toLowerCase() === String(emptyAnswer).trim().toLowerCase() ||
    /^_?no response_?$/iu.test(trimmed)
  );
}

function validateField({ field, type, rendered, headingLevels, emptyAnswer }) {
  const content = extractIssueSection(rendered, field.heading, headingLevels);
  if (content === null) {
    return field.required
      ? {
          rule: "section-missing",
          field: field.id,
          message: `Missing required "## ${field.heading}" section for issue type "${type}".`,
        }
      : null;
  }
  if (isBlankOrNoResponse(content, emptyAnswer)) {
    return field.required
      ? {
          rule: "section-empty",
          field: field.id,
          message: `Required "## ${field.heading}" section is empty for issue type "${type}".`,
        }
      : null;
  }
  if (field.kind === "dropdown" && Array.isArray(field.options)) {
    const normalized = content.trim();
    if (!field.options.includes(normalized)) {
      return {
        rule: "dropdown-invalid-option",
        field: field.id,
        message: `"## ${field.heading}" value "${normalized}" is not one of: ${field.options.join(", ")}.`,
      };
    }
  }
  return null;
}

export function validateIssueBody({ type, title, body = "" }, contract) {
  const typeSpec = contract.types[type];
  if (!typeSpec) {
    const validTypes = Object.keys(contract.types)
      .sort((left, right) => left.localeCompare(right))
      .join(", ");
    throw new IssuePreflightConfigError(
      `Unknown issue type "${type}"; expected one of: ${validTypes}.`,
    );
  }

  const findings = [];
  if (title !== undefined && title.trim().length === 0) {
    findings.push({
      rule: "title-empty",
      field: "title",
      message: "Issue title must not be empty.",
    });
  }

  const rendered = stripRenderedHtmlComments(body ?? "");
  const headingLevels = Array.isArray(contract.headingLevels) ? contract.headingLevels : [2, 3];
  const emptyAnswer = contract.emptyAnswer ?? "_No response_";
  for (const field of typeSpec.fields ?? []) {
    const issueFinding = validateField({ field, type, rendered, headingLevels, emptyAnswer });
    if (issueFinding !== null) findings.push(issueFinding);
  }

  return findings;
}

export function parseIssuePreflightArgs(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        body: { type: "string" },
        "body-file": { type: "string" },
        contract: { default: DEFAULT_CONTRACT_PATH, type: "string" },
        help: { default: false, short: "h", type: "boolean" },
        json: { default: false, type: "boolean" },
        stdin: { default: false, type: "boolean" },
        title: { type: "string" },
        type: { type: "string" },
      },
      strict: true,
    });
    if (values.help) {
      return { help: true };
    }
    if (!values.type) {
      throw new IssuePreflightConfigError("--type is required.");
    }
    const bodySources = [
      values.body !== undefined,
      values["body-file"] !== undefined,
      values.stdin,
    ].filter(Boolean).length;
    if (bodySources > 1) {
      throw new IssuePreflightConfigError("Pass at most one of --body, --body-file, or --stdin.");
    }
    let body = "";
    if (values.body !== undefined) {
      body = values.body;
    } else if (values["body-file"] !== undefined) {
      body = readFileSync(values["body-file"], "utf8");
    } else if (values.stdin) {
      body = readFileSync(0, "utf8");
    }
    return {
      help: false,
      type: values.type,
      title: values.title,
      body,
      contractPath: values.contract,
      json: values.json,
    };
  } catch (error) {
    if (error instanceof IssuePreflightConfigError) throw error;
    throw new IssuePreflightConfigError(error.message);
  }
}

export function main(
  argv = process.argv.slice(2),
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  let options;
  try {
    options = parseIssuePreflightArgs(argv);
    if (options.help) {
      io.stdout.write(HELP_TEXT);
      return 0;
    }
    const contract = loadIssueContract(options.contractPath);
    const findings = validateIssueBody(
      { type: options.type, title: options.title, body: options.body },
      contract,
    );
    if (options.json) {
      io.stdout.write(
        `${JSON.stringify({ ok: findings.length === 0, type: options.type, findings }, null, 2)}\n`,
      );
    } else if (findings.length === 0) {
      io.stdout.write(`issue-preflight: ok (${options.type}, 0 findings)\n`);
    } else {
      for (const item of findings) {
        io.stderr.write(`issue-preflight: [${item.rule}] ${item.field}: ${item.message}\n`);
      }
    }
    return findings.length === 0 ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options?.json) {
      io.stdout.write(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    } else {
      io.stderr.write(`issue-preflight: error: ${message}\n`);
    }
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
