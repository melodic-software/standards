#!/usr/bin/env node

import { readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { formatPrContractText } from "../pr-convention-policy/describe-contract.mjs";
import { PROFILES, PreflightConfigurationError } from "./contracts.mjs";
import { defaultRegistry } from "./registry.mjs";
import { runDescribe, runPrPreflightCheck, runRepoPreflightChecks } from "./runner.mjs";

const HELP_TEXT = `Usage:
  repo-preflight describe [--repo <dir>] [--json]
  repo-preflight pr (--title <title> | --title-file <path>) [--body <body> | --body-file <path> | --stdin] [--repo <dir>] [--json]
  repo-preflight check [--repo <dir>] [--changed | --all] [--base <ref>] [--profile fast|full] [--only <id,...>] [--skip <id,...>] [--visibility public|private] [--json]

Exit codes:
  0  Passed (zero error diagnostics)
  1  One or more error diagnostics
  2  Invalid usage or configuration error
`;

function parseCommaList(values) {
  if (!Array.isArray(values)) {
    return [];
  }
  return values
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function formatDiagnosticsText(diagnostics) {
  const lines = [];
  for (const item of diagnostics) {
    const location = item.file ? `${item.file}${item.line ? `:${item.line}` : ""}: ` : "";
    lines.push(`[${item.severity}] (${item.checkId}) ${location}${item.message}`);
    if (item.remediation) {
      lines.push(`  remediation: ${item.remediation}`);
    }
  }
  return lines;
}

function formatDescribeText(report) {
  const lines = [];
  if (report.prContract) {
    lines.push(
      formatPrContractText({
        repoRoot: report.repoRoot,
        contract: report.prContract,
      }).trimEnd(),
    );
  }
  lines.push("", "Preflight checks:");
  for (const check of report.checks) {
    lines.push(
      `  - ${check.id} [profiles: ${check.profiles.join(", ")}] [surfaces: ${check.surfaces.join(", ")}]: ${check.summary}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function formatCheckText(report) {
  const lines = formatDiagnosticsText(report.diagnostics);
  const summaryCounts = { passed: 0, failed: 0, skipped: 0 };
  for (const check of report.checks) {
    summaryCounts[check.status] += 1;
  }
  lines.push(
    `repo-preflight (${report.profile}, ${report.targetFileCount} file(s), ${report.durationMs}ms): ${summaryCounts.passed} passed, ${summaryCounts.failed} failed, ${summaryCounts.skipped} skipped.`,
  );
  for (const check of report.checks) {
    if (check.status === "skipped" && check.skipReason === "capability-unavailable") {
      lines.push(
        `  skipped ${check.checkId} (${check.skipReason}): ${check.remediation || "capability unavailable"}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

function parseDescribeCommand(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      help: { default: false, short: "h", type: "boolean" },
      json: { default: false, type: "boolean" },
      repo: { type: "string" },
    },
    strict: true,
  });
  return {
    subcommand: "describe",
    help: values.help,
    json: values.json,
    repoRoot: values.repo ?? process.cwd(),
  };
}

function parsePrCommand(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      body: { type: "string" },
      "body-file": { type: "string" },
      help: { default: false, short: "h", type: "boolean" },
      json: { default: false, type: "boolean" },
      repo: { type: "string" },
      stdin: { default: false, type: "boolean" },
      title: { type: "string" },
      "title-file": { type: "string" },
    },
    strict: true,
  });
  if (values.help) {
    return { subcommand: "pr", help: true, json: values.json };
  }
  const bodySources = [
    values.body !== undefined,
    values["body-file"] !== undefined,
    values.stdin,
  ].filter(Boolean).length;
  if (bodySources > 1) {
    throw new PreflightConfigurationError("Pass at most one of --body, --body-file, or --stdin.");
  }
  if (values.title !== undefined && values["title-file"] !== undefined) {
    throw new PreflightConfigurationError("Pass at most one of --title or --title-file.");
  }
  const title =
    values["title-file"] === undefined
      ? values.title
      : readFileSync(values["title-file"], "utf8").trim();
  if (title === undefined) {
    throw new PreflightConfigurationError("--title or --title-file is required for 'pr'.");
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
    subcommand: "pr",
    help: false,
    json: values.json,
    repoRoot: values.repo ?? process.cwd(),
    title,
    body,
  };
}

