#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { closeSync, globSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { globToRegExp } from "../max-file-lines/check-max-file-lines.mjs";
import { readRepositoryName, readTrackedModes } from "../max-file-lines/git-changes.mjs";
import { createBinaryJudge, readMediaTypes } from "./committed-binaries.mjs";
import { readRepositoryExclude } from "./repository-exclusions.mjs";

export const DEFAULT_REGISTRY_PATH = path.join(import.meta.dirname, "language-coverage.json");

export const DEFAULT_PIPELINE_PATH = path.join(import.meta.dirname, "../lefthook/pipeline.yaml");
const STANDARDS_ROOT = path.join(import.meta.dirname, "../..");
const HOOK_ROLES = ["formatter", "linter"];

const SCHEMA_VERSION = 2;
const TEMPLATE = "template";
const JSON_TEMPLATE_RE = /\.json\.template/iu;
const TEMPLATE_SUFFIXES_RE = /(?:\.tmpl|\.json\.template)+$/iu;
const TEMPLATE_SHEBANG_RE =
  /^(?:(?:[ \t]*\{\{(?:(?!\}\})[\s\S])*\}\})*[ \t]*\r?\n)*(?<shebang>#![^\r\n]*)/u;
const NO_CONTENT = "A symbolic link or a submodule: it has no content of its own.";
const MODES_WITHOUT_CONTENT = new Set(["120000", "160000"]);
const NOT_IN_WORKTREE = "Deleted in the working tree, and Git does not know it yet.";
const UNREADABLE_NAME_RE = /[\\\p{Cc}\uFFFD]/u;
const LFS_POINTER_RE =
  /^version https:\/\/git-lfs\.github\.com\/spec\/v1\n(?:ext-[^\n]+\n)*oid sha256:[0-9a-f]{64}\nsize \d+\n$/u;
const NAME_ONLY = "x";
const HEAD_BYTES = 4096;
const SHEBANG_RE = /^#!\s*(\S+)\s*(.*)$/u;
const SHELLCHECK_SHELL_RE = /^#\s*shellcheck\s(?:[^#]*\s)?shell=(\w+)/u;
const ENV_ARGUMENT_RE =
  /^(?:(?:-u|--unset|-C|--chdir)\s+\S+|-S(?=\S)|--split-string=|-\S+|[^\s=]+=\S*)\s*/u;

function indexByLanguage(coveredLanguages, { key, what, registryPath, normalize = String }) {
  const index = new Map();
  for (const [language, entry] of Object.entries(coveredLanguages ?? {})) {
    for (const name of (entry[key] ?? []).map((raw) => normalize(raw))) {
      if (index.has(name)) {
        throw new Error(`Duplicate covered ${what} '${name}' in ${registryPath}`);
      }
      index.set(name, language);
    }
  }
  return index;
}

const toLowerCase = (name) => name.toLowerCase();

function indexCoveredLanguages(coveredLanguages, registryPath) {
  const index = (key, what, normalize) =>
    indexByLanguage(coveredLanguages, { key, what, registryPath, normalize });
  return {
    coveredExtensions: index("extensions", "extension", toLowerCase),
    coveredFilenames: index("filenames", "file name", toLowerCase),
    coveredInterpreters: index("interpreters", "interpreter"),
  };
}

function indexExclude(exclude, registryPath) {
  return exclude.map(({ globs, reason, ...rest }) => {
    if (!reason?.trim()) {
      throw new Error(
        `The exclude entry for '${globs.join(", ")}' in ${registryPath} has no reason`,
      );
    }
    return { ...rest, reason, matchers: globs.map((glob) => globToRegExp(glob.toLowerCase())) };
  });
}

function reasonToExclude(file, exclude) {
  const name = file.toLowerCase();
  return exclude.find(({ matchers }) => matchers.some((matcher) => matcher.test(name)))?.reason;
}

function requireNoOverlap(coveredLanguages, exclude, registryPath) {
  for (const sample of Object.values(coveredLanguages).flatMap(languageSamples)) {
    if (reasonToExclude(sample, exclude) !== undefined) {
      throw new Error(`'${sample}' is both checked and excluded in ${registryPath}`);
    }
  }
}

export function loadLanguageCoverageRegistry(registryPath = DEFAULT_REGISTRY_PATH) {
  const raw = JSON.parse(readFileSync(registryPath, "utf8"));
  if (raw?.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`Unsupported language-coverage schemaVersion in ${registryPath}`);
  }
  const exclude = indexExclude(raw.exclude, registryPath);
  requireNoOverlap(raw.coveredLanguages, exclude, registryPath);
  const repositoryExclusions = indexExclude(raw.repositoryExclusions, registryPath);
  return {
    raw,
    exclude,
    repositoryExclusions,
    ...indexCoveredLanguages(raw.coveredLanguages, registryPath),
  };
}

