#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const CODEPOINT_RULES = [
  { start: 0x202a, end: 0x202e, category: "bidi-override" },
  { start: 0x2066, end: 0x2069, category: "bidi-isolate" },
  { start: 0x200b, end: 0x200f, category: "zero-width-mark" },
  { start: 0xfeff, end: 0xfeff, category: "bom-or-zwnbsp" },
  { start: 0xe0000, end: 0xe007f, category: "unicode-tag" },
];

export function classifyCodePoint(codePoint) {
  for (const rule of CODEPOINT_RULES) {
    if (codePoint >= rule.start && codePoint <= rule.end) {
      return rule.category;
    }
  }
  return null;
}

export function formatCodePoint(codePoint) {
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
}

export function scanText(text, filePath) {
  const findings = [];
  let line = 1;
  let column = 1;
  for (const char of text) {
    const codePoint = char.codePointAt(0);
    if (codePoint === undefined) {
      continue;
    }
    if (char === "\n") {
      line += 1;
      column = 1;
      continue;
    }
    const category = classifyCodePoint(codePoint);
    if (category !== null) {
      findings.push({
        file: filePath,
        line,
        column,
        codePoint: formatCodePoint(codePoint),
        category,
      });
    }
    column += 1;
  }
  return findings;
}

export async function scanFiles(root, relativePaths) {
  const findings = [];
  for (const relPath of relativePaths) {
    const fullPath = path.resolve(root, relPath);
    const buffer = await readFile(fullPath);
    if (buffer.includes(0)) {
      continue;
    }
    findings.push(...scanText(buffer.toString("utf8"), relPath));
  }
  return findings;
}

function listTrackedFiles(root) {
  const output = execFileSync("git", ["-C", root, "ls-files", "-z"], {
    encoding: "buffer",
    maxBuffer: 32 * 1024 * 1024,
  });
  return output
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry.length > 0);
}

export function formatFinding(finding) {
  return `${finding.file}:${finding.line}:${finding.column} ${finding.codePoint} (${finding.category}): remove invisible or bidirectional Unicode character (MITRE ATLAS AML.CS0041)`;
}

async function main(argv) {
  let root = process.cwd();
  const explicitFiles = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--root") {
      const value = argv[i + 1];
      if (!value) {
        process.stderr.write("error: --root requires a directory path\n");
        return 2;
      }
      root = path.resolve(value);
      i += 1;
      continue;
    }
    explicitFiles.push(argv[i]);
  }
  const files = explicitFiles.length > 0 ? explicitFiles : listTrackedFiles(root);
  const findings = await scanFiles(root, files);
  for (const finding of findings) {
    process.stderr.write(`${formatFinding(finding)}\n`);
  }
  return findings.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
