#!/usr/bin/env node

import { existsSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { originRepository } from "../github-actions-conventions/origin-repository.mjs";
import { runAutomationSchema } from "./automation-schema.mjs";
import { runBiomeCheck } from "./biome-check.mjs";
import { runCommentHygiene } from "./comment-hygiene.mjs";
import { runCommentLint } from "./comment-lint.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";
import { runExecBit } from "./exec-bit.mjs";
import { resolveDefaultBaseRef } from "./git-base.mjs";
import { runKnipCheck } from "./knip-check.mjs";
import { runLanguageCoverage } from "./language-coverage.mjs";
import { runLycheeOffline } from "./lychee-offline.mjs";
import { runManagedFilesGuard } from "./managed-files-guard.mjs";
import { runMaxFileLines } from "./max-file-lines.mjs";
import { runMergeRisk } from "./merge-risk.mjs";
import { runPreCommitContent } from "./pre-commit-content.mjs";
import { runRuffCheck } from "./ruff-check.mjs";
import { runTyCheck } from "./ty-check.mjs";

export const SCHEMA_VERSION = "preflight.provider.v1";

const MANIFEST_PATH = path.join(import.meta.dirname, "manifest.json");
const LITERAL_BAN_DIR = path.resolve(import.meta.dirname, "../literal-ban-policy");
const LITERAL_BAN_POLICIES = [
  path.join(LITERAL_BAN_DIR, "policy.json"),
  path.join(LITERAL_BAN_DIR, "model-version.json"),
];
const BINARY_EXT_RE =
  /\.(?:png|jpe?g|gif|ico|webp|pdf|zip|gz|tar|woff2?|ttf|eot|exe|dll|so|dylib)$/iu;
const VALID_VISIBILITIES = new Set(["auto", "public", "private"]);
const VISIBILITY_ENV_KEYS = ["CI_REPOSITORY_VISIBILITY", "PREFLIGHT_VISIBILITY"];

let cachedManifest = null;
let cachedLiteralBan = null;

export async function loadManifest() {
  if (cachedManifest !== null) {
    return cachedManifest;
  }
  const raw = await readFile(MANIFEST_PATH, "utf8");
  cachedManifest = JSON.parse(raw);
  return cachedManifest;
}

function normalizeVisibility(raw) {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase();
  return value === "public" || value === "private" ? value : "";
}

function resolveVisibility(explicitVisibility, env = process.env) {
  const explicit = String(explicitVisibility ?? "")
    .trim()
    .toLowerCase();
  if (explicit && explicit !== "auto") {
    if (!VALID_VISIBILITIES.has(explicit)) {
      throw new Error(
        `Invalid --visibility '${explicitVisibility}' (expected 'auto', 'public', or 'private').`,
      );
    }
    return explicit;
  }
  for (const key of VISIBILITY_ENV_KEYS) {
    const envValue = normalizeVisibility(env?.[key]);
    if (envValue) {
      return envValue;
    }
  }
  return "auto";
}

async function importEngine(specifier) {
  try {
    return await import(specifier);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ERR_MODULE_NOT_FOUND") {
      throw new Error(
        `Missing standards dependency while loading '${specifier}'. Run 'npm ci' inside melodic-software/standards.`,
      );
    }
    throw error;
  }
}

function toRunnerRoleDiagnostic(item, severity) {
  const isPlatformWarning = severity === "warning";
  return makeDiagnostic({
    checkId: "runner-roles",
    rule: isPlatformWarning ? "runner-role-platform-visibility" : "runner-role",
    severity,
    file: item.file,
    line: item.line,
    message: item.message,
    remediation: isPlatformWarning
      ? "Platform runner labels are permitted only in public repositories; set CI_REPOSITORY_VISIBILITY=public (or --visibility public) for public repos, or --visibility private to enforce."
      : `Use \${{ vars.RUNNER_ROLE_<ROLE> || '<fallback>' }} matching components/runner-roles/runner-roles.json.`,
  });
}

