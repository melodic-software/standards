#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { globToRegExp } from "../max-file-lines/check-max-file-lines.mjs";
import { ALLOW_MARKER_RE, DEFAULT_POLICY_PATH, findExceptionProblems } from "./lib/exceptions.mjs";
import { CONFIG_PROBE_ORDER, isWorkflowOrAction } from "./lib/repository-paths.mjs";
import { SHELL_ANALYZERS } from "./lib/shell-analyzers.mjs";
import { readPipelines } from "./lib/shell-commands.mjs";
import { STATEMENT_ANALYZERS } from "./lib/statement-analyzers.mjs";

const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const COMMENT_LINE_RE = /^\s*(?:#|\/\/|\/\*|\*(?:[\s/]|$))/;

export const CONTENT_ANALYZERS = Object.freeze(
  Object.fromEntries(
    Object.entries({ ...SHELL_ANALYZERS, ...STATEMENT_ANALYZERS }).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  ),
);

const isText = (value) => typeof value === "string" && /\S/u.test(value);
const isOptional = (isValid) => (value) => value === undefined || isValid(value);
const isGlobList = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  new Set(value).size === value.length &&
  value.every((glob) => typeof glob === "string" && glob.length > 0);

const RULE_FIELDS = {
  id: (value) => typeof value === "string" && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value),
  target: (value) => ["content", "path"].includes(value),
  pattern: isOptional((value) => typeof value === "string" && value.length > 0),
  flags: isOptional((value) => typeof value === "string" && /^[dgimsuvy]*$/.test(value)),
  analyzer: isOptional(
    (value) => typeof value === "string" && Object.hasOwn(CONTENT_ANALYZERS, value),
  ),
  pathGlobs: isGlobList,
  excludeGlobs: isOptional(isGlobList),
  message: isText,
  fixGuidance: isText,
  notAFix: isText,
  sourceStandard: isText,
};

function isMatcherValid({ target, pattern, flags, analyzer }) {
  if (analyzer === undefined) return pattern !== undefined;
  return target === "content" && pattern === undefined && flags === undefined;
}

const POLICY_FIELDS = {
  $schema: isOptional((value) => typeof value === "string" && value.length > 0),
  schemaVersion: (value) => value === 1,
  rules: (value) => Array.isArray(value) && value.length > 0,
};

const holdsValidFields = (value, fields) =>
  value !== null &&
  typeof value === "object" &&
  Object.keys(value).every((field) => Object.hasOwn(fields, field)) &&
  Object.entries(fields).every(([field, isValid]) => isValid(value[field]));

const isRuleValid = (rule) => holdsValidFields(rule, RULE_FIELDS) && isMatcherValid(rule);

export function validatePolicy(policy, location = "policy") {
  if (!holdsValidFields(policy, POLICY_FIELDS)) {
    throw new Error(
      `${location} must be an object with schemaVersion 1, non-empty rules and no other field than ${Object.keys(POLICY_FIELDS).join(", ")}`,
    );
  }
  const seen = new Set();
  for (const rule of policy.rules) {
    if (!isRuleValid(rule) || seen.has(rule.id)) {
      throw new Error(`${location} contains an invalid rule entry: ${JSON.stringify(rule?.id)}`);
    }
    seen.add(rule.id);
    if (rule.pattern !== undefined) new RegExp(rule.pattern, rule.flags ?? "");
  }
  return policy;
}

const readAllowedRule = (text = "") => ALLOW_MARKER_RE.exec(text)?.groups.rules.toLowerCase();

function isRuleAllowed({ text, lineAbove }, ruleId) {
  return [text, lineAbove].some((candidate) => readAllowedRule(candidate) === ruleId.toLowerCase());
}

function countMarkersBefore(lines, ruleId) {
  const counts = [0];
  for (const line of lines) {
    counts.push(counts.at(-1) + (readAllowedRule(line) === ruleId.toLowerCase() ? 1 : 0));
  }
  return counts;
}

