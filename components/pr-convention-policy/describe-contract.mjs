#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  ConfigurationError,
  parseUniqueJson,
  stripRenderedHtmlComments,
  validatePolicy,
} from "./pr-convention-policy.mjs";

const DEFAULT_POLICY_PATH = path.join(import.meta.dirname, "policy.json");

const AUTOMATION_CANDIDATES = ["automation.json", ".github/automation.json"];
const SOURCE_CONTROL_CONVENTION_PATH = "docs/conventions/source-control.yaml";
const TEMPLATE_CANDIDATES = [
  ".github/PULL_REQUEST_TEMPLATE.md",
  ".github/pull_request_template.md",
  "PULL_REQUEST_TEMPLATE.md",
  "pull_request_template.md",
  "docs/PULL_REQUEST_TEMPLATE.md",
  "docs/pull_request_template.md",
];
const STANDARD_TYPE_PATTERN_RE =
  /^\^\(?\(([a-z]+(?:\|[a-z]+)*)\)\(\\\(\.\+\\\)\)\?!\?: \.\+(?:\|Merge \.\+\|Revert "\.\+\))?\$?$/u;
const IGNORED_TITLE_PATTERNS = new Set(["Same as `subject_pattern`.", "Conventional Commits"]);
const HELP_TEXT = `Usage: describe-contract.mjs [--repo-root <dir>] [--policy <path>] [--json]

Resolve and print the effective pull-request contract for a repository by
layering policy.json, automation.json, docs/conventions/source-control.yaml,
and any repository-local PR template.
`;

function loadBasePolicy(policyPath = DEFAULT_POLICY_PATH) {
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

export function extractTemplateSections(markdown) {
  const rendered = stripRenderedHtmlComments(markdown ?? "");
  const seen = new Set();
  const sections = [];

  for (const line of rendered.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("##")) {
      continue;
    }
    const rest = trimmed.slice(2);
    if (!/^[ \t]+/u.test(rest)) {
      continue;
    }
    const heading = rest
      .replace(/^[ \t]+/u, "")
      .replace(/[ \t]+#+$/u, "")
      .trim();
    if (heading.length === 0) {
      continue;
    }
    const key = heading.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      sections.push(heading);
    }
  }
  return sections;
}

function readOptionalFile(repoRoot, relativePath) {
  const absolutePath = path.join(repoRoot, relativePath);
  if (!existsSync(absolutePath)) {
    return null;
  }
  try {
    return readFileSync(absolutePath, "utf8");
  } catch {
    return null;
  }
}

function readRepoAutomation(repoRoot) {
  for (const candidate of AUTOMATION_CANDIDATES) {
    const raw = readOptionalFile(repoRoot, candidate);
    if (raw === null) {
      continue;
    }
    try {
      const parsed = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { path: candidate, data: parsed };
      }
    } catch {
      return { path: candidate, data: null };
    }
  }
  return { path: null, data: null };
}

function unquoteYamlScalar(rawValue) {
  const trimmed = rawValue.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed.replace(/[ \t]+#.*$/u, "").trim();
}

function readSourceControlYamlPattern(repoRoot) {
  const raw = readOptionalFile(repoRoot, SOURCE_CONTROL_CONVENTION_PATH);
  if (raw === null) {
    return null;
  }
  const fields = new Map();
  for (const line of raw.split(/\r?\n/u)) {
    const match = /^([a-z_]+)[ \t]*:[ \t]*(.+)$/u.exec(line);
    if (!match) {
      continue;
    }
    const [, key, rawValue] = match;
    if (key === "pr_title_pattern" || key === "subject_pattern") {
      const value = unquoteYamlScalar(rawValue);
      if (value.length > 0 && !IGNORED_TITLE_PATTERNS.has(value)) {
        fields.set(key, value);
      }
    }
  }
  return fields.get("pr_title_pattern") ?? fields.get("subject_pattern") ?? null;
}

function readAutomationTitlePattern(automation) {
  const sourceControl = automation?.conventions?.sourceControl;
  if (!sourceControl || typeof sourceControl !== "object") {
    return null;
  }
  for (const key of ["prTitlePattern", "subjectPattern"]) {
    const value = sourceControl[key];
    if (typeof value === "string" && value.length > 0 && !IGNORED_TITLE_PATTERNS.has(value)) {
      return value;
    }
  }
  return null;
}

function resolveTitleContract(baseTitle, automationInfo, repoRoot) {
  const prContract = automationInfo.data?.checks?.prContract ?? {};
  const mode = prContract.titleMode === "off" ? "off" : "enforce";
  const requireScope =
    typeof prContract.requireScope === "boolean" ? prContract.requireScope : baseTitle.requireScope;

  if (
    Array.isArray(prContract.types) &&
    prContract.types.length > 0 &&
    prContract.types.every((item) => typeof item === "string" && item.trim().length > 0)
  ) {
    return {
      mode,
      allowedTypes: prContract.types.map((item) => item.trim()),
      requireScope,
      customPattern: null,
      acceptsRevert: true,
      source: `${automationInfo.path}:checks.prContract.types`,
    };
  }

  const automationPattern = readAutomationTitlePattern(automationInfo.data);
  const yamlPattern = automationPattern ? null : readSourceControlYamlPattern(repoRoot);
  const pattern = automationPattern ?? yamlPattern;
  const patternSource = automationPattern
    ? `${automationInfo.path}:conventions.sourceControl`
    : SOURCE_CONTROL_CONVENTION_PATH;

  if (pattern !== null) {
    const standardMatch = STANDARD_TYPE_PATTERN_RE.exec(pattern);
    if (standardMatch) {
      return {
        mode,
        allowedTypes: standardMatch[1].split("|"),
        requireScope,
        customPattern: null,
        acceptsRevert: true,
        source: patternSource,
      };
    }
    return {
      mode,
      allowedTypes: [...baseTitle.allowedTypes],
      requireScope,
      customPattern: pattern,
      acceptsRevert: false,
      source: patternSource,
    };
  }

  return {
    mode,
    allowedTypes: [...baseTitle.allowedTypes],
    requireScope,
    customPattern: null,
    acceptsRevert: true,
    source: "standards:policy.json",
  };
}

function resolveTemplateContract(baseBody, repoRoot) {
  for (const candidate of TEMPLATE_CANDIDATES) {
    const content = readOptionalFile(repoRoot, candidate);
    if (content === null) {
      continue;
    }
    const sections = extractTemplateSections(content);
    if (sections.length > 0) {
      return { requiredSections: sections, templateSource: candidate };
    }
  }
  return {
    requiredSections: [...baseBody.requiredSections],
    templateSource: "standards:policy.json",
  };
}

function nonEmptyString(value, fallback) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

function resolveLifecycleContract(prContract) {
  return {
    draft: prContract.draft === "refuse" ? "refuse" : "allow",
    holdLabel: nonEmptyString(prContract.holdLabel, "needs-human"),
    enforceHoldLabel:
      typeof prContract.enforceHoldLabel === "boolean" ? prContract.enforceHoldLabel : true,
    doNotMergeLabel: nonEmptyString(prContract.doNotMergeLabel, "do-not-merge"),
    allowForks: typeof prContract.allowForks === "boolean" ? prContract.allowForks : false,
    exemptAuthors: Array.isArray(prContract.exemptAuthors)
      ? prContract.exemptAuthors.filter((author) => typeof author === "string" && author.length > 0)
      : [],
  };
}

function buildEffectivePolicy(
  basePolicy,
  { title, requiredSections, linkageMode, issueRefPattern },
) {
  return {
    ...basePolicy,
    title: {
      ...basePolicy.title,
      allowedTypes: title.allowedTypes,
      requireScope: title.requireScope,
      mode: title.mode,
      ...(title.customPattern ? { customPattern: title.customPattern } : {}),
    },
    body: {
      ...basePolicy.body,
      requiredSections,
      linkageMode,
      ...(issueRefPattern ? { issueRefPattern } : {}),
    },
  };
}

export function resolveRepoPrContract({ repoRoot = null, policyPath = DEFAULT_POLICY_PATH } = {}) {
  const basePolicy = loadBasePolicy(policyPath);
  const resolvedRoot = repoRoot ? path.resolve(repoRoot) : null;
  const automationInfo = resolvedRoot
    ? readRepoAutomation(resolvedRoot)
    : { path: null, data: null };
  const prContract = automationInfo.data?.checks?.prContract ?? {};

  const title = resolvedRoot
    ? resolveTitleContract(basePolicy.title, automationInfo, resolvedRoot)
    : {
        mode: "enforce",
        allowedTypes: [...basePolicy.title.allowedTypes],
        requireScope: basePolicy.title.requireScope,
        customPattern: null,
        acceptsRevert: true,
        source: "standards:policy.json",
      };

  const template = resolvedRoot
    ? resolveTemplateContract(basePolicy.body, resolvedRoot)
    : {
        requiredSections: [...basePolicy.body.requiredSections],
        templateSource: "standards:policy.json",
      };

  const linkageMode = ["advisory", "enforce", "off"].includes(prContract.linkageMode)
    ? prContract.linkageMode
    : "advisory";
  const issueRefPattern = nonEmptyString(prContract.issueRefPattern, null);
  const lifecycle = resolveLifecycleContract(prContract);
  const effectivePolicy = buildEffectivePolicy(basePolicy, {
    title,
    requiredSections: template.requiredSections,
    linkageMode,
    issueRefPattern,
  });

  return {
    repoRoot: resolvedRoot,
    automationSource: automationInfo.path,
    effectivePolicy,
    contract: {
      title,
      body: {
        requiredSections: template.requiredSections,
        optionalSections: [...(basePolicy.body.optionalSections ?? [])],
        sectionAliases: structuredClone(basePolicy.body.sectionAliases ?? {}),
        briefingMaxLines: basePolicy.body.briefingMaxLines ?? null,
        closingKeywords: [...basePolicy.body.closingKeywords],
        nonClosingMarkers: [...(basePolicy.body.nonClosingMarkers ?? [])],
        noIssueMarkers: [...basePolicy.body.noIssueMarkers],
        issueRefPattern,
        linkageMode,
        templateSource: template.templateSource,
      },
      lifecycle,
    },
  };
}

export function formatPrContractText(resolved) {
  const { contract } = resolved;
  const lines = [];
  if (resolved.repoRoot) {
    lines.push(`Repository: ${resolved.repoRoot}`);
  }
  lines.push(
    `Title (${contract.title.mode}, source: ${contract.title.source}):`,
    contract.title.customPattern
      ? `  pattern: ${contract.title.customPattern}`
      : `  types: ${contract.title.allowedTypes.join(", ")} (scope: ${contract.title.requireScope ? "required" : "optional"}, Revert "..." allowed)`,
    `Body (linkage: ${contract.body.linkageMode}, template: ${contract.body.templateSource}):`,
    `  required sections: ${contract.body.requiredSections.map((section) => `## ${section}`).join(", ")}`,
  );
  if (contract.body.optionalSections.length > 0) {
    lines.push(
      `  optional sections: ${contract.body.optionalSections.map((section) => `## ${section}`).join(", ")}`,
    );
  }
  if (contract.body.briefingMaxLines !== null) {
    lines.push(`  briefing target: <=${contract.body.briefingMaxLines} lines`);
  }
  lines.push(
    `  closing keywords: ${contract.body.closingKeywords.join(", ")}`,
    `  non-closing markers: ${contract.body.nonClosingMarkers.join(", ")}`,
    `  no-issue markers: ${contract.body.noIssueMarkers.join(", ")}`,
  );
  if (contract.body.issueRefPattern) {
    lines.push(`  issue ref pattern: ${contract.body.issueRefPattern}`);
  }
  lines.push(
    `Lifecycle: draft=${contract.lifecycle.draft}, hold-label=${contract.lifecycle.holdLabel} (enforce=${String(contract.lifecycle.enforceHoldLabel)}), do-not-merge=${contract.lifecycle.doNotMergeLabel}`,
  );
  return `${lines.join("\n")}\n`;
}

function parseDescribeArgs(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        help: { default: false, short: "h", type: "boolean" },
        json: { default: false, type: "boolean" },
        policy: { default: DEFAULT_POLICY_PATH, type: "string" },
        "repo-root": { type: "string" },
      },
      strict: true,
    });
    if (values.help) {
      return { help: true };
    }
    return {
      help: false,
      json: values.json,
      policyPath: values.policy,
      repoRoot: values["repo-root"] ?? process.cwd(),
    };
  } catch (error) {
    throw new ConfigurationError(error instanceof Error ? error.message : String(error));
  }
}

export async function main(
  argv = process.argv.slice(2),
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  let options;
  try {
    options = parseDescribeArgs(argv);
    if (options.help) {
      io.stdout.write(HELP_TEXT);
      return 0;
    }
    const resolved = resolveRepoPrContract({
      repoRoot: options.repoRoot,
      policyPath: options.policyPath,
    });
    if (options.json) {
      io.stdout.write(
        `${JSON.stringify(
          {
            repoRoot: resolved.repoRoot,
            automationSource: resolved.automationSource,
            contract: resolved.contract,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      io.stdout.write(formatPrContractText(resolved));
    }
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options?.json) {
      io.stdout.write(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    } else {
      io.stderr.write(`describe-contract: error: ${message}\n`);
    }
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main();
}