async function runRunnerRoles({ repoRoot, files, visibility, env }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  const { checkRunnerRoles } = await importEngine("../runner-roles/check-runner-roles.mjs");
  const resolved = resolveVisibility(visibility, env);
  if (resolved === "public" || resolved === "private") {
    const { findings } = checkRunnerRoles({
      root: repoRoot,
      isPublic: resolved === "public",
      checkVariables: false,
      strict: false,
      files,
    });
    return findings.map((item) => toRunnerRoleDiagnostic(item, "error"));
  }
  const privateFindings = checkRunnerRoles({
    root: repoRoot,
    isPublic: false,
    checkVariables: false,
    strict: false,
    files,
  }).findings;
  if (privateFindings.length === 0) {
    return [];
  }
  const publicKeys = new Set(
    checkRunnerRoles({
      root: repoRoot,
      isPublic: true,
      checkVariables: false,
      strict: false,
      files,
    }).findings.map((item) => `${item.file ?? ""}\0${item.line ?? ""}\0${item.message}`),
  );
  return privateFindings.map((item) => {
    const key = `${item.file ?? ""}\0${item.line ?? ""}\0${item.message}`;
    return toRunnerRoleDiagnostic(item, publicKeys.has(key) ? "error" : "warning");
  });
}

async function runVarsRegistry({ repoRoot, files }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  const { scanVarsRegistry } = await import("../configuration-switches/check-vars-registry.mjs");
  const { findings } = await scanVarsRegistry({ root: repoRoot, extraFiles: files ?? [] });
  return findings.map((item) =>
    makeDiagnostic({
      checkId: "vars-registry",
      rule: item.rule,
      severity: "error",
      file: item.file,
      line: item.line,
      message: item.message,
      remediation:
        "Register repo-local variables in .github/repo-vars.json or org variables in standards components/configuration-switches/.",
    }),
  );
}

async function loadLiteralBanState() {
  if (cachedLiteralBan !== null) {
    return cachedLiteralBan;
  }
  const [engine, ...rawPolicies] = await Promise.all([
    import("../literal-ban-policy/check-literal-bans.mjs"),
    ...LITERAL_BAN_POLICIES.map((policyPath) => readFile(policyPath, "utf8")),
  ]);
  cachedLiteralBan = {
    scanRepository: engine.scanRepository,
    policies: rawPolicies.map((raw, index) =>
      engine.validatePolicy(JSON.parse(raw), LITERAL_BAN_POLICIES[index]),
    ),
  };
  return cachedLiteralBan;
}

async function runLiteralBan({ repoRoot, files }) {
  const filtered = Array.isArray(files) ? files.filter((file) => !BINARY_EXT_RE.test(file)) : null;
  if (filtered !== null && filtered.length === 0) {
    return [];
  }
  const { scanRepository, policies } = await loadLiteralBanState();
  const results = await Promise.all(
    policies.map((policy) => scanRepository({ root: repoRoot, policy, files: filtered })),
  );
  return results.flatMap(({ findings }) =>
    findings.map((item) =>
      makeDiagnostic({
        checkId: "literal-ban",
        rule: item.rule,
        severity: "error",
        file: item.file,
        line: item.line,
        message: item.message,
        remediation: item.sourceStandard
          ? `See ${item.sourceStandard} for the required replacement.`
          : "",
      }),
    ),
  );
}

async function runPolicyRatchetsCheck({ repoRoot, files, baseRef }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  if (!existsSync(path.join(repoRoot, ".git"))) {
    return [
      makeDiagnostic({
        checkId: "policy-ratchets",
        rule: "git-repository-required",
        severity: "info",
        message: "Skipped policy-ratchets: repository has no .git metadata.",
        remediation: "Initialize or run inside a git working tree.",
      }),
    ];
  }
  const { runPolicyRatchets } = await import("../policy-ratchets/check-policy-ratchets.mjs");
  const effectiveBaseRef = baseRef || resolveDefaultBaseRef(repoRoot);
  const evaluation = runPolicyRatchets({
    rootDir: repoRoot,
    files: files ?? undefined,
    baseRef: effectiveBaseRef,
  });
  const blocking = evaluation.blockingFindings.map((item) =>
    makeDiagnostic({
      checkId: "policy-ratchets",
      rule: item.rule,
      severity: "error",
      file: item.file,
      line: item.line,
      message: item.message,
      remediation: "Address the ratchet finding directly instead of widening thresholds.",
    }),
  );
  const advisory = evaluation.advisoryFindings.map((item) =>
    makeDiagnostic({
      checkId: "policy-ratchets",
      rule: item.rule,
      severity: "warning",
      file: item.file,
      line: item.line,
      message: item.message,
    }),
  );
  return [...blocking, ...advisory];
}

