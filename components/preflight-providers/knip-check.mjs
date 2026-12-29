import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { isRunCheckEnabled, loadRepoAutomation } from "./automation-config.mjs";
import { makeDiagnostic, makeNotCheckedDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "knip";
const KNIP_ISSUE_GROUPS = ["exports", "types", "duplicates", "dependencies", "devDependencies"];
const REMEDIATION =
  "Remove unused files, dependencies, or exports reported by knip (or update knip.json if intentionally public).";

function resolveKnipBin(repoRoot) {
  const localBin = path.join(repoRoot, "node_modules/.bin/knip");
  return existsSync(localBin) ? localBin : "knip";
}

function collectIssueDiagnostics(issue) {
  const diagnostics = [];
  const file = issue?.file ?? "";
  for (const group of KNIP_ISSUE_GROUPS) {
    const entries = issue?.[group];
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries) {
      const name = typeof entry === "string" ? entry : (entry?.name ?? "(unknown)");
      const line = typeof entry === "object" ? entry?.line : undefined;
      diagnostics.push(
        makeDiagnostic({
          checkId: CHECK_ID,
          rule: `unused-${group}`,
          severity: "error",
          file,
          line,
          message: `Unused ${group}: ${name}`,
          remediation: REMEDIATION,
        }),
      );
    }
  }
  return diagnostics;
}

export function parseKnipJsonOutput(stdoutText) {
  const trimmed = stdoutText.trim();
  if (trimmed.length === 0) {
    return [];
  }
  const parsed = JSON.parse(trimmed);
  const diagnostics = [];
  for (const unusedFile of parsed?.files ?? []) {
    diagnostics.push(
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: "unused-file",
        severity: "error",
        file: unusedFile,
        message: `Unused file: ${unusedFile}`,
        remediation: REMEDIATION,
      }),
    );
  }
  for (const issue of parsed?.issues ?? []) {
    diagnostics.push(...collectIssueDiagnostics(issue));
  }
  return diagnostics;
}

export async function runKnipCheck({ repoRoot, files, env }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  if (!existsSync(path.join(repoRoot, "package.json"))) {
    return [];
  }
  const automation = loadRepoAutomation(repoRoot);
  if (!isRunCheckEnabled(automation, "knip")) {
    return [];
  }

  const bin = resolveKnipBin(repoRoot);
  const res = spawnSync(bin, ["--reporter", "json"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  if (res.error) {
    if (res.error.code === "ENOENT") {
      return [
        makeNotCheckedDiagnostic({
          checkId: CHECK_ID,
          message: "knip is not installed locally; skipped unused export/dependency check.",
          remediation:
            "Install it: npm ci if package.json lists knip, otherwise npm install --global knip",
        }),
      ];
    }
    throw res.error;
  }

  if (res.status === 0) {
    return [];
  }
  let diagnostics = [];
  try {
    diagnostics = parseKnipJsonOutput(res.stdout || "");
  } catch {
    diagnostics = [];
  }
  if (diagnostics.length > 0) {
    return diagnostics;
  }
  return [
    makeDiagnostic({
      checkId: CHECK_ID,
      rule: "knip-execution-error",
      severity: "error",
      message: (res.stderr || res.stdout || "").trim() || `knip exited ${res.status}`,
      remediation: REMEDIATION,
    }),
  ];
}
