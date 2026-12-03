#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";

export const DEFAULT_MAX_LINES = 25;
const ALLOW_MARKER_RE = /#[ \t]*inline-run-budget:[ \t]*allow[ \t]+(\S[^\n]*)/i;
const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const ACTION_FILE_RE = /^\.github\/actions\/(?:.+\/)?action\.ya?ml$/;

function countRunLines(scriptText) {
  const trimmed = scriptText.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  if (trimmed.length === 0) {
    return 0;
  }
  return trimmed.split("\n").length;
}

function hasJustifiedAllowComment(stepNode, runNode, sourceLines, runLine) {
  const comments = [
    stepNode?.commentBefore,
    stepNode?.comment,
    runNode?.commentBefore,
    runNode?.comment,
  ]
    .filter((entry) => typeof entry === "string")
    .join("\n");
  if (ALLOW_MARKER_RE.test(comments)) {
    return true;
  }
  if (typeof runNode?.value === "string" && ALLOW_MARKER_RE.test(runNode.value)) {
    return true;
  }
  const start = Math.max(0, runLine - 3);
  const window = sourceLines.slice(start, runLine + 1).join("\n");
  return ALLOW_MARKER_RE.test(window);
}

function walkSteps(stepsNode, { file, maxLines, lineCounter, sourceLines, findings }) {
  if (!isSeq(stepsNode)) {
    return;
  }
  for (const item of stepsNode.items) {
    if (!isMap(item)) {
      continue;
    }
    const parallelNode = item.get("parallel", true);
    if (isSeq(parallelNode)) {
      walkSteps(parallelNode, { file, maxLines, lineCounter, sourceLines, findings });
      continue;
    }
    const runNode = item.get("run", true);
    if (!isScalar(runNode) || typeof runNode.value !== "string") {
      continue;
    }
    const lines = countRunLines(runNode.value);
    if (lines <= maxLines) {
      continue;
    }
    const offset = runNode.range?.[0] ?? item.range?.[0] ?? 0;
    const pos = lineCounter.linePos(offset);
    if (hasJustifiedAllowComment(item, runNode, sourceLines, pos.line)) {
      continue;
    }
    const nameNode = item.get("name", true);
    const stepName =
      isScalar(nameNode) && typeof nameNode.value === "string" ? nameNode.value : "(unnamed step)";
    findings.push({
      rule: "inline-run-budget",
      file,
      line: pos.line,
      step: stepName,
      lines,
      maxLines,
      message: `Step "${stepName}" has ${lines} inline run lines (max ${maxLines}). Extract this script into a co-located file (e.g. .github/scripts/<area>/<name>.sh or .mjs) and invoke it in one line per standards/review/code-quality.md#authoring-hygiene, or justify a narrow exception with "# inline-run-budget: allow <reason>".`,
    });
  }
}

export function checkWorkflowYaml(text, file, { maxLines = DEFAULT_MAX_LINES } = {}) {
  const findings = [];
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter });
  if (doc.errors.length > 0) {
    findings.push({
      rule: "inline-run-unparsable",
      file,
      line: 1,
      step: "",
      lines: 0,
      maxLines,
      message: `Could not parse workflow YAML (${doc.errors[0].message}). Fix YAML syntax before evaluating inline run budgets.`,
    });
    return findings;
  }
  const sourceLines = text.split(/\r?\n/);
  const root = doc.contents;
  if (!isMap(root)) {
    return findings;
  }
  const jobs = root.get("jobs", true);
  if (isMap(jobs)) {
    for (const pair of jobs.items) {
      if (!isMap(pair.value)) {
        continue;
      }
      walkSteps(pair.value.get("steps", true), {
        file,
        maxLines,
        lineCounter,
        sourceLines,
        findings,
      });
    }
  }
  const runs = root.get("runs", true);
  if (isMap(runs)) {
    walkSteps(runs.get("steps", true), { file, maxLines, lineCounter, sourceLines, findings });
  }
  return findings;
}

function isTargetFile(rel) {
  return WORKFLOW_FILE_RE.test(rel) || ACTION_FILE_RE.test(rel);
}

async function listTargetFiles(root, { useGit = true } = {}) {
  if (useGit) {
    try {
      const stdout = execFileSync("git", ["-C", root, "ls-files", "-z", ".github"], {
        encoding: "utf8",
      });
      return stdout
        .split("\0")
        .filter(isTargetFile)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return walkTargetFiles(root);
    }
  }
  return walkTargetFiles(root);
}

async function walkTargetFiles(root) {
  const results = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(root, full).split(path.sep).join("/");
        if (isTargetFile(rel)) {
          results.push(rel);
        }
      }
    }
  }
  await walk(path.join(root, ".github"));
  return results.sort((a, b) => a.localeCompare(b));
}

export async function scanRepository({ root, maxLines = DEFAULT_MAX_LINES, useGit = true }) {
  const files = await listTargetFiles(root, { useGit });
  const findings = [];
  for (const rel of files) {
    const full = path.join(root, rel);
    const stat = await lstat(full);
    if (!stat.isFile()) {
      continue;
    }
    const text = await readFile(full, "utf8");
    findings.push(...checkWorkflowYaml(text, rel, { maxLines }));
  }
  return { filesScanned: files.length, findings };
}

export function parseArguments(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      root: { default: ".", type: "string" },
      "max-lines": { default: String(DEFAULT_MAX_LINES), type: "string" },
      mode: { default: "enforcing", type: "string" },
      json: { default: false, type: "boolean" },
    },
    strict: true,
  });
  const maxLines = Number.parseInt(values["max-lines"], 10);
  if (!Number.isInteger(maxLines) || maxLines < 1) {
    throw new Error(`--max-lines must be a positive integer, got ${values["max-lines"]}`);
  }
  if (!["enforcing", "advisory"].includes(values.mode)) {
    throw new Error(`--mode must be enforcing or advisory, got ${values.mode}`);
  }
  return {
    root: path.resolve(values.root),
    maxLines,
    mode: values.mode,
    json: values.json,
  };
}

async function main() {
  try {
    const { root, maxLines, mode, json } = parseArguments(process.argv.slice(2));
    const { filesScanned, findings } = await scanRepository({ root, maxLines });
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ ok: findings.length === 0 || mode === "advisory", mode, filesScanned, maxLines, findings }, null, 2)}\n`,
      );
    } else if (findings.length === 0) {
      process.stdout.write(
        `inline-run-budget (${mode}): ${filesScanned} workflow/action file(s) scanned, 0 findings (max ${maxLines} lines).\n`,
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
    process.stderr.write(`inline-run-budget: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
