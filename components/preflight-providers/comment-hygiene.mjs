import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  filterExcludedFiles,
  getRunCheckOption,
  getStandardsRoot,
  isRunCheckEnabled,
  loadRepoAutomation,
} from "./automation-config.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "comment-hygiene";
const PATTERNS_SCRIPT = path.join(
  getStandardsRoot(),
  "components/comment-hygiene/comment-hygiene-patterns.sh",
);
const BINARY_EXT_RE =
  /\.(?:png|jpe?g|gif|ico|webp|pdf|zip|gz|tar|woff2?|ttf|eot|exe|dll|so|dylib)$/iu;
const FINDING_LINE_RE = /^([^\t]+)\t(\d+):([^:]+):(.+)$/u;
const BASH_SCAN_DRIVER = `
set -uo pipefail
source "$1"
shift
for f in "$@"; do
  [[ -f "$f" ]] || continue
  content="$(cat -- "$f" 2>/dev/null)" || continue
  while IFS= read -r hit; do
    [[ -n "$hit" ]] && printf '%s\\t%s\\n' "$f" "$hit"
  done < <(chp::scan_text "$content" || true)
done
`;
const REMEDIATION =
  "Remove temporary markers (FIXME/HACK/XXX/bare TODO) and tracker/PR references from comments, or use TODO(#N) with an issue number.";

function parseExcludePatterns(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter((item) => item.length > 0);
  }
  if (typeof raw === "string") {
    return raw
      .split(/\s+/u)
      .map((item) => item.replace(/^:\(exclude\)/u, "").trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function collectCandidateFiles(repoRoot, files, excludeGlobs) {
  if (!Array.isArray(files)) {
    return [];
  }
  const filtered = filterExcludedFiles(
    files.filter((file) => !BINARY_EXT_RE.test(file)),
    excludeGlobs,
  );
  const existing = [];
  for (const relPath of filtered) {
    try {
      if (lstatSync(path.join(repoRoot, relPath)).isFile()) {
        existing.push(relPath);
      }
    } catch {}
  }
  return existing;
}

export function parseCommentHygieneOutput(stdoutText) {
  const diagnostics = [];
  for (const rawLine of stdoutText.split(/\r?\n/u)) {
    const match = FINDING_LINE_RE.exec(rawLine.trim());
    if (!match) {
      continue;
    }
    const [, file, lineNum, category, token] = match;
    diagnostics.push(
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: category,
        severity: "error",
        file,
        line: Number.parseInt(lineNum, 10),
        message: `Disallowed comment hygiene marker (${category}: ${token}).`,
        remediation: REMEDIATION,
      }),
    );
  }
  return diagnostics;
}

export async function runCommentHygiene({ repoRoot, files, env }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  const automation = loadRepoAutomation(repoRoot);
  if (!isRunCheckEnabled(automation, "commentHygiene")) {
    return [];
  }

  const excludes = parseExcludePatterns(getRunCheckOption(automation, "commentHygieneExclude"));
  const targets = collectCandidateFiles(repoRoot, files, excludes);
  if (targets.length === 0) {
    return [];
  }

  const res = spawnSync("bash", ["-c", BASH_SCAN_DRIVER, "_", PATTERNS_SCRIPT, ...targets], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  if (res.error) {
    if (res.error.code === "ENOENT") {
      return [
        makeDiagnostic({
          checkId: CHECK_ID,
          rule: "tool-unavailable",
          severity: "warning",
          message: "bash is not available on PATH; skipped comment-hygiene scan.",
          remediation: "Install bash on PATH to enable comment-hygiene checks.",
        }),
      ];
    }
    throw res.error;
  }

  return parseCommentHygieneOutput(res.stdout || "");
}
