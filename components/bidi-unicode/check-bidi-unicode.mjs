#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const CODEPOINT_RULES = Object.freeze([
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
]);

const BLOCKED_CODE_POINT = new RegExp(
  `[${CODEPOINT_RULES.map(({ start, end }) => `\\u{${start.toString(16)}}-\\u{${end.toString(16)}}`).join("")}]`,
  "u",
);
const SCAN_BATCH_SIZE = 32;

const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });

export const BINARY_EXTENSIONS = new Set([
  ".7z",
  ".a",
  ".avif",
  ".bin",
  ".bmp",
  ".bz2",
  ".class",
  ".db",
  ".deb",
  ".dll",
  ".dmg",
  ".doc",
  ".docx",
  ".dylib",
  ".ear",
  ".eot",
  ".exe",
  ".gif",
  ".gz",
  ".heic",
  ".ico",
  ".idx",
  ".jar",
  ".jpeg",
  ".jpg",
  ".lib",
  ".lockb",
  ".mov",
  ".mp3",
  ".mp4",
  ".msi",
  ".nupkg",
  ".o",
  ".obj",
  ".odp",
  ".ods",
  ".odt",
  ".otf",
  ".pack",
  ".parquet",
  ".pb",
  ".pdb",
  ".pdf",
  ".pkg",
  ".pkl",
  ".png",
  ".ppt",
  ".pptx",
  ".pyc",
  ".pyo",
  ".rar",
  ".rpm",
  ".snupkg",
  ".so",
  ".sqlite",
  ".tar",
  ".tgz",
  ".tif",
  ".tiff",
  ".ttf",
  ".war",
  ".wasm",
  ".wav",
  ".webp",
  ".whl",
  ".woff",
  ".woff2",
  ".xls",
  ".xlsx",
  ".xz",
  ".zip",
  ".zst",
]);

export const TEXT_EXTENSIONS = new Set([
  ".adoc",
  ".ascx",
  ".ashx",
  ".asmx",
  ".aspx",
  ".astro",
  ".bash",
  ".bat",
  ".bib",
  ".bicep",
  ".c",
  ".cc",
  ".cfg",
  ".cjs",
  ".clj",
  ".cljs",
  ".cmake",
  ".cmd",
  ".code-workspace",
  ".conf",
  ".config",
  ".cpp",
  ".cs",
  ".cshtml",
  ".csproj",
  ".css",
  ".csv",
  ".csx",
  ".cts",
  ".cue",
  ".cxx",
  ".dart",
  ".diff",
  ".dockerfile",
  ".ejs",
  ".elm",
  ".env",
  ".erb",
  ".erl",
  ".ex",
  ".exs",
  ".fish",
  ".fs",
  ".fsproj",
  ".fsx",
  ".go",
  ".gql",
  ".gradle",
  ".graphql",
  ".groovy",
  ".h",
  ".hbs",
  ".hcl",
  ".hh",
  ".hpp",
  ".hrl",
  ".hs",
  ".htm",
  ".html",
  ".http",
  ".hxx",
  ".ini",
  ".ipynb",
  ".j2",
  ".java",
  ".jinja",
  ".jinja2",
  ".js",
  ".json",
  ".json5",
  ".jsonc",
  ".jsonl",
  ".jsx",
  ".kt",
  ".kts",
  ".less",
  ".liquid",
  ".lock",
  ".lua",
  ".m",
  ".markdown",
  ".master",
  ".md",
  ".mdc",
  ".mdx",
  ".mjs",
  ".mk",
  ".ml",
  ".mli",
  ".mm",
  ".mod",
  ".mts",
  ".mustache",
  ".nim",
  ".nix",
  ".nuspec",
  ".org",
  ".patch",
  ".pbxproj",
  ".php",
  ".pl",
  ".plist",
  ".pm",
  ".prompt",
  ".properties",
  ".props",
  ".proto",
  ".ps1",
  ".psd1",
  ".psm1",
  ".py",
  ".pyi",
  ".r",
  ".rake",
  ".razor",
  ".rb",
  ".rego",
  ".resx",
  ".rs",
  ".rst",
  ".rules",
  ".sass",
  ".sbt",
  ".scala",
  ".scss",
  ".sh",
  ".sln",
  ".slnx",
  ".sql",
  ".sum",
  ".sv",
  ".svelte",
  ".svg",
  ".swift",
  ".targets",
  ".tex",
  ".tf",
  ".tfvars",
  ".tmpl",
  ".toml",
  ".ts",
  ".tsv",
  ".tsx",
  ".txt",
  ".v",
  ".vb",
  ".vbhtml",
  ".vbproj",
  ".vhd",
  ".vhdl",
  ".vue",
  ".wiki",
  ".wxs",
  ".xaml",
  ".xcconfig",
  ".xml",
  ".xsd",
  ".xsl",
  ".yaml",
  ".yml",
  ".zig",
  ".zsh",
]);