async function runWorkflowPolicies({ repoRoot, files }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  const [runnerPolicy, concurrencyPolicy] = await Promise.all([
    importEngine("../runner-policy/runner-policy.mjs"),
    importEngine("../concurrency-policy/concurrency-policy.mjs"),
  ]);
  const [runnerFindings, concurrencyFindings] = await Promise.all([
    runnerPolicy.auditRepository({ root: repoRoot }),
    concurrencyPolicy.auditRepository({ root: repoRoot }),
  ]);

  const matchedSet = Array.isArray(files) ? new Set(files) : null;
  const concurrencyConfigChanged = matchedSet?.has(".github/concurrency-policy.json") ?? false;
  const keepRunner = (item) => matchedSet === null || !item.file || matchedSet.has(item.file);
  const keepConcurrency = (item) =>
    matchedSet === null || concurrencyConfigChanged || !item.file || matchedSet.has(item.file);

  const diagnostics = [];
  for (const item of runnerFindings.filter(keepRunner)) {
    diagnostics.push(
      makeDiagnostic({
        checkId: "workflow-policies",
        rule: `runner-policy:${item.rule}`,
        severity: "error",
        file: item.file,
        message: `${item.job ? `(${item.job}) ` : ""}${item.message}`,
        remediation:
          "Align workflow job/action references with components/runner-policy/policy.json.",
      }),
    );
  }
  for (const item of concurrencyFindings.filter(keepConcurrency)) {
    if (item.level === "info") {
      continue;
    }
    diagnostics.push(
      makeDiagnostic({
        checkId: "workflow-policies",
        rule: `concurrency-policy:${item.rule}`,
        severity: "error",
        file: item.file,
        message: item.message,
        remediation:
          "Declare canonical top-level concurrency block per components/concurrency-policy/README.md.",
      }),
    );
  }
  return diagnostics;
}

async function runNamingLint({ repoRoot, files, env }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  const { lintRepository } = await importEngine("../github-actions-conventions/naming-lint.mjs");
  const repository = String(env?.PREFLIGHT_REPOSITORY ?? "").trim() || originRepository(repoRoot);
  const findings = await lintRepository({
    root: repoRoot,
    repository,
    mode: "enforcing",
  });
  const matchedSet = Array.isArray(files) ? new Set(files) : null;
  const configChanged = matchedSet?.has(".github/naming-lint.json") ?? false;
  const keep = (item) =>
    matchedSet === null || configChanged || !item.file || matchedSet.has(item.file);
  return findings.filter(keep).map((item) =>
    makeDiagnostic({
      checkId: "naming-lint",
      rule: item.rule,
      severity: item.level === "warning" ? "warning" : "error",
      file: item.file,
      line: item.line,
      message: item.message,
      remediation:
        "Align workflow and action naming with components/github-actions-conventions/README.md and vocabulary.json.",
    }),
  );
}

async function runGlossaryPolicy({ repoRoot, files }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  const { checkRepository } = await import("../glossary-policy/check-glossaries.mjs");
  const { findings } = await checkRepository({ repoRoot, changedFiles: files });
  return findings.map((item) =>
    makeDiagnostic({
      checkId: "glossary-policy",
      rule: item.rule,
      severity: "error",
      file: item.file,
      line: item.line,
      message: item.message,
      remediation: item.remediation,
    }),
  );
}

const CHECK_HANDLERS = new Map([
  ["runner-roles", runRunnerRoles],
  ["vars-registry", runVarsRegistry],
  ["literal-ban", runLiteralBan],
  ["policy-ratchets", runPolicyRatchetsCheck],
  ["workflow-policies", runWorkflowPolicies],
  ["naming-lint", runNamingLint],
  ["managed-files-guard", runManagedFilesGuard],
  ["merge-risk", runMergeRisk],
  ["glossary-policy", runGlossaryPolicy],
  ["exec-bit", runExecBit],
  ["pre-commit-content", runPreCommitContent],
  ["comment-lint", runCommentLint],
  ["lychee-offline", runLycheeOffline],
  ["ty", runTyCheck],
  ["max-file-lines", runMaxFileLines],
  ["comment-hygiene", runCommentHygiene],
  ["automation-schema", runAutomationSchema],
  ["biome", runBiomeCheck],
  ["ruff", runRuffCheck],
  ["knip", runKnipCheck],
  ["language-coverage", runLanguageCoverage],
]);

