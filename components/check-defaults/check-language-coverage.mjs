#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const DEFAULT_REGISTRY_PATH = path.join(import.meta.dirname, "language-coverage.json");

export const DEFAULT_PIPELINE_PATH = path.join(import.meta.dirname, "../lefthook/pipeline.yaml");
const STANDARDS_ROOT = path.join(import.meta.dirname, "../..");
const HOOK_ROLES = ["formatter", "linter"];

const EXCLUDED_SEGMENT_RE = /(?:^|\/)(?:fixtures|testdata|vendor|node_modules)(?:\/|$)/u;

function indexCoveredLanguages(coveredLanguages, registryPath) {
  const coveredExtensions = new Map();
  const coveredFilenames = new Map();
  for (const [lang, entry] of Object.entries(coveredLanguages ?? {})) {
    for (const ext of entry.extensions ?? []) {
      const normalized = ext.toLowerCase();
      if (coveredExtensions.has(normalized)) {
        throw new Error(`Duplicate covered extension '${normalized}' in ${registryPath}`);
      }
      coveredExtensions.set(normalized, lang);
    }
    for (const filename of entry.filenames ?? []) {
      coveredFilenames.set(filename.toLowerCase(), lang);
    }
  }
  return { coveredExtensions, coveredFilenames };
}

function indexAdvisoryLanguages(advisoryLanguages, coveredExtensions, registryPath) {
  const advisoryExtensions = new Map();
  for (const [lang, entry] of Object.entries(advisoryLanguages ?? {})) {
    for (const ext of entry.extensions ?? []) {
      const normalized = ext.toLowerCase();
      if (coveredExtensions.has(normalized) || advisoryExtensions.has(normalized)) {
        throw new Error(`Duplicate advisory extension '${normalized}' in ${registryPath}`);
      }
      advisoryExtensions.set(normalized, lang);
    }
  }
  return advisoryExtensions;
}

function indexNonCodeExtensions(
  rawExtensions,
  coveredExtensions,
  advisoryExtensions,
  registryPath,
) {
  const nonCodeExtensions = new Set();
  for (const ext of rawExtensions ?? []) {
    const normalized = ext.toLowerCase();
    if (coveredExtensions.has(normalized) || advisoryExtensions.has(normalized)) {
      throw new Error(`Extension '${normalized}' overlaps nonCodeExtensions in ${registryPath}`);
    }
    nonCodeExtensions.add(normalized);
  }
  return nonCodeExtensions;
}

export function loadLanguageCoverageRegistry(registryPath = DEFAULT_REGISTRY_PATH) {
  const raw = JSON.parse(readFileSync(registryPath, "utf8"));
  if (raw?.schemaVersion !== 1) {
    throw new Error(`Unsupported language-coverage schemaVersion in ${registryPath}`);
  }
  const { coveredExtensions, coveredFilenames } = indexCoveredLanguages(
    raw.coveredLanguages,
    registryPath,
  );
  const advisoryExtensions = indexAdvisoryLanguages(
    raw.advisoryLanguages,
    coveredExtensions,
    registryPath,
  );
  const nonCodeExtensions = indexNonCodeExtensions(
    raw.nonCodeExtensions,
    coveredExtensions,
    advisoryExtensions,
    registryPath,
  );
  return {
    raw,
    coveredExtensions,
    coveredFilenames,
    advisoryExtensions,
    nonCodeExtensions,
  };
}

export function extractNormalizedExtension(relPath) {
  const normalized = String(relPath ?? "").replaceAll("\\", "/");
  const base = path.posix.basename(normalized);
  if (base === "" || base === "." || base === "..") {
    return { base, ext: "" };
  }
  if (base.startsWith(".") && base.indexOf(".", 1) === -1) {
    return { base, ext: "" };
  }
  const dot = base.lastIndexOf(".");
  if (dot <= 0) {
    return { base, ext: "" };
  }
  return { base, ext: base.slice(dot).toLowerCase() };
}

