#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const MODULE_DIR = import.meta.dirname;
export const DEFAULT_REGISTRY_PATH = path.join(MODULE_DIR, "tools.json");

const ENDOFLIFE_API_BASE = "https://endoflife.date/api";
const GITHUB_API_BASE = "https://api.github.com/repos";
const SCORECARD_API_BASE = "https://api.securityscorecards.dev/projects/github.com";
const MS_PER_DAY = 86_400_000;
const DAYS_PER_MONTH = 30.4375;

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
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

function validateRuntimeList(runtimes, location) {
  if (!Array.isArray(runtimes) || runtimes.length === 0) {
    throw new Error(`${location}: runtimes must be a non-empty array`);
  }
  const seen = new Set();
  for (const rt of runtimes) {
    const valid =
      rt &&
      typeof rt.id === "string" &&
      !seen.has(rt.id) &&
      typeof rt.product === "string" &&
      CYCLE_RE.test(rt.pinnedCycle ?? "") &&
      typeof rt.checkNewLts === "boolean";
    if (!valid) {
      throw new Error(`${location}: invalid runtime entry ${JSON.stringify(rt?.id)}`);
    }
    seen.add(rt.id);
  }
}

function validateToolList(tools, location) {
  if (!Array.isArray(tools) || tools.length === 0) {
    throw new Error(`${location}: tools must be a non-empty array`);
  }
  const seen = new Set();
  for (const tool of tools) {
    const valid =
      tool &&
      typeof tool.id === "string" &&
      !seen.has(tool.id) &&
      REPO_RE.test(tool.repo ?? "") &&
      Boolean(parseVersionTuple(tool.pinnedVersion)) &&
      ["platform", "third-party"].includes(tool.tier) &&
      typeof tool.scorecardCheck === "boolean";
    if (!valid) {
      throw new Error(`${location}: invalid tool entry ${JSON.stringify(tool?.id)}`);
    }
    seen.add(tool.id);
  }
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
  validateRuntimeList(registry.runtimes, location);
  validateToolList(registry.tools, location);
  return registry;
}

async function fetchJson(fetchFn, url, headers = {}) {
  const response = await fetchFn(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "melodic-software-ecosystem-radar",
      ...headers,
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${String(response.status)} for ${url}`);
  }
  return response.json();
}

function monthsBetween(earlierMs, laterMs) {
  return (laterMs - earlierMs) / (MS_PER_DAY * DAYS_PER_MONTH);
}

function isEolPassed(eolValue, nowMs) {
  if (typeof eolValue === "boolean") return eolValue;
  if (typeof eolValue !== "string") return false;
  const parsed = Date.parse(eolValue);
  return Number.isFinite(parsed) && parsed <= nowMs;
}

function makeFinding({ signal, severity, subject, label, pinned, detail }) {
  return { signal, severity, subject, label, pinned, detail };
}

function evaluateCurrentCycleEol(runtime, current, thresholds, nowMs) {
  if (!current) {
    return [
      makeFinding({
        signal: "runtime-cycle-missing",
        severity: "warning",
        subject: runtime.id,
        label: runtime.label,
        pinned: runtime.pinnedCycle,
        detail: `${runtime.label} cycle ${runtime.pinnedCycle} was not found in endoflife.date/${runtime.product}; verify pinnedCycle label.`,
      }),
    ];
  }
  if (typeof current.eol === "boolean") {
    if (!current.eol) return [];
    return [
      makeFinding({
        signal: "runtime-eol",
        severity: "error",
        subject: runtime.id,
        label: runtime.label,
        pinned: runtime.pinnedCycle,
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
      makeFinding({
        signal: "runtime-eol",
        severity: "error",
        subject: runtime.id,
        label: runtime.label,
        pinned: runtime.pinnedCycle,
        detail: `${runtime.label} ${runtime.pinnedCycle} reached EOL on ${current.eol}.`,
      }),
    ];
  }
  if (remainingMonths <= thresholds.eolWarningMonths) {
    return [
      makeFinding({
        signal: "runtime-eol-soon",
        severity: "warning",
        subject: runtime.id,
        label: runtime.label,
        pinned: runtime.pinnedCycle,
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
    .filter((entry) => Boolean(entry.lts) && !isEolPassed(entry.eol, nowMs))
    .map((entry) => ({ entry, tuple: parseVersionTuple(entry.cycle) }))
    .filter((item) => item.tuple && compareVersionTuples(item.tuple, pinnedTuple) > 0)
    .sort((a, b) => compareVersionTuples(b.tuple, a.tuple));
  if (newerLts.length === 0) return [];
  const newest = newerLts[0].entry;
  return [
    makeFinding({
      signal: "runtime-new-lts",
      severity: "info",
      subject: runtime.id,
      label: runtime.label,
      pinned: runtime.pinnedCycle,
      detail: `Newer ${runtime.label} LTS cycle ${String(newest.cycle)} is available (pinned: ${runtime.pinnedCycle}).`,
    }),
  ];
}

export function evaluateRuntimeCycles({ runtime, cycles, thresholds, nowMs }) {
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
      makeFinding({
        signal: "tool-archived",
        severity: "error",
        subject: tool.id,
        label: tool.label,
        pinned: tool.pinnedVersion,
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
          makeFinding({
            signal: "tool-stale",
            severity: "warning",
            subject: tool.id,
            label: tool.label,
            pinned: tool.pinnedVersion,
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
  const pinnedTuple = parseVersionTuple(tool.pinnedVersion);
  const latestTuple = parseVersionTuple(latestRelease.tag_name);
  if (!latestTuple) {
    errors?.push({
      subject: tool.id,
      source: "github-release-tag",
      message: `Unparseable release tag ${JSON.stringify(latestRelease.tag_name)}`,
    });
    return [];
  }
  if (!pinnedTuple || latestTuple[0] <= pinnedTuple[0]) return [];
  return [
    makeFinding({
      signal: "tool-major-jump",
      severity: "warning",
      subject: tool.id,
      label: tool.label,
      pinned: tool.pinnedVersion,
      detail: `${tool.label} released major version ${String(latestRelease.tag_name)} (pinned: ${tool.pinnedVersion}).`,
    }),
  ];
}

function evaluateScorecard(tool, scorecard, thresholds) {
  if (!tool.scorecardCheck || !scorecard || typeof scorecard.score !== "number") return [];
  if (scorecard.score >= thresholds.minScorecardScore) return [];
  return [
    makeFinding({
      signal: "tool-low-scorecard",
      severity: "warning",
      subject: tool.id,
      label: tool.label,
      pinned: tool.pinnedVersion,
      detail: `${tool.label} (${tool.repo}) OpenSSF Scorecard is ${scorecard.score.toFixed(1)}/10 (threshold >= ${String(thresholds.minScorecardScore)}).`,
    }),
  ];
}

export function evaluateToolHealth({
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
    tool,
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
