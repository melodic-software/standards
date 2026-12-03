#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const CODEPOINT_RULES = [
  { start: 0x0000, end: 0x0000, category: "nul-byte" },
  { start: 0x061c, end: 0x061c, category: "bidi-control" },
  { start: 0x200b, end: 0x200f, category: "zero-width-mark" },
  { start: 0x202a, end: 0x202e, category: "bidi-override" },
  { start: 0x2060, end: 0x2064, category: "zero-width-invisible" },
  { start: 0x2066, end: 0x2069, category: "bidi-isolate" },
  { start: 0xfe00, end: 0xfe0f, category: "variation-selector" },
  { start: 0xfeff, end: 0xfeff, category: "bom-or-zwnbsp" },
  { start: 0xe0000, end: 0xe007f, category: "unicode-tag" },
  { start: 0xe0100, end: 0xe01ef, category: "variation-selector-supplement" },
];

const BINARY_EXTENSIONS = new Set([
  ".bin",
  ".db",
  ".dll",
  ".dylib",
  ".exe",
  ".gif",
  ".gz",
  ".ico",
  ".jpeg",
  ".jpg",
  ".mov",
  ".mp3",
  ".mp4",
  ".otf",
  ".pdf",
  ".png",
  ".so",
  ".sqlite",
  ".tar",
  ".tgz",
  ".ttf",
  ".wasm",
  ".wav",
  ".webp",
  ".woff",
  ".woff2",
  ".zip",
]);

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

export function decodeBuffer(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.toString("utf16le");
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer);
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  return buffer.toString("utf8");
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
    if (BINARY_EXTENSIONS.has(path.extname(relPath).toLowerCase())) {
      continue;
    }
    const fullPath = path.resolve(root, relPath);
    let stats;
    try {
      stats = await lstat(fullPath);
    } catch (error) {
      if (error.code === "ENOENT") {
        continue;
      }
      throw error;
    }
    if (!stats.isFile()) {
      continue;
    }
    const buffer = await readFile(fullPath);
    findings.push(...scanText(decodeBuffer(buffer), relPath));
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