function parseCheckCommand(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      all: { default: false, type: "boolean" },
      base: { type: "string" },
      changed: { default: false, type: "boolean" },
      help: { default: false, short: "h", type: "boolean" },
      json: { default: false, type: "boolean" },
      only: { default: [], multiple: true, type: "string" },
      profile: { default: "fast", type: "string" },
      repo: { type: "string" },
      skip: { default: [], multiple: true, type: "string" },
      visibility: { default: "private", type: "string" },
    },
    strict: true,
  });
  if (values.help) {
    return { subcommand: "check", help: true, json: values.json };
  }
  if (values.all && values.changed) {
    throw new PreflightConfigurationError("Pass at most one of --changed or --all.");
  }
  if (!PROFILES.includes(values.profile)) {
    throw new PreflightConfigurationError(
      `--profile must be one of ${PROFILES.join(", ")}, got "${values.profile}".`,
    );
  }
  if (!["public", "private"].includes(values.visibility)) {
    throw new PreflightConfigurationError(
      `--visibility must be public or private, got "${values.visibility}".`,
    );
  }
  return {
    subcommand: "check",
    help: false,
    json: values.json,
    repoRoot: values.repo ?? process.cwd(),
    changed: !values.all,
    baseRef: values.base ?? "",
    profile: values.profile,
    only: parseCommaList(values.only),
    skip: parseCommaList(values.skip),
    visibility: values.visibility,
  };
}

export function parseCliArgs(argv) {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    return { help: true, json: false };
  }
  const [subcommand, ...rest] = argv;
  try {
    switch (subcommand) {
      case "describe":
        return parseDescribeCommand(rest);
      case "pr":
        return parsePrCommand(rest);
      case "check":
        return parseCheckCommand(rest);
      default:
        throw new PreflightConfigurationError(
          `Unknown subcommand "${subcommand}". Expected describe, pr, or check.`,
        );
    }
  } catch (error) {
    if (error instanceof PreflightConfigurationError) {
      throw error;
    }
    throw new PreflightConfigurationError(error instanceof Error ? error.message : String(error));
  }
}

function dispatchDescribe(options, io, registry) {
  const report = runDescribe({ repoRoot: options.repoRoot, registry });
  io.stdout.write(
    options.json ? `${JSON.stringify(report, null, 2)}\n` : formatDescribeText(report),
  );
  return 0;
}

async function dispatchPr(options, io, registry) {
  const report = await runPrPreflightCheck({
    repoRoot: options.repoRoot,
    title: options.title,
    body: options.body,
    registry,
  });
  if (options.json) {
    io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (report.ok) {
    io.stdout.write(`repo-preflight pr: ok (0 findings, ${report.durationMs}ms)\n`);
  } else {
    io.stderr.write(`${formatDiagnosticsText(report.diagnostics).join("\n")}\n`);
  }
  return report.ok ? 0 : 1;
}

async function dispatchCheck(options, io, registry) {
  const report = await runRepoPreflightChecks({
    repoRoot: options.repoRoot,
    changed: options.changed,
    baseRef: options.baseRef,
    profile: options.profile,
    only: options.only,
    skip: options.skip,
    visibility: options.visibility,
    registry,
  });
  if (options.json) {
    io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.ok ? 0 : 1;
  }
  const output = formatCheckText(report);
  const stream = report.ok ? io.stdout : io.stderr;
  stream.write(output);
  return report.ok ? 0 : 1;
}

export async function main(
  argv = process.argv.slice(2),
  io = { stdout: process.stdout, stderr: process.stderr },
  registry = defaultRegistry,
) {
  let options;
  try {
    options = parseCliArgs(argv);
    if (options.help) {
      io.stdout.write(HELP_TEXT);
      return 0;
    }
    if (options.subcommand === "describe") {
      return dispatchDescribe(options, io, registry);
    }
    if (options.subcommand === "pr") {
      return await dispatchPr(options, io, registry);
    }
    return await dispatchCheck(options, io, registry);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options?.json) {
      io.stdout.write(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    } else {
      io.stderr.write(`repo-preflight: error: ${message}\n`);
    }
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main();
}
