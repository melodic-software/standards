#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_REGISTRY_PATH = path.join(MODULE_DIR, "tools.json");

const ENDOFLIFE_API_BASE = "https://endoflife.date/api";
const GITHUB_API_BASE = "https://api.github.com/repos";
const GITHUB_RAW_BASE = "https://raw.githubusercontent.com";
const SCORECARD_API_BASE = "https://api.securityscorecards.dev/projects/github.com";
const MS_PER_DAY = 86_400_000;
const DAYS_PER_MONTH = 30.4375;

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const FILE_RE = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/u;
const CYCLE_RE = /^[0-9]+(?:\.[0-9]+)*$/u;
const VERSION_RE = /^v?([0-9]+)(?:\.([0-9]+))?(?:\.([0-9]+))?/u;

export function parseVersionTuple(raw) {
  const text = String(raw ?? "").trim();
  const normalized = text.includes("@") ? text.slice(text.lastIndexOf("@") + 1) : text;
  const match = VERSION_RE.exec(normalized);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

export function compareVersionTuples(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

function validateThresholds(thresholds, location) {
  const valid =
    thresholds &&
    Number.isInteger(thresholds.eolWarningMonths) &&
    thresholds.eolWarningMonths >= 1 &&
    Number.isInteger(thresholds.staleRepoMonths) &&
    thresholds.staleRepoMonths >= 1 &&
    typeof thresholds.minScorecardScore === "number" &&
    thresholds.minScorecardScore >= 0 &&
    thresholds.minScorecardScore <= 10;
  if (!valid) {
    throw new Error(`${location}: invalid thresholds`);
  }
}

function validateEntries(entries, { noun, location, isValid }) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error(`${location}: ${noun}s must be a non-empty array`);
  }
  const seen = new Set();
  for (const entry of entries) {
    const valid = entry && typeof entry.id === "string" && !seen.has(entry.id) && isValid(entry);
    if (!valid) {
      throw new Error(`${location}: invalid ${noun} entry ${JSON.stringify(entry?.id)}`);
    }
    seen.add(entry.id);
  }
}

function isValidRuntime(runtime) {
  return (
    typeof runtime.product === "string" &&
    CYCLE_RE.test(runtime.pinnedCycle ?? "") &&
    typeof runtime.checkNewLts === "boolean"
  );
}

function hasOneCaptureGroup(regex) {
  try {
    return new RegExp(`${regex}|`, "u").exec("").length === 2;
  } catch {
    return false;
  }
}

function isValidVersion(version) {
  return (
    REPO_RE.test(version?.repo ?? "") &&
    FILE_RE.test(version.file ?? "") &&
    typeof version.regex === "string" &&
    hasOneCaptureGroup(version.regex)
  );
}

function isValidTool(tool) {
  return (
    REPO_RE.test(tool.repo ?? "") &&
    isValidVersion(tool.version) &&
    ["platform", "third-party"].includes(tool.tier) &&
    typeof tool.scorecardCheck === "boolean"
  );
}

export function validateRegistry(registry, location = DEFAULT_REGISTRY_PATH) {
  if (registry === null || typeof registry !== "object" || Array.isArray(registry)) {
    throw new Error(`${location} must be a JSON object`);
  }
  if (registry.schemaVersion !== 1) {
    throw new Error(
      `${location}: unsupported schemaVersion ${JSON.stringify(registry.schemaVersion)}`,
    );
  }
  validateThresholds(registry.thresholds, location);
  validateEntries(registry.runtimes, { noun: "runtime", location, isValid: isValidRuntime });
  validateEntries(registry.tools, { noun: "tool", location, isValid: isValidTool });
  return registry;
}

