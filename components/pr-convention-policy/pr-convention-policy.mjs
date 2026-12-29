#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export class ConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigurationError";
  }
}

function jsonPointerLocation(location, instancePath) {
  return `${location}${instancePath
    .split("/")
    .slice(1)
    .map((segment) => `.${segment.replaceAll("~1", "/").replaceAll("~0", "~")}`)
    .join("")}`;
}

const JSON_TOKEN_RE =
  /"(?:\\.|[^"\\])*"|[{}[\]:,]|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/gu;

function processObjectToken(top, token, nextToken, location) {
  if (token === ",") {
    top.expectKey = true;
    return;
  }
  if (token === ":") {
    top.expectKey = false;
    return;
  }
  if (top.expectKey && token.startsWith('"') && nextToken === ":") {
    const key = JSON.parse(token);
    if (top.keys.has(key)) {
      throw new ConfigurationError(`${location} has duplicate object member "${key}"`);
    }
    top.keys.add(key);
    top.expectKey = false;
  }
}

function assertNoDuplicateObjectKeys(source, location) {
  const tokens = source.match(JSON_TOKEN_RE) ?? [];
  const stack = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === "{") {
      stack.push({ kind: "object", keys: new Set(), expectKey: true });
    } else if (token === "[") {
      stack.push({ kind: "array" });
    } else if (token === "}" || token === "]") {
      stack.pop();
    } else {
      const top = stack.at(-1);
      if (top?.kind === "object") {
        processObjectToken(top, token, tokens[index + 1], location);
      }
    }
  }
}

export function parseUniqueJson(source, location) {
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new ConfigurationError(`${location} is not valid JSON: ${error.message}`);
  }
  assertNoDuplicateObjectKeys(source, location);
  return parsed;
}

const MODULE_DIRECTORY = import.meta.dirname;
const DEFAULT_POLICY_PATH = path.join(MODULE_DIRECTORY, "policy.json");
const POLICY_SCHEMA_PATH = path.join(MODULE_DIRECTORY, "policy.schema.json");
const require = createRequire(import.meta.url);
let cachedSchemaValidator;

function getSchemaValidator() {
  if (cachedSchemaValidator !== undefined) {
    return cachedSchemaValidator;
  }
  let Ajv2020;
  try {
    const loaded = require("ajv/dist/2020.js");
    Ajv2020 = loaded.default ?? loaded;
  } catch (error) {
    throw new ConfigurationError(
      `custom policy schema validation requires ajv to be installed: ${error.message}`,
    );
  }
  const policySchema = parseUniqueJson(
    readFileSync(POLICY_SCHEMA_PATH, "utf8"),
    `pr convention policy schema at ${POLICY_SCHEMA_PATH}`,
  );
  const ajv = new Ajv2020({
    allErrors: false,
    strict: true,
    validateFormats: false,
  });
  cachedSchemaValidator = ajv.compile(policySchema);
  return cachedSchemaValidator;
}

function finding(rule, field, message) {
  return { rule, field, message };
}

export function validatePolicy(value, location = "policy") {
  const validatePolicyStructure = getSchemaValidator();
  if (validatePolicyStructure(value)) {
    return value;
  }
  const [error] = validatePolicyStructure.errors;
  let errorLocation = jsonPointerLocation(location, error.instancePath);
  if (error.keyword === "additionalProperties") {
    errorLocation += `.${error.params.additionalProperty}`;
  }
  throw new ConfigurationError(`${errorLocation} ${error.message}`);
}

function validateBundledPolicyFast(value, location) {
  if (
    value === null ||
    typeof value !== "object" ||
    value.schemaVersion !== 2 ||
    !Array.isArray(value.title?.allowedTypes) ||
    !Array.isArray(value.body?.requiredSections) ||
    !Array.isArray(value.body?.closingKeywords) ||
    !Array.isArray(value.body?.noIssueMarkers)
  ) {
    throw new ConfigurationError(`${location} does not match expected bundled policy structure`);
  }
  return value;
}