export const TEXT_BASENAMES = new Set([
  ".aiderignore",
  ".bash_profile",
  ".bashrc",
  ".clineignore",
  ".clinerules",
  ".cshrc",
  ".cursorignore",
  ".cursorrules",
  ".dockerignore",
  ".editorconfig",
  ".env",
  ".envrc",
  ".eslintrc",
  ".exrc",
  ".gitattributes",
  ".gitignore",
  ".gitmodules",
  ".go-version",
  ".inputrc",
  ".kshrc",
  ".node-version",
  ".npmignore",
  ".npmrc",
  ".nvmrc",
  ".prettierrc",
  ".profile",
  ".python-version",
  ".ruby-version",
  ".screenrc",
  ".tcshrc",
  ".tmux.conf",
  ".tool-versions",
  ".vimrc",
  ".windsurfrules",
  ".zprofile",
  ".zshenv",
  ".zshrc",
  "agents",
  "authors",
  "brewfile",
  "changelog",
  "claude",
  "codeowners",
  "containerfile",
  "copying",
  "dockerfile",
  "gemfile",
  "jenkinsfile",
  "justfile",
  "license",
  "makefile",
  "notice",
  "procfile",
  "rakefile",
  "readme",
  "vagrantfile",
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

export function hasUtf16Bom(buffer) {
  return (
    buffer.length >= 2 &&
    ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff))
  );
}

export function isValidUtf8(buffer) {
  try {
    UTF8_FATAL_DECODER.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

export function isKnownTextPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext.length > 0) {
    return TEXT_EXTENSIONS.has(ext);
  }
  return TEXT_BASENAMES.has(path.basename(filePath).toLowerCase());
}

export function decodeBuffer(buffer) {
  if (!hasUtf16Bom(buffer)) {
    return buffer.toString("utf8");
  }
  const even = buffer.subarray(0, buffer.length - (buffer.length % 2));
  const littleEndian = buffer[0] === 0xff ? even : Buffer.from(even).swap16();
  return littleEndian.toString("utf16le");
}