async function fetchOk(fetchFn, url, headers) {
  const response = await fetchFn(url, {
    headers: { "User-Agent": "melodic-software-ecosystem-radar", ...headers },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${String(response.status)} for ${url}`);
  }
  return response;
}

async function fetchJson(fetchFn, url, headers = {}) {
  const response = await fetchOk(fetchFn, url, { Accept: "application/json", ...headers });
  return response.json();
}

function findVersion(text, regex) {
  const pattern = new RegExp(regex, "u");
  const matches = text
    .split(/\r?\n/u)
    .map((line) => pattern.exec(line))
    .filter(Boolean);
  if (matches.length !== 1) {
    throw new Error(`expected 1 matching line, found ${String(matches.length)}`);
  }
  const version = matches[0][1];
  if (!parseVersionTuple(version)) {
    throw new Error(`${JSON.stringify(version)} is not a version`);
  }
  return version;
}

async function readPinnedVersion({ tool, fetchFn, errors }) {
  const { repo, file, regex } = tool.version;
  try {
    const response = await fetchOk(fetchFn, `${GITHUB_RAW_BASE}/${repo}/main/${file}`, {
      Accept: "text/plain",
    });
    return findVersion(await response.text(), regex);
  } catch (error) {
    errors.push({
      subject: tool.id,
      source: "tool-version",
      message: `Cannot read the version from ${file} in ${repo}: ${error.message}`,
    });
    return null;
  }
}

function monthsBetween(earlierMs, laterMs) {
  return (laterMs - earlierMs) / (MS_PER_DAY * DAYS_PER_MONTH);
}

function isInEffect(flagOrDate, nowMs) {
  if (typeof flagOrDate === "boolean") return flagOrDate;
  if (typeof flagOrDate !== "string") return false;
  const parsed = Date.parse(flagOrDate);
  return Number.isFinite(parsed) && parsed <= nowMs;
}

function runtimeFinding(runtime, { signal, severity, detail }) {
  const { id: subject, label, pinnedCycle: pinned } = runtime;
  return { signal, severity, subject, label, pinned, detail };
}

function toolFinding(tool, { signal, severity, detail }) {
  const { id: subject, label, pinned } = tool;
  return { signal, severity, subject, label, pinned: pinned ?? "unknown", detail };
}

function evaluateCurrentCycleEol(runtime, current, thresholds, nowMs) {
  if (!current) {
    return [
      runtimeFinding(runtime, {
        signal: "runtime-cycle-missing",
        severity: "warning",
        detail: `${runtime.label} cycle ${runtime.pinnedCycle} was not found in endoflife.date/${runtime.product}; verify pinnedCycle label.`,
      }),
    ];
  }
  if (typeof current.eol === "boolean") {
    if (!current.eol) return [];
    return [
      runtimeFinding(runtime, {
        signal: "runtime-eol",
        severity: "error",
        detail: `${runtime.label} ${runtime.pinnedCycle} has already reached end-of-life.`,
      }),
    ];
  }
  if (typeof current.eol !== "string") return [];
  const eolMs = Date.parse(current.eol);
  if (!Number.isFinite(eolMs)) return [];
  const remainingMonths = monthsBetween(nowMs, eolMs);
  if (remainingMonths <= 0) {
    return [
      runtimeFinding(runtime, {
        signal: "runtime-eol",
        severity: "error",
        detail: `${runtime.label} ${runtime.pinnedCycle} reached EOL on ${current.eol}.`,
      }),
    ];
  }
  if (remainingMonths <= thresholds.eolWarningMonths) {
    return [
      runtimeFinding(runtime, {
        signal: "runtime-eol-soon",
        severity: "warning",
        detail: `${runtime.label} ${runtime.pinnedCycle} reaches EOL on ${current.eol} (${remainingMonths.toFixed(1)} months remaining; threshold ${String(thresholds.eolWarningMonths)}m).`,
      }),
    ];
  }
  return [];
}

function evaluateNewLtsCycle(runtime, cycles, nowMs) {
  const pinnedTuple = parseVersionTuple(runtime.pinnedCycle);
  if (!runtime.checkNewLts || !pinnedTuple) return [];
  const newerLts = cycles
    .filter((entry) => isInEffect(entry.lts, nowMs) && !isInEffect(entry.eol, nowMs))
    .map((entry) => ({ entry, tuple: parseVersionTuple(entry.cycle) }))
    .filter((item) => item.tuple && compareVersionTuples(item.tuple, pinnedTuple) > 0)
    .sort((a, b) => compareVersionTuples(b.tuple, a.tuple));
  if (newerLts.length === 0) return [];
  const newest = newerLts[0].entry;
  return [
    runtimeFinding(runtime, {
      signal: "runtime-new-lts",
      severity: "info",
      detail: `Newer ${runtime.label} LTS cycle ${String(newest.cycle)} is available (pinned: ${runtime.pinnedCycle}).`,
    }),
  ];
}

function evaluateRuntimeCycles({ runtime, cycles, thresholds, nowMs }) {
  if (!Array.isArray(cycles)) return [];
  const current = cycles.find((entry) => String(entry.cycle) === runtime.pinnedCycle);
  return [
    ...evaluateCurrentCycleEol(runtime, current, thresholds, nowMs),
    ...evaluateNewLtsCycle(runtime, cycles, nowMs),
  ];
}

function evaluateRepoMaintenance(tool, repoInfo, thresholds, nowMs) {
  if (!repoInfo) return [];
  const findings = [];
  if (typeof repoInfo.archived === "boolean" && repoInfo.archived) {
    findings.push(
      toolFinding(tool, {
        signal: "tool-archived",
        severity: "error",
        detail: `${tool.label} (${tool.repo}) is archived on GitHub; plan replacement.`,
      }),
    );
  }
  if (typeof repoInfo.pushed_at === "string") {
    const pushedMs = Date.parse(repoInfo.pushed_at);
    if (Number.isFinite(pushedMs)) {
      const ageMonths = monthsBetween(pushedMs, nowMs);
      if (ageMonths > thresholds.staleRepoMonths) {
        findings.push(
          toolFinding(tool, {
            signal: "tool-stale",
            severity: "warning",
            detail: `${tool.label} (${tool.repo}) has not received pushes for ${ageMonths.toFixed(1)} months (last push ${repoInfo.pushed_at.slice(0, 10)}; threshold ${String(thresholds.staleRepoMonths)}m).`,
          }),
        );
      }
    }
  }
  return findings;
}

function evaluateMajorVersionJump(tool, latestRelease, errors) {
  if (!latestRelease?.tag_name) return [];
  const pinnedTuple = parseVersionTuple(tool.pinned);
  const latestTuple = parseVersionTuple(latestRelease.tag_name);
  if (!latestTuple) {
    errors?.push({
      subject: tool.id,
      source: "github-release-tag",
      message: `Unparsable release tag ${JSON.stringify(latestRelease.tag_name)}`,
    });
    return [];
  }
  if (!pinnedTuple || latestTuple[0] <= pinnedTuple[0]) return [];
  return [
    toolFinding(tool, {
      signal: "tool-major-jump",
      severity: "warning",
      detail: `${tool.label} released major version ${String(latestRelease.tag_name)} (pinned: ${tool.pinned}).`,
    }),
  ];
}

function evaluateScorecard(tool, scorecard, thresholds) {
  if (!tool.scorecardCheck || !scorecard || typeof scorecard.score !== "number") return [];
  if (scorecard.score >= thresholds.minScorecardScore) return [];
  return [
    toolFinding(tool, {
      signal: "tool-low-scorecard",
      severity: "warning",
      detail: `${tool.label} (${tool.repo}) OpenSSF Scorecard is ${scorecard.score.toFixed(1)}/10 (threshold >= ${String(thresholds.minScorecardScore)}).`,
    }),
  ];
}

function evaluateToolHealth({
  tool,
  repoInfo,
  latestRelease,
  scorecard,
  thresholds,
  nowMs,
  errors,
}) {
  return [
    ...evaluateRepoMaintenance(tool, repoInfo, thresholds, nowMs),
    ...evaluateMajorVersionJump(tool, latestRelease, errors),
    ...evaluateScorecard(tool, scorecard, thresholds),
  ];
}

export function renderMarkdownReport(report) {
  const lines = [
    "# Quarterly Ecosystem & Tooling Radar",
    "",
    `- Generated: \`${report.generatedAt}\``,
    `- Runtimes checked: ${String(report.checked.runtimes)} | Tools checked: ${String(report.checked.tools)} | Findings: ${String(report.findings.length)} | Fetch errors: ${String(report.errors.length)}`,
    "",
  ];
  if (report.findings.length === 0 && report.errors.length === 0) {
    lines.push(
      "All monitored runtimes and pinned tools are within healthy EOL, maintenance, version, and OpenSSF Scorecard thresholds.",
    );
  } else if (report.findings.length === 0) {
    lines.push(
      `Scan incomplete: ${String(report.errors.length)} upstream fetch error(s) occurred; ecosystem health could not be fully verified.`,
    );
  } else {
    lines.push("| Severity | Signal | Subject | Pinned | Detail |");
    lines.push("| :--- | :--- | :--- | :--- | :--- |");
    for (const item of report.findings) {
      lines.push(
        `| ${item.severity} | \`${item.signal}\` | ${item.label} (\`${item.subject}\`) | \`${item.pinned}\` | ${item.detail} |`,
      );
    }
  }
  if (report.errors.length > 0) {
    lines.push("", "## Upstream Fetch Warnings", "");
    for (const err of report.errors) {
      lines.push(`- \`${err.subject}\` (${err.source}): ${err.message}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

async function safeFetchJson({ fetchFn, url, headers, subject, source, errors }) {
  try {
    return await fetchJson(fetchFn, url, headers);
  } catch (error) {
    errors.push({ subject, source, message: error.message });
    return null;
  }
}

async function checkSingleTool({ tool, fetchFn, ghHeaders, thresholds, nowMs, errors }) {
  const pinned = await readPinnedVersion({ tool, fetchFn, errors });
  const repoInfo = await safeFetchJson({
    fetchFn,
    url: `${GITHUB_API_BASE}/${tool.repo}`,
    headers: ghHeaders,
    subject: tool.id,
    source: "github-repo",
    errors,
  });
  const latestRelease = await safeFetchJson({
    fetchFn,
    url: `${GITHUB_API_BASE}/${tool.repo}/releases/latest`,
    headers: ghHeaders,
    subject: tool.id,
    source: "github-release",
    errors,
  });
  const scorecard = tool.scorecardCheck
    ? await safeFetchJson({
        fetchFn,
        url: `${SCORECARD_API_BASE}/${tool.repo}`,
        subject: tool.id,
        source: "openssf-scorecard",
        errors,
      })
    : null;
  return evaluateToolHealth({
    tool: { ...tool, pinned },
    repoInfo,
    latestRelease,
    scorecard,
    thresholds,
    nowMs,
    errors,
  });
}

export async function runEcosystemRadar({
  registry,
  fetchFn = globalThis.fetch,
  now = new Date(),
  githubToken = process.env.GITHUB_TOKEN ?? "",
}) {
  validateRegistry(registry);
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
  const findings = [];
  const errors = [];
  const ghHeaders = githubToken ? { Authorization: `Bearer ${githubToken}` } : {};

  for (const runtime of registry.runtimes) {
    const cycles = await safeFetchJson({
      fetchFn,
      url: `${ENDOFLIFE_API_BASE}/${runtime.product}.json`,
      subject: runtime.id,
      source: "endoflife.date",
      errors,
    });
    if (cycles) {
      findings.push(
        ...evaluateRuntimeCycles({ runtime, cycles, thresholds: registry.thresholds, nowMs }),
      );
    }
  }

  for (const tool of registry.tools) {
    findings.push(
      ...(await checkSingleTool({
        tool,
        fetchFn,
        ghHeaders,
        thresholds: registry.thresholds,
        nowMs,
        errors,
      })),
    );
  }

  const report = {
    schemaVersion: 1,
    generatedAt: new Date(nowMs).toISOString(),
    hasFindings: findings.length > 0,
    hasErrors: errors.length > 0,
    checked: { runtimes: registry.runtimes.length, tools: registry.tools.length },
    findings,
    errors,
  };
  report.summaryMarkdown = renderMarkdownReport(report);
  return report;
}

export function parseArguments(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      registry: { default: DEFAULT_REGISTRY_PATH, type: "string" },
      "validate-only": { default: false, type: "boolean" },
      "fail-on-findings": { default: false, type: "boolean" },
      json: { default: false, type: "boolean" },
      markdown: { default: false, type: "boolean" },
      "output-json": { type: "string" },
      "output-markdown": { type: "string" },
    },
    strict: true,
  });
  return {
    registryPath: path.resolve(values.registry),
    validateOnly: values["validate-only"],
    failOnFindings: values["fail-on-findings"],
    json: values.json,
    markdown: values.markdown,
    outputJson: values["output-json"] ? path.resolve(values["output-json"]) : null,
    outputMarkdown: values["output-markdown"] ? path.resolve(values["output-markdown"]) : null,
  };
}

async function main() {
  try {
    const opts = parseArguments(process.argv.slice(2));
    const registry = validateRegistry(
      JSON.parse(await readFile(opts.registryPath, "utf8")),
      opts.registryPath,
    );
    if (opts.validateOnly) {
      process.stdout.write(
        `ecosystem-radar: ${registry.runtimes.length} runtime(s) and ${registry.tools.length} tool(s) valid.\n`,
      );
      return;
    }
    const report = await runEcosystemRadar({ registry });
    if (opts.outputJson) {
      await writeFile(opts.outputJson, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }
    if (opts.outputMarkdown) {
      await writeFile(opts.outputMarkdown, report.summaryMarkdown, "utf8");
    }
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else if (opts.markdown) {
      process.stdout.write(report.summaryMarkdown);
    } else {
      process.stdout.write(
        `ecosystem-radar: checked ${report.checked.runtimes} runtime(s) and ${report.checked.tools} tool(s), ${report.findings.length} finding(s), hasFindings=${String(report.hasFindings)}.\n`,
      );
    }
    if (opts.failOnFindings && report.hasFindings) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`ecosystem-radar: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
  await main();
}