export function extractNormalizedExtension(relPath) {
  const base = path.posix.basename(String(relPath ?? ""));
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

function readHead(filePath) {
  const stats = lstatSync(filePath, { throwIfNoEntry: false });
  if (!stats?.isFile()) {
    return null;
  }
  const buffer = Buffer.alloc(HEAD_BYTES);
  const fd = openSync(filePath, "r");
  try {
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, HEAD_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

export function interpreterOf(firstLine) {
  const directive = SHELLCHECK_SHELL_RE.exec(firstLine);
  if (directive) {
    return directive[1];
  }
  const shebang = SHEBANG_RE.exec(firstLine);
  if (!shebang) {
    return null;
  }
  const program = path.posix.basename(shebang[1]);
  if (program !== "env") {
    return program;
  }
  let rest = shebang[2];
  while (ENV_ARGUMENT_RE.test(rest)) {
    rest = rest.replace(ENV_ARGUMENT_RE, "");
  }
  return path.posix.basename(rest.split(/\s/u, 1)[0]);
}

const CHECKED = {};

function uncovered(rule, { file, extension = "" }, problem, shown = file) {
  return { finding: { rule, file, extension, message: `${shown}: ${problem}` } };
}

const CONTENT_CONDITIONS = {
  empty: {
    isMet: ({ root, file }) => lstatSync(path.join(root, file)).size === 0,
    problem:
      "its name is excluded only for an empty file, and it has content, which no check reads. Fix: empty the file, or move the content to a file with its language's extension.",
  },
  binary: {
    isMet: ({ root, file, mediaTypes }) =>
      mediaTypes.get(file).isBinary || LFS_POINTER_RE.test(readHead(path.join(root, file))),
    problem:
      "its extension is excluded only for binary content or a Git LFS pointer, and it holds text, which no check reads. Fix: restore the binary file, or give the file the extension of its content.",
  },
};

function judgeCondition(content, { file, ...context }) {
  const { root } = context;
  const isRegular = lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile();
  const { isMet, problem } = CONTENT_CONDITIONS[content];
  return !isRegular || isMet({ file, ...context })
    ? undefined
    : uncovered(
        "unexpected-content",
        { file },
        `${problem} Not a fix: another name that is excluded, or moving the file into fixtures/.`,
      );
}

function judgeExclusion(context, name = context.file) {
  const lowerName = name.toLowerCase();
  const entry = context.registry.exclude.find(
    ({ content, matchers }) => content !== TEMPLATE && matchers.some((it) => it.test(lowerName)),
  );
  if (entry === undefined) {
    return undefined;
  }
  const mismatch = entry.content && judgeCondition(entry.content, context);
  return mismatch ?? { reason: entry.reason };
}

function judgeInterpreter({ file, base, firstLine, registry }) {
  const interpreter = interpreterOf(firstLine);
  if (interpreter === null) {
    return undefined;
  }
  const isRead = registry.coveredInterpreters.has(interpreter) && !base.startsWith(".");
  return isRead
    ? CHECKED
    : uncovered(
        "uncovered-script-interpreter",
        { file },
        `its name has no extension of a language and it holds code for '${interpreter}', so no formatter, linter or type check reads it. Fix: move the code to a file with its language's extension; if the name must stay, keep a small file under it that only starts or sources that file, and for a name with a leading dot also add it to exclude in melodic-software/standards. Not a fix: removing the first line or moving the file into fixtures/.`,
      );
}

function hasNoContent({ file, root, modes }) {
  const mode = modes.get(file);
  if (mode !== undefined) {
    return MODES_WITHOUT_CONTENT.has(mode);
  }
  const stats = lstatSync(path.join(root, file), { throwIfNoEntry: false });
  return stats !== undefined && !stats.isFile();
}

function judgeFileWithoutExtension(context, base) {
  const { file, root, registry } = context;
  if (hasNoContent(context)) {
    return { reason: NO_CONTENT };
  }
  const head = readHead(path.join(root, file));
  if (head === null) {
    return { reason: NOT_IN_WORKTREE };
  }
  const firstLine = head.split(/\r?\n/u, 1)[0];
  return (
    judgeInterpreter({ file, base, firstLine, registry }) ??
    judgeExclusion(context) ??
    uncovered(
      "uncovered-filename",
      { file },
      `it has no extension, and standards/components/check-defaults/language-coverage.json does not know the name '${base}'. Fix: give the file its language's extension, or, for a name that a tool requires, add it in melodic-software/standards to the filenames of the language that checks it, or to exclude with the reason why it needs no check. Not a fix: moving the file into fixtures/.`,
    )
  );
}

function uncoveredExtension(file, extension) {
  return uncovered(
    "uncovered-language-extension",
    { file, extension },
    `extension '${extension}' has no entry in standards/components/check-defaults/language-coverage.json. Fix: enroll '${extension}' with its formatter, linter, type/compiler check, dead-code scanner, and suppression ratchet in melodic-software/standards (components/check-defaults/language-coverage.json and ci-workflows run-checks), or add it to exclude there with the reason why it needs no check. Not a fix: renaming the file extension, moving source code into fixtures/, or disabling the coverage gate.`,
  );
}

function nameOfRendered(file) {
  const name = file.replace(TEMPLATE_SUFFIXES_RE, "");
  const isPlainJson = JSON_TEMPLATE_RE.test(file) && extractNormalizedExtension(name).ext === "";
  return isPlainJson ? `${name}.json` : name;
}

function judgeTemplateWithoutExtension({ file, root, registry }) {
  const head = readHead(path.join(root, file)) ?? "";
  const firstLine = TEMPLATE_SHEBANG_RE.exec(head)?.groups.shebang ?? "";
  const base = path.posix.basename(file);
  return (
    judgeInterpreter({ file, base, firstLine, registry }) ??
    uncovered(
      "uncovered-template",
      { file },
      `its name does not show which type the template renders, and no line that starts with '#!' follows its template lines. Fix: put the extension of the rendered file before the template's own, such as name.sh.tmpl, or, for a name that a tool requires, add it to exclude in melodic-software/standards (components/check-defaults/language-coverage.json) with the reason why it needs no check. Not a fix: a '#!' line for a program that does not run the file.`,
    )
  );
}

function judgeTemplate(context, templateReason) {
  const { file, registry } = context;
  const rendered = nameOfRendered(file);
  const { base, ext } = extractNormalizedExtension(rendered);
  const isCovered =
    registry.coveredExtensions.has(ext) || registry.coveredFilenames.has(base.toLowerCase());
  if (isCovered) {
    return { reason: templateReason };
  }
  const listed = judgeExclusion(context) ?? judgeExclusion(context, rendered);
  if (listed) {
    return listed;
  }
  if (ext !== "") {
    return uncoveredExtension(file, ext);
  }
  const verdict = hasNoContent(context) ? CHECKED : judgeTemplateWithoutExtension(context);
  return verdict === CHECKED ? { reason: templateReason } : verdict;
}

function createProjectLookup(root) {
  const known = new Map();
  const isInProject = (folder, glob) => {
    const key = path.posix.join(folder, glob);
    if (!known.has(key)) {
      const parent = path.posix.dirname(folder);
      const hasProject = globSync(glob, { cwd: path.join(root, folder) }).length > 0;
      known.set(key, hasProject || (parent !== folder && isInProject(parent, glob)));
    }
    return known.get(key);
  };
  return isInProject;
}

function judgeCoveredExtension({ file, ext, registry, isInProject }) {
  const { projectGlob } = registry.raw.coveredLanguages[registry.coveredExtensions.get(ext)];
  return !projectGlob || isInProject(path.posix.dirname(file), projectGlob)
    ? CHECKED
    : uncovered(
        "uncovered-project-file",
        { file, extension: ext },
        `no ${projectGlob} is in its folder or in a folder above it, so the formatter, the analyzers and the compiler that need a project do not read it. Fix: move the file into the folder of the project that compiles it, or add that project. Only a file that another program compiles belongs in exclude of standards/components/check-defaults/language-coverage.json, with that reason. Not a fix: a project file that nothing builds, or moving the file into fixtures/.`,
      );
}

function judgeFolder(file, exclude) {
  const inFolder = path.posix.join(path.posix.dirname(file), NAME_ONLY);
  const withoutCondition = exclude.filter(({ content }) => content === undefined);
  return reasonToExclude(inFolder, withoutCondition);
}

function judgeFile(context) {
  const { file, registry, data, isInProject } = context;
  const { base, ext } = extractNormalizedExtension(file);
  const isCovered =
    registry.coveredExtensions.has(ext) || registry.coveredFilenames.has(base.toLowerCase());
  const reason =
    (isCovered ? undefined : reasonToExclude(file, data)) ?? judgeFolder(file, registry.exclude);
  if (reason !== undefined) {
    return { reason };
  }
  const templates = registry.exclude.filter(({ content }) => content === TEMPLATE);
  const templateReason = reasonToExclude(file, templates);
  if (templateReason !== undefined) {
    return judgeTemplate(context, templateReason);
  }
  if (registry.coveredFilenames.has(base.toLowerCase())) {
    return CHECKED;
  }
  if (ext === "") {
    return judgeFileWithoutExtension(context, base);
  }
  const listed = judgeExclusion(context);
  if (listed) {
    return listed;
  }
  return registry.coveredExtensions.has(ext)
    ? judgeCoveredExtension({ file, ext, registry, isInProject })
    : uncoveredExtension(file, ext);
}

function judgeName(file) {
  if (!UNREADABLE_NAME_RE.test(file)) {
    return undefined;
  }
  const shown = JSON.stringify(file).replace(
    /[\u007F-\u009F]/gu,
    (mark) => `\\u${mark.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return uncovered(
    "unreadable-file-name",
    { file },
    "its name has a backslash, a control character or a byte that is not UTF-8. Tools read such a name as another path or as two names, so a check can miss the file. Fix: rename the file with 'git mv'. Not a fix: an exclusion.",
    shown,
  );
}

function hasKnownType(file, { coveredExtensions, exclude }) {
  const { base, ext } = extractNormalizedExtension(file);
  return coveredExtensions.has(ext) || reasonToExclude(base, exclude) !== undefined;
}

function readRepositoryData(root, { repositoryExclusions }) {
  const repository = readRepositoryName(root)?.toLowerCase();
  return repositoryExclusions.filter(({ repo }) => repo.toLowerCase() === repository);
}

export function evaluateLanguageCoverage({
  files,
  root = process.cwd(),
  registry = loadLanguageCoverageRegistry(),
  repositoryExclude = [],
}) {
  const badNames = files.map(judgeName).filter(Boolean);
  const tracked = files.filter((file) => judgeName(file) === undefined);
  const data = readRepositoryData(root, registry);
  const unexplained = repositoryExclude.filter(
    ({ finding, isLastResort, matches }) =>
      finding && !isLastResort && tracked.some((file) => matches({ file })),
  );
  const mediaTypes = readMediaTypes(root, tracked);
  const judgeBinary = createBinaryJudge({
    mediaTypes,
    root,
    binaries: registry.raw.binaries,
    isKnownType: (file) => hasKnownType(file, registry),
    isData: (file) => reasonToExclude(file, data) !== undefined,
  });
  const modes = readTrackedModes(root);
  const isInProject = createProjectLookup(root);
  const findings = new Set([...badNames, ...unexplained].map(({ finding }) => finding));
  const excluded = {};
  let checked = 0;
  for (const file of tracked) {
    const verdict =
      judgeBinary(file) ??
      judgeFile({ file, root, registry, data, mediaTypes, modes, isInProject });
    const { finding, reason } =
      verdict === CHECKED
        ? (repositoryExclude.find(({ matches }) => matches({ file })) ?? CHECKED)
        : verdict;
    if (finding) {
      findings.add(finding);
    } else if (reason === undefined) {
      checked += 1;
    } else {
      excluded[reason] = (excluded[reason] ?? 0) + 1;
    }
  }
  return { findings: [...findings], stats: { checked, excluded } };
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
    typeof capabilities[role] === "string"
      ? capabilities[role].split("+").map((tool) => ({ role, tool }))
      : [],
  );
}

function languageSamples(entry) {
  const withoutExtension = entry.interpreters ? [NAME_ONLY] : [];
  return [
    ...entry.extensions.map((ext) => `${NAME_ONLY}${ext}`),
    ...(entry.filenames ?? []),
    ...withoutExtension,
  ];
}

function evaluateLanguageHooks(language, entry, hooks) {
  const findings = [];
  const unhooked = new Set();
  const samples = languageSamples(entry);
  const claims = claimedTools(entry.capabilities);
  const isHooked = ({ role, tool }, sample) =>
    hooks.some(({ job, tools }) => tools[role]?.includes(tool) && jobCovers(job, sample));
  const isLeftToOtherTool = ({ role }, sample) =>
    sample === NAME_ONLY && claims.some((claim) => claim.role === role && isHooked(claim, sample));
  for (const claim of claims) {
    const { role, tool } = claim;
    const unread = samples.filter((sample) => !isHooked(claim, sample));
    const missed = unread.filter((sample) => !isLeftToOtherTool(claim, sample));
    const hasNoHook = unread.length === samples.length;
    if (hasNoHook) {
      unhooked.add(`${role} ${tool}`);
    }
    if (missed.length > 0 && !(hasNoHook && entry.noCommitHook?.[role]?.[tool])) {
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
  return Buffer.concat(chunks).toString("utf8").split(/\r?\n/u).filter(Boolean);
}

function formatStats({ checked, excluded }) {
  const reasons = Object.entries(excluded).sort(([, a], [, b]) => b - a);
  const total = reasons.reduce((sum, [, count]) => sum + count, 0);
  return [
    `language-coverage: ${checked} file(s) checked, ${total} excluded.`,
    ...reasons.map(([reason, count]) => `  ${count}: ${reason}`),
  ]
    .map((line) => `${line}\n`)
    .join("");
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
  const { findings, stats } = evaluateLanguageCoverage({
    files,
    root,
    registry,
    repositoryExclude: readRepositoryExclude(root, files),
  });
  if (path.relative(STANDARDS_ROOT, root) === "") {
    findings.push(...evaluateHookCoverage({ registry, pipeline: await loadPipeline() }));
  }
  if (values.json) {
    stdout.write(`${JSON.stringify({ ok: findings.length === 0, findings, stats }, null, 2)}\n`);
  } else {
    stdout.write(formatStats(stats));
    for (const item of findings) {
      stderr.write(`${item.message}\n`);
    }
  }
  return findings.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