export function compileRules(policy) {
  return policy.rules.map((rule) => ({
    ...rule,
    regex: rule.pattern === undefined ? null : new RegExp(rule.pattern, rule.flags ?? ""),
    pathMatchers: rule.pathGlobs.map(globToRegExp),
    excludeMatchers: (rule.excludeGlobs ?? []).map(globToRegExp),
  }));
}

function toFinding(rule, file, line) {
  return {
    rule: rule.id,
    file,
    line,
    message: `${rule.message} Fix: ${rule.fixGuidance} Not a fix: ${rule.notAFix}`,
    sourceStandard: rule.sourceStandard,
  };
}

function readStatements(lines, hasCommentLines) {
  const statements = [];
  let start = 0;
  while (start < lines.length) {
    const isComment = hasCommentLines && COMMENT_LINE_RE.test(lines[start]);
    let end = start;
    while (!isComment && lines[end].endsWith("\\") && end + 1 < lines.length) end += 1;
    const parts = lines.slice(start, end + 1);
    const text = parts.map((part, at) => (at < end - start ? part.slice(0, -1) : part)).join(" ");
    statements.push({ start, parts, text, isComment, lineAbove: lines[start - 1] });
    start = end + 1;
  }
  return statements;
}

function findStatementLines({ start, parts, text }, matches) {
  if (!matches(text)) return [];
  const own = parts.flatMap((part, at) => (matches(part) ? [start + at + 1] : []));
  return own.length > 0 ? own : [start + 1];
}

function scanShellCommands(pipelines, lines, rel, rule) {
  const markersBefore = countMarkersBefore(isWorkflowOrAction(rel) ? [] : lines, rule.id);
  const isAllowed = ({ startLine, endLine }) =>
    markersBefore[endLine] > markersBefore[Math.max(startLine - 2, 0)];
  const findingByLine = Array.from({ length: lines.length + 1 });
  for (const pipeline of pipelines) {
    for (const finding of CONTENT_ANALYZERS[rule.analyzer].findInPipeline(pipeline)) {
      findingByLine[finding.line] = finding;
    }
  }
  return findingByLine
    .filter((finding) => finding !== undefined && !isAllowed(finding))
    .map(({ line }) => toFinding(rule, rel, line));
}

export function scanFileContent(text, rel, compiledRules) {
  let lines;
  let statements;
  let pipelines;
  return compiledRules.flatMap((rule) => {
    if (rule.target !== "content") return [];
    const analyzer = CONTENT_ANALYZERS[rule.analyzer];
    if (analyzer && !analyzer.mention.test(text)) return [];
    lines ??= text.split(/\r?\n/);
    if (analyzer?.findInPipeline) {
      pipelines ??= readPipelines(text, rel);
      return scanShellCommands(pipelines, lines, rel, rule);
    }
    statements ??= readStatements(lines, !rel.endsWith(".md")).filter(
      ({ isComment }) => !isComment,
    );
    const matches = analyzer?.matches ?? ((part) => rule.regex.test(part));
    return scanStatements(statements, rel, rule, matches);
  });
}

function scanStatements(statements, rel, rule, matches) {
  const mayHoldMarker = !isWorkflowOrAction(rel);
  const findLines = (statement) => {
    const lines = findStatementLines(statement, matches);
    const isAllowed = lines.length > 0 && mayHoldMarker && isRuleAllowed(statement, rule.id);
    return isAllowed ? [] : lines;
  };
  return statements.flatMap(findLines).map((line) => toFinding(rule, rel, line));
}

export function selectRules(rel, compiledRules) {
  return compiledRules.filter(
    (rule) =>
      rule.pathMatchers.some((matcher) => matcher.test(rel)) &&
      !rule.excludeMatchers.some((matcher) => matcher.test(rel)),
  );
}

export function scanFile(text, rel, compiledRules) {
  const named = compiledRules.filter((rule) => rule.target === "path" && rule.regex.test(rel));
  return [
    ...named.map((rule) => toFinding(rule, rel, 1)),
    ...scanFileContent(text, rel, compiledRules),
  ];
}