export function escapeRegExp(value) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const DEFAULT_ISSUE_REF_SOURCE = "(?:[\\w.-]+\\/[\\w.-]+)?#\\d+";
const CLAUSE_BOUNDARY_RE = /[.!?;,]/u;
const CLAUSE_WORD_RE = /[A-Za-z][A-Za-z']*/gu;

export function buildTitlePattern(policy) {
  if (typeof policy.title.customPattern === "string" && policy.title.customPattern.length > 0) {
    return new RegExp(policy.title.customPattern, "u");
  }
  const types = policy.title.allowedTypes.map(escapeRegExp);
  const scope = policy.title.requireScope ? "\\([^)]+\\)" : "(?:\\([^)]+\\))?";
  return new RegExp(`^(?:(?:${types.join("|")})${scope}!?: +\\S.*|Revert "[^\\s"].*)$`, "u");
}

export function validateTitle(title, policy) {
  if (policy.title.mode === "off") {
    return [];
  }
  const trimmed = title.trim();
  if (trimmed.length === 0) {
    return [finding("title-empty", "title", "PR title must not be empty.")];
  }
  if (buildTitlePattern(policy).test(trimmed)) {
    return [];
  }
  if (typeof policy.title.customPattern === "string" && policy.title.customPattern.length > 0) {
    return [
      finding(
        "title-not-conventional",
        "title",
        `PR title must match repository title pattern: ${policy.title.customPattern}.`,
      ),
    ];
  }
  const allowed = policy.title.allowedTypes.join(", ");
  return [
    finding(
      "title-not-conventional",
      "title",
      `PR title must follow Conventional Commits with an allowed type (${allowed}) or Revert "...".`,
    ),
  ];
}

function hasClosingTickRun(lines, startLine, startColumn, ticks) {
  for (let lineIndex = startLine; lineIndex < lines.length; lineIndex += 1) {
    const candidate = lines[lineIndex];
    if (lineIndex > startLine && candidate.trim() === "") return false;
    const runs = candidate.slice(lineIndex === startLine ? startColumn : 0).match(/`+/g) ?? [];
    if (runs.some((run) => run.length === ticks)) return true;
  }
  return false;
}

function isBlockCodeLine(line, state) {
  const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  const [, run, info] = marker ?? ["", "", ""];
  if (state.fence !== null) {
    const closesFence =
      marker !== null &&
      run[0] === state.fence.char &&
      run.length >= state.fence.length &&
      /^\s*$/.test(info);
    if (closesFence) state.fence = null;
    return true;
  }
  if (marker !== null && !(run[0] === "`" && info.includes("`"))) {
    state.fence = { char: run[0], length: run.length };
    return true;
  }
  return /^(?: {4}|\t)/.test(line);
}

function readTickRun(lines, lineIndex, index, state) {
  const line = lines[lineIndex];
  const [run] = line.slice(index).match(/^`+/);
  const end = index + run.length;
  const wasInline = state.inlineTicks !== null;
  if (!wasInline && hasClosingTickRun(lines, lineIndex, end, run.length)) {
    state.inlineTicks = run.length;
  } else if (state.inlineTicks === run.length) {
    state.inlineTicks = null;
  }
  return { end, rendered: !wasInline && state.inlineTicks === null ? run : "" };
}

function renderLine(lines, lineIndex, state) {
  const line = lines[lineIndex];
  let rendered = "";
  let index = 0;
  while (index < line.length) {
    if (state.commentOpen) {
      const close = line.indexOf("-->", index);
      if (close === -1) break;
      state.commentOpen = false;
      index = close + 3;
    } else if (line[index] === "`") {
      const tickRun = readTickRun(lines, lineIndex, index, state);
      rendered += tickRun.rendered;
      index = tickRun.end;
    } else if (state.inlineTicks !== null) {
      index += 1;
    } else if (line.startsWith("<!--", index)) {
      state.commentOpen = true;
      index += 4;
    } else {
      rendered += line[index];
      index += 1;
    }
  }
  return rendered;
}

export function stripRenderedHtmlComments(text) {
  const lines = text.split(/\r?\n/);
  const state = { commentOpen: false, fence: null, inlineTicks: null };
  return lines
    .map((line, lineIndex) => {
      const canStartBlock = !state.commentOpen && state.inlineTicks === null;
      return canStartBlock && isBlockCodeLine(line, state)
        ? ""
        : renderLine(lines, lineIndex, state);
    })
    .join("\n");
}

function extractSection(text, heading) {
  const headingRe = new RegExp(`^##\\s+${escapeRegExp(heading)}$`, "iu");
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => headingRe.test(line.trim()));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2}\s+\S/u.test(line.trim()));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
}

function buildNoIssuePattern(markers) {
  return new RegExp(`\\b(?:${markers.map(escapeRegExp).join("|")})\\b`, "iu");
}

function resolveIssueRefSource(policy) {
  const custom = policy?.body?.issueRefPattern;
  return typeof custom === "string" && custom.length > 0 ? custom : DEFAULT_ISSUE_REF_SOURCE;
}