export const CHECK_IDS = Object.freeze([...CHECK_HANDLERS.keys()]);

export function parseFilesInput(rawText, repoRoot) {
  const normalized = [];
  for (const rawLine of rawText.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const posixPath = trimmed.replaceAll("\\", "/");
    if (path.isAbsolute(trimmed) || path.posix.isAbsolute(posixPath)) {
      throw new Error(`Input file path must be repo-relative: ${trimmed}`);
    }
    const abs = path.resolve(repoRoot, posixPath);
    const rel = path.relative(repoRoot, abs).replaceAll("\\", "/");
    if (!rel || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) {
      throw new Error(`Input file path escapes repository root: ${trimmed}`);
    }
    normalized.push(rel);
  }
  return [...new Set(normalized)].sort((a, b) => a.localeCompare(b));
}

function resolveRepoRoot(rawRepo) {
  const repoRoot = path.resolve(rawRepo);
  if (!existsSync(repoRoot) || !statSync(repoRoot).isDirectory()) {
    throw new Error(`--repo path is not an existing directory: ${rawRepo}`);
  }
  return repoRoot;
}

export async function runCheck({
  checkId,
  repoRoot,
  files = null,
  baseRef = "",
  visibility = "auto",
  env = process.env,
}) {
  const handler = CHECK_HANDLERS.get(checkId);
  if (!handler) {
    throw new Error(`Unknown check '${checkId}'. Supported checks: ${CHECK_IDS.join(", ")}`);
  }
  if (!VALID_VISIBILITIES.has(visibility)) {
    throw new Error(
      `Invalid --visibility '${visibility}' (expected 'auto', 'public', or 'private').`,
    );
  }
  const resolvedRoot = resolveRepoRoot(repoRoot);
  return handler({ repoRoot: resolvedRoot, files, baseRef, visibility, env });
}

async function readStreamText(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function runDescribeCommand(rest, stdout) {
  const { values } = parseArgs({
    args: rest,
    allowPositionals: false,
    options: {
      repo: { type: "string", default: "." },
    },
    strict: true,
  });
  const repoRoot = resolveRepoRoot(values.repo);
  const manifest = await loadManifest();
  stdout.write(
    `${JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      repoRoot,
      prContractPolicy: manifest.prContractPolicy,
      checkPolicies: manifest.checkPolicies,
      providers: manifest.providers,
    })}\n`,
  );
  return 0;
}

async function runCheckCommand(rest, stdin, stdout, env) {
  const { values } = parseArgs({
    args: rest,
    allowPositionals: false,
    options: {
      repo: { type: "string", default: "." },
      check: { type: "string" },
      "files-stdin": { type: "boolean", default: false },
      file: { type: "string", multiple: true, default: [] },
      base: { type: "string", default: "" },
      visibility: { type: "string", default: "auto" },
    },
    strict: true,
  });

  if (!values.check) {
    throw new Error("--check <id> is required for 'check'.");
  }

  const repoRoot = resolveRepoRoot(values.repo);
  let files = null;
  if (values["files-stdin"] || values.file.length > 0) {
    const stdinText = values["files-stdin"] ? await readStreamText(stdin) : "";
    files = parseFilesInput([stdinText, ...values.file].join("\n"), repoRoot);
  }

  const diagnostics = await runCheck({
    checkId: values.check,
    repoRoot,
    files,
    baseRef: values.base,
    visibility: values.visibility,
    env,
  });

  stdout.write(`${JSON.stringify({ schemaVersion: SCHEMA_VERSION, diagnostics })}\n`);
  return diagnostics.some((item) => item.severity === "error") ? 1 : 0;
}

export async function main(argv = process.argv.slice(2), io = process) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const stdin = io.stdin ?? process.stdin;
  const env = io.env ?? process.env;

  try {
    const [subcommand, ...rest] = argv;
    if (subcommand === "describe") {
      return await runDescribeCommand(rest, stdout);
    }
    if (subcommand === "check") {
      return await runCheckCommand(rest, stdin, stdout, env);
    }
    throw new Error(
      "Usage: provider.mjs <describe|check> --repo <dir> [--check <id>] [--files-stdin]",
    );
  } catch (error) {
    stderr.write(
      `preflight-providers: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main();
}
