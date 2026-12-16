#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const CODE_AND_WORKFLOW_EXT_RE = /\.(?:mjs|cjs|js|ts|tsx|py|sh|ps1|go|cs|ya?ml)$/;
const SKIP_PATH_RE =
  /(?:^|\/)(?:node_modules|fixtures|components\/trusted-actors|components\/no-magic-ids|shared\/kernel\/domain-values\.ts|package-lock\.json|packages\.lock\.json|pnpm-lock\.yaml|yarn\.lock)(?:\/|$)|\.(?:min|iife)\.(?:m|c)?js$/;
const TEST_PATH_RE =
  /(?:^|\/)(?:(?:tests?|evals)\/|test_[^/]+\.py$)|(?:\.test\.[^/]+|_test\.(?:py|go|sh|mjs|cjs|js|ts))$/;
const ALLOW_MARKER_RE = /magic-id:[ \t]*allow[ \t]+(\S[^\n]*)/i;
const COMMENT_LINE_RE = /^\s*(?:#|\/\/|\/\*|\*)/;
const BARE_ID_RE = /(?<![A-Za-z0-9_./:-])(\d{7,})(?![A-Za-z0-9_.-])/g;
const COMPACT_DATE_RE = /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
const URL_RE = /https?:\/\/\S+/g;
const HEX_SHA_RE = /\b[0-9a-f]{32,64}\b/gi;
const ROUND_NUMBER_RE = /^[1-9]\d?0{6,}$/;
const ONE_MIB = 2 ** 20;
const MAX_MIB_MULTIPLE = 2 ** 32;
const MAX_POWER_OF_TWO = 2 ** 30;
const MS_PER_HALF_HOUR = 30 * 60 * 1000;
const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const MS_PER_WEEK = 7 * MS_PER_DAY;
const INT32_MAX = 2 ** 31 - 1;
const UINT32_MAX = 2 ** 32 - 1;
const UINT32_MODULUS = 2 ** 32;
const BENIGN_NUMERIC_CONSTANTS = new Set([
  MS_PER_HALF_HOUR,
  MS_PER_HOUR,
  MS_PER_DAY,
  MS_PER_WEEK,
  INT32_MAX,
  UINT32_MAX,
  UINT32_MODULUS,
]);

function isBenignNumericLiteral(value) {
  if (COMPACT_DATE_RE.test(value) || ROUND_NUMBER_RE.test(value)) {
    return true;
  }
  if (value.startsWith("0")) {
    return false;
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) {
    return false;
  }
  if (BENIGN_NUMERIC_CONSTANTS.has(n)) {
    return true;
  }
  if (n <= MAX_MIB_MULTIPLE && n % ONE_MIB === 0) {
    return true;
  }
  return n <= MAX_POWER_OF_TWO && (n & (n - 1)) === 0;
}

function stripIgnoredSpans(line) {
  return line.replace(URL_RE, " ").replace(HEX_SHA_RE, " ");
}

function isAllowedByNeighbor(lines, index) {
  if (ALLOW_MARKER_RE.test(lines[index])) {
    return true;
  }
  return index > 0 && ALLOW_MARKER_RE.test(lines[index - 1]);
}

export function scanText(text, file, { forbidLiterals = [] } = {}) {
  const findings = [];
  const lines = text.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    if (COMMENT_LINE_RE.test(rawLine) || isAllowedByNeighbor(lines, index)) {
      continue;
    }
    const cleaned = stripIgnoredSpans(rawLine);

    for (const match of cleaned.matchAll(BARE_ID_RE)) {
      const value = match[1];
      if (isBenignNumericLiteral(value)) {
        continue;
      }
      findings.push({
        rule: "no-magic-id",
        file,
        line: index + 1,
        value,
        message: `Bare numeric ID "${value}" found. Move actor, repository, or field IDs to a named constant, components/trusted-actors/, or declarative config (automation.json) per standards/review/code-quality.md#local-design and standards/engineering/shareable-artifact-design.md (or justify with "magic-id: allow <reason>").`,
      });
    }

    for (const literal of forbidLiterals) {
      if (literal.length > 0 && cleaned.includes(literal)) {
        findings.push({
          rule: "no-forbidden-literal",
          file,
          line: index + 1,
          value: literal,
          message: `Hardcoded consumer literal "${literal}" found. Parameterize this value via config or workflow input per standards/engineering/shareable-artifact-design.md (or justify with "magic-id: allow <reason>").`,
        });
      }
    }
  }

  return findings;
}

function shouldScanPath(rel, includeTests) {
  if (!CODE_AND_WORKFLOW_EXT_RE.test(rel)) {
    return false;
  }
  if (SKIP_PATH_RE.test(rel)) {
    return false;
  }
  if (!includeTests && TEST_PATH_RE.test(rel)) {
    return false;
  }
  return true;
}

async function listTargetFiles(root, { useGit = true, includeTests = false } = {}) {
  if (useGit) {
    try {
      const stdout = execFileSync("git", ["-C", root, "ls-files", "-z"], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      return stdout
        .split("\0")
        .filter((entry) => entry.length > 0 && shouldScanPath(entry, includeTests))
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return walkTargetFiles(root, includeTests);
    }
  }
  return walkTargetFiles(root, includeTests);
}

async function walkTargetFiles(root, includeTests) {
  const results = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(root, full).split(path.sep).join("/");
        if (shouldScanPath(rel, includeTests)) {
          results.push(rel);
        }
      }
    }
  }
  await walk(root);
  return results.sort((a, b) => a.localeCompare(b));
}

export async function scanRepository({
  root,
  forbidLiterals = [],
  includeTests = false,
  useGit = true,
}) {
  const files = await listTargetFiles(root, { useGit, includeTests });
  const findings = [];
  for (const rel of files) {
    const full = path.join(root, rel);
    const stat = await lstat(full);
    if (!stat.isFile()) {
      continue;
    }
    const text = await readFile(full, "utf8");
    findings.push(...scanText(text, rel, { forbidLiterals }));
  }
  return { filesScanned: files.length, findings };
}

export function parseArguments(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      root: { default: ".", type: "string" },
      "forbid-literal": { default: [], multiple: true, type: "string" },
      "include-tests": { default: false, type: "boolean" },
      mode: { default: "enforcing", type: "string" },
      json: { default: false, type: "boolean" },
    },
    strict: true,
  });
  if (!["enforcing", "advisory"].includes(values.mode)) {
    throw new Error(`--mode must be enforcing or advisory, got ${values.mode}`);
  }
  return {
    root: path.resolve(values.root),
    forbidLiterals: values["forbid-literal"],
    includeTests: values["include-tests"],
    mode: values.mode,
    json: values.json,
  };
}

async function main() {
  try {
    const { root, forbidLiterals, includeTests, mode, json } = parseArguments(
      process.argv.slice(2),
    );
    const { filesScanned, findings } = await scanRepository({
      root,
      forbidLiterals,
      includeTests,
    });
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ ok: findings.length === 0 || mode === "advisory", mode, filesScanned, findings }, null, 2)}\n`,
      );
    } else if (findings.length === 0) {
      process.stdout.write(
        `no-magic-ids (${mode}): ${filesScanned} file(s) scanned, 0 findings.\n`,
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
    process.stderr.write(`no-magic-ids: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
