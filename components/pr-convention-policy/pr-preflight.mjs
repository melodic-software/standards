#!/usr/bin/env node

import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  ConfigurationError,
  parseUniqueJson,
  stripRenderedHtmlComments,
  validatePolicy,
  validatePullRequest,
} from "./pr-convention-policy.mjs";

export const DEFAULT_POLICY_PATH = path.join(import.meta.dirname, "policy.json");

export function loadPrPolicy(policyPath = DEFAULT_POLICY_PATH) {
  let source;
  try {
    source = readFileSync(policyPath, "utf8");
  } catch (error) {
    throw new ConfigurationError(`Unable to read policy at ${policyPath}: ${error.message}`);
  }
  const parsed = parseUniqueJson(source, policyPath);
  if (path.resolve(policyPath) === path.resolve(DEFAULT_POLICY_PATH)) {
    return parsed;
  }
  return validatePolicy(parsed, policyPath);
}

const HELP_TEXT = `Usage: pr-preflight.mjs --title <title> [--body <body> | --body-file <path> | --stdin] [--policy <path>] [--json]

Fast (<100ms) local pull-request contract preflight backed directly by
components/pr-convention-policy/policy.json and pr-convention-policy.mjs.

Exit codes:
  0  Pull request title and body satisfy the contract
  1  One or more contract findings
  2  Invalid arguments or configuration error
`;

function escapeRegExp(value) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildClosingMatcher(keywords) {
  const alternatives = keywords.map((keyword) => {
    const lower = keyword.toLowerCase();
    if (lower.endsWith("es")) {
      const stem = lower.slice(0, -2);
      if (/(?:x|ch|sh|ss|zz)$/u.test(stem)) {
        return `${escapeRegExp(stem)}(?:e[sd])?`;
      }
      return `${escapeRegExp(stem)}e[sd]?`;
    }
    if (lower.endsWith("s")) return `${escapeRegExp(lower.slice(0, -1))}[sd]?`;
    return `${escapeRegExp(lower)}(?:e[sd]?|s)?`;
  });
  return new RegExp(
    `\\b(?:${alternatives.join("|")})\\s*:?\\s*(?:[\\w.-]+\\/[\\w.-]+)?#\\d+\\b`,
    "giu",
  );
}

function findNegationTrigger(words, { triggerWords, triggerSuffixes, affirmative }) {
  for (let i = 0; i < words.length; i += 1) {
    const lower = words[i].toLowerCase();
    const pair = i + 1 < words.length ? `${lower} ${words[i + 1].toLowerCase()}` : "";
    if (pair && affirmative.includes(pair)) {
      i += 1;
      continue;
    }
    if (triggerWords.has(lower) || triggerSuffixes.some((suffix) => lower.endsWith(suffix))) {
      return words[i];
    }
  }
  return null;
}

function scanLineForNegatedClosers(line, matcher, config) {
  const findings = [];
  matcher.lastIndex = 0;
  let match = matcher.exec(line);
  while (match !== null) {
    const before = line.slice(0, match.index).replaceAll("\u2019", "'");
    const clause = before.split(/[.!?;,]/u).at(-1) ?? "";
    const words = (clause.match(/[A-Za-z][A-Za-z']*/gu) ?? []).slice(-config.wordWindow);
    const trigger = findNegationTrigger(words, config);
    if (trigger !== null) {
      findings.push({
        rule: "negated-closing-keyword",
        field: "body",
        message: `Negated closing reference "${match[0]}" (trigger "${trigger}"); use a non-closing marker (Refs: #N) instead.`,
      });
    }
    match = matcher.exec(line);
  }
  return findings;
}

function findNegatedCloserFindings(body, policy) {
  const negated = policy.body?.negatedClosers;
  if (!negated) return [];
  const config = {
    triggerWords: new Set((negated.triggerWords ?? []).map((w) => w.toLowerCase())),
    triggerSuffixes: (negated.triggerSuffixes ?? []).map((s) => s.toLowerCase()),
    affirmative: (negated.affirmativePhrases ?? []).map((p) => p.toLowerCase()),
    wordWindow: Number(negated.wordWindow ?? 5),
  };
  const rendered = stripRenderedHtmlComments(body ?? "");
  const matcher = buildClosingMatcher(policy.body.closingKeywords);
  return rendered
    .split(/\r?\n/u)
    .flatMap((line) => scanLineForNegatedClosers(line, matcher, config));
}

export function runPrPreflight({ title, body = "", policy }) {
  const baseFindings = validatePullRequest({ title, body }, policy);
  const negatedFindings = findNegatedCloserFindings(body, policy);
  return [...baseFindings, ...negatedFindings].sort((left, right) =>
    [left.field, left.rule, left.message]
      .join("\0")
      .localeCompare([right.field, right.rule, right.message].join("\0")),
  );
}

export function parsePreflightArgs(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        body: { type: "string" },
        "body-file": { type: "string" },
        help: { default: false, short: "h", type: "boolean" },
        json: { default: false, type: "boolean" },
        policy: { default: DEFAULT_POLICY_PATH, type: "string" },
        stdin: { default: false, type: "boolean" },
        title: { type: "string" },
        "title-file": { type: "string" },
      },
      strict: true,
    });
    if (values.help) {
      return { help: true };
    }
    const bodySources = [
      values.body !== undefined,
      values["body-file"] !== undefined,
      values.stdin,
    ].filter(Boolean).length;
    if (bodySources > 1) {
      throw new ConfigurationError("Pass at most one of --body, --body-file, or --stdin.");
    }
    if (values.title !== undefined && values["title-file"] !== undefined) {
      throw new ConfigurationError("Pass at most one of --title or --title-file.");
    }
    const title =
      values["title-file"] === undefined
        ? values.title
        : readFileSync(values["title-file"], "utf8").trim();
    if (title === undefined) {
      throw new ConfigurationError("--title or --title-file is required.");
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
      title,
      body,
      policyPath: values.policy,
      json: values.json,
    };
  } catch (error) {
    if (error instanceof ConfigurationError) throw error;
    throw new ConfigurationError(error.message);
  }
}

export async function main(
  argv = process.argv.slice(2),
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  let options;
  try {
    options = parsePreflightArgs(argv);
    if (options.help) {
      io.stdout.write(HELP_TEXT);
      return 0;
    }
    const policy = loadPrPolicy(options.policyPath);
    const findings = runPrPreflight({ title: options.title, body: options.body, policy });
    if (options.json) {
      io.stdout.write(`${JSON.stringify({ ok: findings.length === 0, findings }, null, 2)}\n`);
    } else if (findings.length === 0) {
      io.stdout.write("pr-preflight: ok (0 findings)\n");
    } else {
      for (const item of findings) {
        io.stderr.write(`pr-preflight: [${item.rule}] ${item.field}: ${item.message}\n`);
      }
    }
    return findings.length === 0 ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options?.json) {
      io.stdout.write(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    } else {
      io.stderr.write(`pr-preflight: error: ${message}\n`);
    }
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main();
}