export function buildClosingKeywordPattern(
  keywords,
  flags = "iu",
  issueRefSource = DEFAULT_ISSUE_REF_SOURCE,
) {
  const alternatives = keywords.map((keyword) => {
    const lower = keyword.toLowerCase();
    if (lower.endsWith("es")) {
      const stem = lower.slice(0, -2);
      const ending = /(?:x|ch|sh|ss|zz)$/u.test(stem) ? "(?:e[sd])?" : "e[sd]?";
      return `${escapeRegExp(stem)}${ending}`;
    }
    if (lower.endsWith("s")) {
      return `${escapeRegExp(lower.slice(0, -1))}[sd]?`;
    }
    return `${escapeRegExp(lower)}(?:e[sd]?|s)?`;
  });
  return new RegExp(
    `\\b(?:${alternatives.join("|")})[ \\t]*:?[ \\t]*(?:${issueRefSource})(?![A-Za-z0-9_])`,
    flags,
  );
}

export function buildNonClosingMarkerPattern(markers, issueRefSource = DEFAULT_ISSUE_REF_SOURCE) {
  if (!Array.isArray(markers) || markers.length === 0) {
    return null;
  }
  const alternatives = markers.map((marker) => escapeRegExp(marker).replaceAll(/ +/gu, "[ \\t]+"));
  return new RegExp(
    `^[ \\t]*(?:[-*+][ \\t]+)?(?:${alternatives.join("|")}):[ \\t]*(?:${issueRefSource})[ \\t]*$`,
    "imu",
  );
}

function findNegationTrigger(words, { triggerWords, triggerSuffixes, affirmative }) {
  for (let index = 0; index < words.length; index += 1) {
    const lower = words[index].toLowerCase();
    const pair = index + 1 < words.length ? `${lower} ${words[index + 1].toLowerCase()}` : "";
    if (pair && affirmative.includes(pair)) {
      index += 1;
      continue;
    }
    if (triggerWords.has(lower) || triggerSuffixes.some((suffix) => lower.endsWith(suffix))) {
      return words[index];
    }
  }
  return null;
}

function buildNegationConfig(policy) {
  const negated = policy.body.negatedClosers ?? {
    triggerWords: [],
    triggerSuffixes: [],
    affirmativePhrases: [],
    wordWindow: 5,
  };
  return {
    triggerWords: new Set(negated.triggerWords.map((word) => word.toLowerCase())),
    triggerSuffixes: negated.triggerSuffixes.map((suffix) => suffix.toLowerCase()),
    affirmative: negated.affirmativePhrases.map((phrase) => phrase.toLowerCase()),
    wordWindow: negated.wordWindow,
  };
}

export function analyzeRenderedBodyLinkage(rendered, policy) {
  const issueRefSource = resolveIssueRefSource(policy);
  const closingMatcher = buildClosingKeywordPattern(
    policy.body.closingKeywords,
    "giu",
    issueRefSource,
  );
  const nonClosingPattern = buildNonClosingMarkerPattern(
    policy.body.nonClosingMarkers,
    issueRefSource,
  );
  const noIssuePattern = buildNoIssuePattern(policy.body.noIssueMarkers);
  const negationConfig = buildNegationConfig(policy);

  let hasClosing = false;
  const negatedMatches = [];

  for (const line of rendered.split(/\r?\n/u)) {
    for (const match of line.matchAll(closingMatcher)) {
      const before = line.slice(0, match.index).replaceAll("\u2019", "'");
      const clause = before.split(CLAUSE_BOUNDARY_RE).at(-1) ?? "";
      const words = (clause.match(CLAUSE_WORD_RE) ?? []).slice(-negationConfig.wordWindow);
      const trigger = findNegationTrigger(words, negationConfig);
      if (trigger === null) {
        hasClosing = true;
      } else {
        negatedMatches.push({ reference: match[0], trigger });
      }
    }
  }

  return {
    hasClosing,
    hasNonClosing: Boolean(nonClosingPattern?.test(rendered)),
    hasNoIssue: noIssuePattern.test(rendered),
    negatedMatches,
  };
}

export function findNegatedCloserFindings(body, policy) {
  if (policy.body.linkageMode === "off") {
    return [];
  }
  const rendered = stripRenderedHtmlComments(body ?? "");
  const { negatedMatches } = analyzeRenderedBodyLinkage(rendered, policy);
  return negatedMatches.map(({ reference, trigger }) =>
    finding(
      "negated-closing-keyword",
      "body",
      `Negated closing reference "${reference}" (trigger "${trigger}"); use a non-closing marker (Refs: #N) instead.`,
    ),
  );
}