export async function listTrackedFiles(root, { useGit = true } = {}) {
  if (useGit) {
    try {
      const stdout = execFileSync("git", ["-C", root, "ls-files", "-z"], {
        encoding: "utf8",
        maxBuffer: GIT_MAX_BUFFER,
      });
      return stdout
        .split("\0")
        .filter((entry) => entry.length > 0)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return walkTrackedFiles(root);
    }
  }
  return walkTrackedFiles(root);
}

async function walkTrackedFiles(root) {
  const results = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  }
  await walk(root);
  return results.sort((a, b) => a.localeCompare(b));
}

function resolveExplicitFiles(root, explicitFiles) {
  const resolved = [];
  for (const raw of explicitFiles) {
    const abs = path.resolve(root, raw);
    const rel = path.relative(root, abs).split(path.sep).join("/");
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`--files path escapes root: ${raw}`);
    }
    resolved.push(rel);
  }
  return [...new Set(resolved)].sort((a, b) => a.localeCompare(b));
}

async function statCandidateFile(full, allowMissing) {
  try {
    const stat = await lstat(full);
    return stat.isFile() ? stat : null;
  } catch (error) {
    if (allowMissing && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function scanSingleFile(root, rel, matching, allowMissing) {
  const full = path.join(root, rel);
  const stat = await statCandidateFile(full, allowMissing);
  if (!stat) return null;
  return scanFile(await readFile(full, "utf8"), rel, matching);
}

function readFileAt(root, base, rel) {
  try {
    return execFileSync("git", ["-C", root, "show", `${base}:./${rel}`], {
      encoding: "utf8",
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function readWorkingFile(root, rel) {
  try {
    return readFileSync(path.join(root, rel), "utf8");
  } catch {
    return null;
  }
}

function parseRatchets(configText) {
  try {
    return JSON.parse(configText)?.checks?.ratchets ?? {};
  } catch {
    return {};
  }
}

function readExceptions(readConfig) {
  const file = CONFIG_PROBE_ORDER.find((candidate) => readConfig(candidate) !== null);
  if (file === undefined) return { exceptions: {}, problems: [] };
  const ratchets = parseRatchets(readConfig(file));
  return {
    exceptions: ratchets.bannedLiteralExceptions ?? {},
    problems: findExceptionProblems(ratchets, `${file}: checks.ratchets`),
  };
}

function readWorkingExceptions(root) {
  const { exceptions, problems } = readExceptions((rel) => readWorkingFile(root, rel));
  if (problems.length === 0) return exceptions;
  throw new Error(
    `${problems.join("; ")}. Fix: correct each entry, or delete it and correct the finding that it hides. Not a fix: a reason that is not true.`,
  );
}

function holdsValidException(exceptions, ruleId, rel) {
  const reasonByPath = exceptions[ruleId] ?? {};
  if (!Object.hasOwn(reasonByPath, rel)) return false;
  const bannedLiteralExceptions = { [ruleId]: { [rel]: reasonByPath[rel] } };
  return findExceptionProblems({ bannedLiteralExceptions }, rel).length === 0;
}

function selectExceptions(root, bases) {
  const sources =
    bases.length === 0
      ? [readWorkingExceptions(root)]
      : bases.map((base) => readExceptions((rel) => readFileAt(root, base, rel)).exceptions);
  return (rule, rel) => sources.some((exceptions) => holdsValidException(exceptions, rule.id, rel));
}

function excluding(items, known, keyOf = (item) => item) {
  const unmatched = new Map();
  for (const key of known) unmatched.set(key, (unmatched.get(key) ?? 0) + 1);
  return items.filter((item) => {
    const key = keyOf(item);
    const count = unmatched.get(key) ?? 0;
    if (count > 0) unmatched.set(key, count - 1);
    return count === 0;
  });
}

function withoutBaseFindings(findings, matching, { rel, text, baseTexts }) {
  if (baseTexts.length === 0) return findings;
  const keyIn = (content) => {
    const lines = content.split(/\r?\n/);
    return ({ rule, line }) => `${rule}\t${lines[line - 1].trim()}`;
  };
  const contentRules = matching.filter((rule) => rule.target === "content");
  let known = [];
  for (const baseText of baseTexts) {
    const baseKeys = scanFileContent(baseText, rel, contentRules).map(keyIn(baseText));
    known = [...known, ...excluding(baseKeys, known)];
  }
  const contentRuleIds = new Set(contentRules.map(({ id }) => id));
  const contentFindings = findings.filter(({ rule }) => contentRuleIds.has(rule));
  return excluding(contentFindings, known, keyIn(text));
}

export async function scanRepository({
  root,
  policy,
  useGit = true,
  files: explicitFiles = null,
  bases = [],
}) {
  const compiled = compileRules(policy);
  const files =
    explicitFiles === null
      ? await listTrackedFiles(root, { useGit })
      : resolveExplicitFiles(root, explicitFiles);
  const isExcepted = selectExceptions(root, bases);
  const findings = [];
  let filesScanned = 0;

  for (const rel of files) {
    const matching = selectRules(rel, compiled).filter((rule) => !isExcepted(rule, rel));
    if (matching.length === 0) continue;
    const fileFindings = await scanSingleFile(root, rel, matching, explicitFiles !== null);
    if (fileFindings === null) continue;
    filesScanned += 1;
    if (bases.length === 0 || fileFindings.length === 0) {
      for (const finding of fileFindings) findings.push(finding);
      continue;
    }
    const text = await readFile(path.join(root, rel), "utf8");
    const baseTexts = bases
      .map((base) => readFileAt(root, base, rel))
      .filter((baseText) => baseText !== null);
    const added = withoutBaseFindings(fileFindings, matching, { rel, text, baseTexts });
    for (const finding of added) findings.push(finding);
  }

  return { filesScanned, findings };
}

export function parseArguments(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { default: ".", type: "string" },
      policy: { default: DEFAULT_POLICY_PATH, type: "string" },
      mode: { default: "enforcing", type: "string" },
      files: { default: false, type: "boolean" },
      base: { default: [], multiple: true, type: "string" },
      json: { default: false, type: "boolean" },
    },
    strict: true,
  });
  if (!["enforcing", "advisory"].includes(values.mode)) {
    throw new Error(`--mode must be enforcing or advisory, got ${values.mode}`);
  }
  if (!values.files && positionals.length > 0) {
    throw new Error(`unexpected argument "${positionals[0]}"; pass staged paths after --files`);
  }
  if (values.base.length > 0 && !values.files) {
    throw new Error("--base needs --files; add --files and the staged paths, or drop --base");
  }
  return {
    root: path.resolve(values.root),
    policyPath: path.resolve(values.policy),
    mode: values.mode,
    files: values.files ? positionals : null,
    bases: values.base,
    json: values.json,
  };
}

export async function main(argv, { isInScope = () => true } = {}) {
  try {
    const { root, policyPath, mode, files, bases, json } = parseArguments(argv);
    const policy = validatePolicy(JSON.parse(await readFile(policyPath, "utf8")), policyPath);
    const { filesScanned, findings } = await scanRepository({
      root,
      policy,
      files: files?.filter(isInScope) ?? null,
      bases,
    });
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ ok: findings.length === 0 || mode === "advisory", mode, filesScanned, findings }, null, 2)}\n`,
      );
    } else if (findings.length === 0) {
      process.stdout.write(
        `literal-ban-policy (${mode}): ${filesScanned} file(s) scanned against ${policy.rules.length} rules, 0 findings.\n`,
      );
    } else {
      for (const item of findings) {
        process.stderr.write(`${item.file}:${item.line}: ${item.rule}: ${item.message}\n`);
      }
    }
    if (findings.length > 0 && mode === "enforcing") {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`literal-ban-policy: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main(process.argv.slice(2));
}
