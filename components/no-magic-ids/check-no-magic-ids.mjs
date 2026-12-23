#!/usr/bin/env node

import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { listTrackedFiles } from "../literal-ban-policy/check-literal-bans.mjs";
import trustedActors from "../trusted-actors/trusted-actors.json" with { type: "json" };

const TRUSTED_ACTOR_IDS = new Set(trustedActors.actors.map(({ id }) => String(id)));

const CODE_AND_WORKFLOW_EXT_RE = /\.(?:mjs|cjs|js|ts|tsx|py|sh|ps1|go|cs|ya?ml)$/;
const SKIP_PATH_RE =
  /(?:^|\/)(?:node_modules|fixtures|components\/trusted-actors|components\/no-magic-ids|shared\/kernel\/domain-values\.ts|package-lock\.json|packages\.lock\.json|pnpm-lock\.yaml|yarn\.lock)(?:\/|$)|\.(?:min|iife)\.(?:m|c)?js$/;
const TEST_PATH_RE =
  /(?:^|\/)(?:(?:tests?|evals)\/|test_[^/]+\.py$)|(?:\.test\.[^/]+|_test\.(?:py|go|sh|mjs|cjs|js|ts))$/;
const ALLOW_MARKER_RE = /magic-id:[ \t]*allow[ \t]+(\S[^\n]*)/i;
const COMMENT_LINE_RE = /^\s*(?:#|\/\/|\/\*|\*)/;
const BARE_ID_RE = /(?<![A-Za-z0-9_./:-])(\d{7,})(?![A-Za-z0-9_.-])/g;
const ID_NAME = String.raw`[A-Za-z_]\w*(?:_ID|[a-z0-9]I[Dd])`;
const ONLY_A_NUMBER = String.raw`\s*(["']?)\d{7,}\1\s*`;
const TYPE_NAME = String.raw`[\w.[\]]+`;
const TYPED_ID_NAME = String.raw`${ID_NAME}(?:(?::\s*|\s+)${TYPE_NAME})?`;
const END_OF_STATEMENT = String.raw`;?\s*(?:(?:#|\/\/).*)?$`;
const TOP_LEVEL_ID_RE = new RegExp(
  String.raw`^(?:export\s+)?(?:(?:const|readonly|declare\s+-r)\s+|(?:\[${TYPE_NAME}\]\s*)?\$)?${TYPED_ID_NAME}\s*=${ONLY_A_NUMBER}(?:as\s+const\s*)?${END_OF_STATEMENT}`,
);
const GO_CONST_BLOCK_EDGE_RE = /^(?:const\s*\(\s*(?:\/\/.*)?$|\))/;
const GO_CONST_MEMBER_ID_RE = new RegExp(
  String.raw`^\s+${TYPED_ID_NAME}\s*=${ONLY_A_NUMBER}${END_OF_STATEMENT}`,
);
const CSHARP_CONST_ID_RE = new RegExp(
  String.raw`^\s*(?:(?:public|protected|internal|private)\s+)*const\s+${TYPE_NAME}\s+${ID_NAME}\s*=${ONLY_A_NUMBER}${END_OF_STATEMENT}`,
);
const YAML_KEY_ID_RE = new RegExp(
  String.raw`^\s*(?:-\s+)?${ID_NAME}\s*:\s${ONLY_A_NUMBER}(?:#.*)?$`,
);
const COMPACT_DATE_RE = /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
const URL_RE = /https?:\/\/\S+/g;
const HEX_SHA_RE = /\b[0-9a-f]{32,64}\b/gi;
const ROUND_NUMBER_RE = /^[1-9]\d?0{6,}$/;
const ONE_MIB = 2 ** 20;
const MAX_MIB_MULTIPLE = 2 ** 32;
const MS_PER_HALF_HOUR = 30 * 60 * 1000;
const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const MS_PER_WEEK = 7 * MS_PER_DAY;
const INT32_MAX = 2 ** 31 - 1;
const UINT32_MAX = 2 ** 32 - 1;
const BENIGN_NUMERIC_CONSTANTS = new Set([
  MS_PER_HALF_HOUR,
  MS_PER_HOUR,
  MS_PER_DAY,
  MS_PER_WEEK,
  INT32_MAX,
  UINT32_MAX,
]);

function isBenignNumericLiteral(value) {
  if (COMPACT_DATE_RE.test(value) || ROUND_NUMBER_RE.test(value)) {
    return true;
  }
  if (value.startsWith("0")) {
    return false;
  }
  const n = Number(value);
  return BENIGN_NUMERIC_CONSTANTS.has(n) || (n <= MAX_MIB_MULTIPLE && n % ONE_MIB === 0);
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

function markGoConstBlocks(lines) {
  let isInside = false;
  return lines.map((line) => {
    if (GO_CONST_BLOCK_EDGE_RE.test(line)) {
      isInside = line.startsWith("const");
    }
    return isInside;
  });
}

function declaresId(line, file, isInGoConstBlock) {
  switch (path.extname(file)) {
    case ".yml":
    case ".yaml":
      return YAML_KEY_ID_RE.test(line);
    case ".cs":
      return CSHARP_CONST_ID_RE.test(line);
    case ".go":
      return TOP_LEVEL_ID_RE.test(line) || (isInGoConstBlock && GO_CONST_MEMBER_ID_RE.test(line));
    default:
      return TOP_LEVEL_ID_RE.test(line);
  }
}

function describeBareId(value) {
  return TRUSTED_ACTOR_IDS.has(value)
    ? `"${value}" is the ID of a GitHub account that components/trusted-actors/trusted-actors.json in melodic-software/standards owns. Fix: read it from that file at run time, or take it as an input. Not a fix: a named constant, which copies the ID.`
    : `"${value}" looks like an ID without a name. Fix: on its own line, assign only this number to a top-level constant (in C#, a const member) or a YAML key whose name ends in _ID or Id, such as REVIEW_BOT_ID or reviewBotId, and use that name here. A setting belongs in automation.json. Only for a number that is not an ID, write "magic-id: allow <reason>" in a comment on this line or the line above.`;
}

function findBareIds(line, file, isInGoConstBlock) {
  const isNamed = declaresId(line, file, isInGoConstBlock);
  return [...line.matchAll(BARE_ID_RE)]
    .map(([, value]) => value)
    .filter((value) => !isBenignNumericLiteral(value))
    .filter((value) => !isNamed || TRUSTED_ACTOR_IDS.has(value))
    .map((value) => ({ rule: "no-magic-id", value, message: describeBareId(value) }));
}

function findForbiddenLiterals(line, forbidLiterals) {
  return forbidLiterals
    .filter((literal) => literal.length > 0 && line.includes(literal))
    .map((literal) => ({
      rule: "no-forbidden-literal",
      value: literal,
      message: `"${literal}" names one consumer in code that every consumer shares. Fix: take the value as an input, or read it from the consumer's configuration.`,
    }));
}

export function scanText(text, file, { forbidLiterals = [] } = {}) {
  const lines = text.split(/\r?\n/);
  const goConstBlocks = file.endsWith(".go") ? markGoConstBlocks(lines) : [];
  return lines.flatMap((rawLine, index) => {
    if (COMMENT_LINE_RE.test(rawLine) || isAllowedByNeighbor(lines, index)) {
      return [];
    }
    const line = stripIgnoredSpans(rawLine);
    return [
      ...findBareIds(line, file, goConstBlocks[index]),
      ...findForbiddenLiterals(line, forbidLiterals),
    ].map(({ rule, value, message }) => ({ rule, file, line: index + 1, value, message }));
  });
}

function shouldScanPath(rel, includeTests) {
  return (
    CODE_AND_WORKFLOW_EXT_RE.test(rel) &&
    !SKIP_PATH_RE.test(rel) &&
    (includeTests || !TEST_PATH_RE.test(rel))
  );
}

export async function scanRepository({
  root,
  forbidLiterals = [],
  includeTests = false,
  useGit = true,
}) {
  const trackedFiles = await listTrackedFiles(root, { useGit });
  const files = trackedFiles.filter((rel) => shouldScanPath(rel, includeTests));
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