function collectSectionFindings(rendered, policy) {
  const findings = [];
  const aliasesBySection = policy.body.sectionAliases ?? {};
  for (const section of policy.body.requiredSections) {
    const aliases = aliasesBySection[section] ?? [];
    const candidates = [section, ...aliases];
    const matched = candidates
      .map((heading) => ({ heading, content: extractSection(rendered, heading) }))
      .filter((entry) => entry.content !== null);
    if (matched.length === 0) {
      const aliasHint =
        aliases.length > 0 ? ` (or ${aliases.map((alias) => `"## ${alias}"`).join(" / ")})` : "";
      findings.push(
        finding("section-missing", "body", `Missing a "## ${section}"${aliasHint} section.`),
      );
    } else if (matched.every((entry) => entry.content.length === 0)) {
      findings.push(
        finding("section-empty", "body", `The "## ${matched[0].heading}" section is empty.`),
      );
    }
  }
  for (const section of policy.body.optionalSections ?? []) {
    const content = extractSection(rendered, section);
    if (content !== null && content.length === 0) {
      findings.push(finding("section-empty", "body", `The "## ${section}" section is empty.`));
    }
  }
  return findings;
}

function collectLinkageFindings(rendered, policy) {
  if (policy.body.linkageMode === "off") {
    return [];
  }
  const linkage = analyzeRenderedBodyLinkage(rendered, policy);
  if (linkage.hasClosing || linkage.hasNonClosing || linkage.hasNoIssue) {
    return [];
  }
  const keywords = policy.body.closingKeywords.join("/");
  const nonClosing = (policy.body.nonClosingMarkers ?? []).map((m) => `${m}: #N`).join("/");
  const nonClosingHint = nonClosing.length > 0 ? ` or non-closing marker (${nonClosing})` : "";
  return [
    finding(
      "closing-keyword-missing",
      "body",
      `Missing a native closing keyword (${keywords} #N)${nonClosingHint}. If this PR closes no GitHub issue, state "${policy.body.noIssueMarkers[0]}" in the body instead.`,
    ),
  ];
}

export function validateBody(body, policy) {
  const rendered = stripRenderedHtmlComments(body ?? "");
  return [...collectSectionFindings(rendered, policy), ...collectLinkageFindings(rendered, policy)];
}

export function compareFindings(left, right) {
  return [left.field, left.rule, left.message]
    .join("\0")
    .localeCompare([right.field, right.rule, right.message].join("\0"));
}

export function validatePullRequest({ title, body }, policy) {
  return [...validateTitle(title, policy), ...validateBody(body, policy)].sort(compareFindings);
}

export function parseArguments(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        body: { type: "string" },
        json: { default: false, type: "boolean" },
        policy: { default: DEFAULT_POLICY_PATH, type: "string" },
        title: { type: "string" },
      },
      strict: true,
    });
    if (values.title === undefined) {
      throw new ConfigurationError("--title is required.");
    }
    return {
      title: values.title,
      body: values.body ?? "",
      policyPath: values.policy,
      json: values.json,
    };
  } catch (error) {
    throw new ConfigurationError(error instanceof Error ? error.message : String(error));
  }
}

async function loadPolicy(policyPath) {
  let source;
  try {
    source = await readFile(policyPath, "utf8");
  } catch (error) {
    throw new ConfigurationError(`policy could not be read at ${policyPath}: ${error.message}`);
  }
  const location = `policy at ${policyPath}`;
  const parsed = parseUniqueJson(source, location);
  if (path.resolve(policyPath) === DEFAULT_POLICY_PATH) {
    return validateBundledPolicyFast(parsed, location);
  }
  return validatePolicy(parsed, location);
}

async function main() {
  try {
    const { json, policyPath, ...pullRequest } = parseArguments(process.argv.slice(2));
    const policy = await loadPolicy(policyPath);
    const findings = validatePullRequest(pullRequest, policy);
    if (json) {
      process.stdout.write(`${JSON.stringify({ findings, ok: findings.length === 0 }, null, 2)}\n`);
    } else if (findings.length === 0) {
      process.stdout.write("PR convention policy passed.\n");
    } else {
      for (const item of findings) {
        process.stderr.write(`${item.field}: ${item.rule}: ${item.message}\n`);
      }
    }
    process.exitCode = findings.length === 0 ? 0 : 1;
  } catch (error) {
    const output = error instanceof Error ? error.message : String(error);
    process.stderr.write(`pr-convention-policy: ${output}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