export function evaluateLanguageCoverage({ files, registry = loadLanguageCoverageRegistry() }) {
  const findings = [];
  for (const rawFile of files) {
    const file = String(rawFile ?? "")
      .replaceAll("\\", "/")
      .replace(/^\.\//u, "");
    if (!file || EXCLUDED_SEGMENT_RE.test(file)) {
      continue;
    }
    const { base, ext } = extractNormalizedExtension(file);
    if (registry.coveredFilenames.has(base.toLowerCase())) {
      continue;
    }
    if (!ext) {
      continue;
    }
    if (
      registry.coveredExtensions.has(ext) ||
      registry.advisoryExtensions.has(ext) ||
      registry.nonCodeExtensions.has(ext)
    ) {
      continue;
    }
    findings.push({
      rule: "uncovered-language-extension",
      file,
      extension: ext,
      message: `${file}: extension '${ext}' has no entry in standards/components/check-defaults/language-coverage.json. Fix: enroll '${ext}' with its formatter, linter, type/compiler check, dead-code scanner, and suppression ratchet in melodic-software/standards (components/check-defaults/language-coverage.json and ci-workflows run-checks), or add '${ext}' to nonCodeExtensions if it is non-executable data or an asset. Not a fix: renaming the file extension, moving source code into fixtures/, or disabling the coverage gate.`,
    });
  }
  return findings;
}

export async function loadPipeline(pipelinePath = DEFAULT_PIPELINE_PATH) {
  const { parse } = await import("yaml");
  return parse(readFileSync(pipelinePath, "utf8"));
}

function flattenJobs(jobs = []) {
  return jobs.flatMap((job) => (job.group ? flattenJobs(job.group.jobs) : [job]));
}

function matchesBasename(sample, globs) {
  return [globs].flat().some((glob) => path.posix.matchesGlob(sample, path.posix.basename(glob)));
}

function jobCovers(job, sample) {
  if (job.glob && !matchesBasename(sample, job.glob)) {
    return false;
  }
  return !(job.exclude && matchesBasename(sample, job.exclude));
}

function claimedTools(capabilities) {
  return HOOK_ROLES.flatMap((role) =>
    capabilities[role]
      .split("+")
      .filter((tool) => tool !== "none")
      .map((tool) => ({ role, tool })),
  );
}

function languageSamples(entry) {
  return [...entry.extensions.map((ext) => `x${ext}`), ...(entry.filenames ?? [])];
}

function evaluateLanguageHooks(language, entry, hooks) {
  const findings = [];
  const unhooked = new Set();
  const samples = languageSamples(entry);
  for (const { role, tool } of claimedTools(entry.capabilities)) {
    const jobs = hooks.filter((hook) => hook.tools[role]?.includes(tool)).map((hook) => hook.job);
    const missed = samples.filter((sample) => !jobs.some((job) => jobCovers(job, sample)));
    if (missed.length === samples.length) {
      unhooked.add(`${role} ${tool}`);
    }
    if (
      missed.length > 0 &&
      !(missed.length === samples.length && entry.noCommitHook?.[role]?.[tool])
    ) {
      findings.push({
        rule: "language-hook-missing",
        message: `${language}: no pipeline.yaml job runs ${role} '${tool}' on ${missed.join(", ")}. Fix: add the job and its hookJobs entry, give the extensions that no hook checks their own language, or, when no hook runs the tool on the language, give the reason in noCommitHook.`,
      });
    }
  }
  const reasons = Object.entries(entry.noCommitHook ?? {}).flatMap(([role, tools]) =>
    Object.keys(tools).map((tool) => `${role} ${tool}`),
  );
  for (const reason of reasons.filter((name) => !unhooked.has(name))) {
    findings.push({
      rule: "language-hook-reason-stale",
      message: `${language}: noCommitHook names '${reason}', which a hook runs or the language does not claim. Fix: delete the entry.`,
    });
  }
  return findings;
}

export function evaluateHookCoverage({ registry, pipeline }) {
  const jobs = new Map(flattenJobs(pipeline["pre-commit"].jobs).map((job) => [job.name, job]));
  const findings = [];
  const hooks = [];
  for (const [name, tools] of Object.entries(registry.raw.hookJobs)) {
    if (jobs.has(name)) {
      hooks.push({ job: jobs.get(name), tools });
    } else {
      findings.push({
        rule: "language-hook-job-unknown",
        message: `hookJobs names '${name}', which pipeline.yaml does not have. Fix: correct or delete the entry.`,
      });
    }
  }
  for (const [language, entry] of Object.entries(registry.raw.coveredLanguages)) {
    findings.push(...evaluateLanguageHooks(language, entry, hooks));
  }
  return findings;
}

function listGitFiles(root, changed) {
  const args = changed
    ? ["diff", "--name-only", "--diff-filter=ACMR", "-z", "HEAD"]
    : ["ls-files", "-z"];
  const stdout = execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout.split("\0").filter(Boolean);
}

async function readStdinLines(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks)
    .toString("utf8")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

export async function main(argv = process.argv.slice(2), io = process) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const stdin = io.stdin ?? process.stdin;
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      root: { type: "string", default: "." },
      registry: { type: "string", default: DEFAULT_REGISTRY_PATH },
      changed: { type: "boolean", default: false },
      "files-stdin": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    strict: true,
  });
  const root = path.resolve(values.root);
  const registry = loadLanguageCoverageRegistry(values.registry);
  const files = values["files-stdin"]
    ? await readStdinLines(stdin)
    : listGitFiles(root, values.changed);
  const findings = evaluateLanguageCoverage({ files, registry });
  if (path.relative(STANDARDS_ROOT, root) === "") {
    findings.push(...evaluateHookCoverage({ registry, pipeline: await loadPipeline() }));
  }
  if (values.json) {
    stdout.write(`${JSON.stringify({ ok: findings.length === 0, findings }, null, 2)}\n`);
  } else if (findings.length === 0) {
    stdout.write(
      `language-coverage: ok (${files.length} file(s) checked, 0 uncovered extensions).\n`,
    );
  } else {
    for (const item of findings) {
      stderr.write(`${item.message}\n`);
    }
  }
  return findings.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