export function scanText(text, filePath) {
  if (!BLOCKED_CODE_POINT.test(text)) {
    return [];
  }
  const findings = [];
  let line = 1;
  let column = 1;
  for (const char of text) {
    const codePoint = char.codePointAt(0);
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

async function scanFile(root, relPath, gitBinaryPaths) {
  if (BINARY_EXTENSIONS.has(path.extname(relPath).toLowerCase())) {
    return [];
  }
  const knownText = isKnownTextPath(relPath);
  if (!knownText && gitBinaryPaths.has(relPath)) {
    return [];
  }
  const fullPath = path.resolve(root, relPath);
  const stats = await lstat(fullPath);
  if (!stats.isFile()) {
    return [];
  }
  const buffer = await readFile(fullPath);
  const findings = scanText(decodeBuffer(buffer), relPath);
  if (!knownText && !hasUtf16Bom(buffer) && !isValidUtf8(buffer)) {
    findings.push({
      file: relPath,
      line: 1,
      column: 1,
      codePoint: "non-UTF-8",
      category: "unclassified-non-utf8",
    });
  }
  return findings;
}

export async function scanFiles(root, relativePaths, options = {}) {
  const gitBinaryPaths = options.gitBinaryPaths ?? new Set();
  const findings = [];
  for (let start = 0; start < relativePaths.length; start += SCAN_BATCH_SIZE) {
    const batch = relativePaths.slice(start, start + SCAN_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map((relPath) => scanFile(root, relPath, gitBinaryPaths)),
    );
    for (const result of results) {
      if (result.status === "rejected") {
        throw result.reason;
      }
      findings.push(result.value);
    }
  }
  return findings.flat();
}

export function parseNullDelimitedPaths(buffer) {
  const paths = [];
  let start = 0;
  for (let i = 0; i <= buffer.length; i += 1) {
    if (i < buffer.length && buffer[i] !== 0) {
      continue;
    }
    if (i > start) {
      const slice = buffer.subarray(start, i);
      try {
        paths.push(UTF8_FATAL_DECODER.decode(slice));
      } catch (error) {
        throw new Error(
          `Tracked file path is not valid UTF-8 (${slice.toString("hex")}): ${error.message}`,
        );
      }
    }
    start = i + 1;
  }
  return paths;
}

function gitTreeExists(root, ref) {
  if (!ref || ref.startsWith("-")) {
    return false;
  }
  try {
    execFileSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", `${ref}^{tree}`], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

export function resolveTrustedAttrSource(root, explicitRef = null) {
  if (explicitRef !== null) {
    if (!gitTreeExists(root, explicitRef)) {
      throw new Error(`--attr-source ref does not resolve to a git tree: ${explicitRef}`);
    }
    return explicitRef;
  }
  const baseRef = process.env.GITHUB_BASE_REF;
  if (baseRef) {
    const remoteBase = `origin/${baseRef}`;
    return gitTreeExists(root, remoteBase) ? remoteBase : null;
  }
  return gitTreeExists(root, "origin/HEAD") ? "origin/HEAD" : null;
}

export function listGitBinaryPaths(root, relativePaths, attrSource) {
  if (!attrSource || attrSource.startsWith("-")) {
    return new Set();
  }
  const candidates = relativePaths.filter(
    (relPath) =>
      !BINARY_EXTENSIONS.has(path.extname(relPath).toLowerCase()) && !isKnownTextPath(relPath),
  );
  if (candidates.length === 0) {
    return new Set();
  }
  const output = execFileSync(
    "git",
    ["-C", root, "check-attr", `--source=${attrSource}`, "-z", "--stdin", "text"],
    {
      input: Buffer.from(`${candidates.join("\0")}\0`, "utf8"),
      encoding: "buffer",
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  const tokens = parseNullDelimitedPaths(output);
  const binaryPaths = new Set();
  for (let i = 0; i + 2 < tokens.length; i += 3) {
    if (tokens[i + 1] === "text" && tokens[i + 2] === "unset") {
      binaryPaths.add(tokens[i]);
    }
  }
  return binaryPaths;
}

function listTrackedFiles(root) {
  const output = execFileSync("git", ["-C", root, "ls-files", "-z"], {
    encoding: "buffer",
    maxBuffer: 32 * 1024 * 1024,
  });
  return parseNullDelimitedPaths(output);
}

export function formatFinding(finding) {
  if (finding.category === "unclassified-non-utf8") {
    return `${finding.file}:${finding.line}:${finding.column} ${finding.codePoint} (${finding.category}): file is not valid UTF-8 and not declared binary; fix encoding, mark binary in .gitattributes on the default branch, or add extension to BINARY_EXTENSIONS`;
  }
  return `${finding.file}:${finding.line}:${finding.column} ${finding.codePoint} (${finding.category}): remove invisible or bidirectional Unicode character (MITRE ATLAS AML.CS0041)`;
}

async function main(argv) {
  let root = process.cwd();
  let explicitAttrSource = null;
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
    if (argv[i] === "--attr-source") {
      const value = argv[i + 1];
      if (!value) {
        process.stderr.write("error: --attr-source requires a git ref\n");
        return 2;
      }
      explicitAttrSource = value;
      i += 1;
      continue;
    }
    explicitFiles.push(argv[i]);
  }
  const files = explicitFiles.length > 0 ? explicitFiles : listTrackedFiles(root);
  const attrSource = resolveTrustedAttrSource(root, explicitAttrSource);
  const gitBinaryPaths = listGitBinaryPaths(root, files, attrSource);
  const findings = await scanFiles(root, files, { gitBinaryPaths });
  for (const finding of findings) {
    process.stderr.write(`${formatFinding(finding)}\n`);
  }
  return findings.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
