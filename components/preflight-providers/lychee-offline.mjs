import { spawnSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  getRunCheckOption,
  getStandardsRoot,
  isRunCheckEnabled,
  loadRepoAutomation,
} from "./automation-config.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "lychee-offline";
const STANDARDS_LYCHEE_CONFIG = path.join(getStandardsRoot(), "lychee.toml");
const MAX_REPORT_BYTES = 32 * 1024 * 1024;
const MARKDOWN_EXT_RE = /\.md$/iu;
const REMEDIATION = "Fix the broken local link or anchor. See https://lychee.cli.rs/ for details.";

function normalizeExcludePatterns(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter((item) => item.length > 0);
  }
  if (typeof raw === "string") {
    return raw
      .split(/\s+/u)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function filterExistingMarkdownFiles(repoRoot, files) {
  if (files === null) {
    return null;
  }
  const existing = [];
  for (const relPath of files) {
    if (!MARKDOWN_EXT_RE.test(relPath)) {
      continue;
    }
    try {
      if (lstatSync(path.join(repoRoot, relPath)).isFile()) {
        existing.push(relPath);
      }
    } catch {}
  }
  return existing;
}

function normalizeSourcePath(repoRoot, rawSource) {
  if (typeof rawSource !== "string" || rawSource.length === 0) {
    return "";
  }
  const abs = path.isAbsolute(rawSource) ? rawSource : path.resolve(repoRoot, rawSource);
  const rel = path.relative(repoRoot, abs).replaceAll("\\", "/");
  return rel.startsWith("../") ? rawSource.replaceAll("\\", "/") : rel;
}

export function parseLycheeJsonOutput(stdoutText, repoRoot) {
  const trimmed = stdoutText.trim();
  if (trimmed.length === 0) {
    return [];
  }
  const parsed = JSON.parse(trimmed);
  const failMap = parsed?.fail_map ?? parsed?.error_map ?? {};
  const diagnostics = [];
  for (const [source, entries] of Object.entries(failMap)) {
    if (!Array.isArray(entries)) {
      continue;
    }
    const relFile = normalizeSourcePath(repoRoot, source);
    for (const entry of entries) {
      const target = entry?.url ?? "(unknown link)";
      const statusText = entry?.status?.text ?? entry?.status?.details ?? "broken link";
      diagnostics.push(
        makeDiagnostic({
          checkId: CHECK_ID,
          rule: "broken-local-link",
          severity: "error",
          file: relFile,
          message: `Broken offline link '${target}': ${statusText}`,
          remediation: REMEDIATION,
        }),
      );
    }
  }
  return diagnostics;
}

function buildLycheeArgs({ automation, hasLocalConfig, targets }) {
  const args = ["--offline", "--no-progress", "--format", "json"];
  if (existsSync(STANDARDS_LYCHEE_CONFIG)) {
    args.push("--config", STANDARDS_LYCHEE_CONFIG);
  }
  if (hasLocalConfig) {
    args.push("--config", "lychee.toml");
  }
  for (const pattern of normalizeExcludePatterns(
    getRunCheckOption(automation, "lycheeOfflineExclude"),
  )) {
    args.push("--exclude-path", pattern);
  }
  args.push("--");
  args.push(...(targets ?? ["."]));
  return args;
}

function handleLycheeResult(res, repoRoot) {
  if (res.status === 0) {
    return [];
  }
  let diagnostics = [];
  try {
    diagnostics = parseLycheeJsonOutput(res.stdout || "", repoRoot);
  } catch {
    diagnostics = [];
  }
  if (diagnostics.length > 0) {
    return diagnostics;
  }
  const detail = (res.stderr || res.stdout || "").trim() || `lychee exited ${res.status}`;
  return [
    makeDiagnostic({
      checkId: CHECK_ID,
      rule: "lychee-execution-error",
      severity: "error",
      message: detail,
      remediation: REMEDIATION,
    }),
  ];
}

export async function runLycheeOffline({ repoRoot, files, env }) {
  const automation = loadRepoAutomation(repoRoot);
  const hasLocalConfig = existsSync(path.join(repoRoot, "lychee.toml"));
  if ((!automation.present && !hasLocalConfig) || !isRunCheckEnabled(automation, "lycheeOffline")) {
    return [];
  }

  const targets = filterExistingMarkdownFiles(repoRoot, files);
  if (Array.isArray(targets) && targets.length === 0) {
    return [];
  }

  const args = buildLycheeArgs({ automation, hasLocalConfig, targets });
  const res = spawnSync("lychee", args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: MAX_REPORT_BYTES,
  });
  if (res.error) {
    if (res.error.code === "ENOENT") {
      return [
        makeDiagnostic({
          checkId: CHECK_ID,
          rule: "tool-unavailable",
          severity: "warning",
          message: "lychee is not installed on PATH; skipped offline markdown link check.",
          remediation:
            "Install lychee (https://lychee.cli.rs/installation/) for local link parity.",
        }),
      ];
    }
    throw res.error;
  }

  return handleLycheeResult(res, repoRoot);
}
