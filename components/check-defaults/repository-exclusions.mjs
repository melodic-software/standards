import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { parseJsonc, readIncludes } from "../lefthook/lib/biome-includes.mjs";
import { findRepositoryFile } from "../lefthook/lib/biome-layers.mjs";
import { readWorktreeSettings } from "../lefthook/lib/check-settings.mjs";
import { listWholeFileExclusions } from "../lefthook/lib/static-analysis-scope.mjs";
import {
  readYamlEntries,
  scanConfigSuppressions,
} from "../policy-ratchets/lib/suppression-configs.mjs";

const MARKDOWN_RE = /\.(?:md|markdown)$/iu;
const MARKDOWNLINT_OPTIONS = [".markdownlint-cli2.jsonc", ".markdownlint-cli2.yaml"];
const MARKDOWNLINT_RULES = ["jsonc", "json", "yaml", "yml"].map((type) => `.markdownlint.${type}`);
const REPOSITORY_ROOT = ".";
const PLAIN_FOLDER_RE = /^(?:\*\*\/)?[^*?[\]{}()!]+$/u;
const GLOB_MARK_RE = /[*?[\]{}()!]/u;
const REASON_FORM = '"outside-limit: <why>: <link to the evidence>"';

export const showControlCharacters = (text) =>
  text.replace(/\p{Cc}/gu, (mark) => `\\u${mark.charCodeAt(0).toString(16).padStart(4, "0")}`);

const withoutDots = (text) => text.replaceAll(".", ":");

const matchesAny = (file, globs) =>
  globs.some((glob) => path.posix.matchesGlob(withoutDots(file), withoutDots(glob)));

const unexplained = (config, message) => ({
  rule: "unexplained-exclusion",
  file: config,
  extension: "",
  message: `${config}: ${message}`,
});

function describeWithoutReason({ config, setting, pattern, tool }) {
  const commentHome = config.endsWith(".json")
    ? " (first rename biome.json to biome.jsonc and update every reference to it: only that file can hold comments)"
    : "";
  return unexplained(
    config,
    `${setting} leaves files out with '${showControlCharacters(pattern)}' and gives no reason. Fix: delete the entry so that ${tool} reads the files. Only when a tool or owner outside the file forces it, write ${REASON_FORM} in the comment directly above the entry${commentHome}. Not a fix: a reason that is not true, or moving the entry to another file.`,
  );
}

function readReasons(config, text) {
  return new Map(
    scanConfigSuppressions(config, text).map(({ scope, reason }) => [scope, reason?.text.trim()]),
  );
}

function isLeftOutByBiome(file, pattern) {
  const glob = pattern.replace(/^!!?/u, "");
  return matchesAny(file, [glob, `${glob}/**`]);
}

function readBiomeExclude(root) {
  const configPath = findRepositoryFile(root);
  if (!configPath) return [];
  const config = path.basename(configPath);
  const reasons = readReasons(config, readFileSync(configPath, "utf8"));
  return readIncludes(configPath)
    .own.filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => {
      const reason = reasons.get(pattern);
      const entry = { config, setting: "files.includes", pattern, tool: "Biome" };
      const verdict = reason ? { reason } : { finding: describeWithoutReason(entry) };
      return { ...verdict, matches: ({ file }) => isLeftOutByBiome(file, pattern) };
    });
}

const normalizeGlob = (glob) =>
  glob
    .replace(/\\(.)/gu, (_, mark) => (GLOB_MARK_RE.test(mark) ? `[${mark}]` : mark))
    .replace(/^(?:\.\/)+/u, "")
    .replace(/\/+$/u, "");

function isLeftOutOfRun(file, pattern) {
  const glob = normalizeGlob(pattern).replace(/^\/+/u, "");
  return matchesAny(file, PLAIN_FOLDER_RE.test(glob) ? [glob, `${glob}/**`] : [glob]);
}

const isDoubleNegation = (pattern) => pattern.startsWith("!");

const listStrings = (value) =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : undefined;

function parseMarkdownlintOptions(name, text, reasons) {
  if (name.endsWith(".yaml")) {
    const scopes = [...reasons.keys()].filter(Boolean);
    const globs = readYamlEntries(text).filter(({ path: [setting] }) => setting === "globs");
    return {
      ignores: scopes.length > 0 ? scopes : undefined,
      globs: globs.map(({ value }) => value),
    };
  }
  try {
    const { ignores, globs } = parseJsonc(text) ?? {};
    return { ignores: listStrings(ignores), globs: listStrings(globs) ?? [] };
  } catch {
    return { ignores: undefined, globs: [] };
  }
}

function readMarkdownlintOptions(root, folder) {
  const name = MARKDOWNLINT_OPTIONS.find((each) => existsSync(path.join(root, folder, each)));
  if (name === undefined) return undefined;
  const config = path.posix.join(folder, name);
  const text = readFileSync(path.join(root, config), "utf8");
  const reasons = readReasons(config, text);
  const { ignores, globs } = parseMarkdownlintOptions(name, text, reasons);
  const toEntry = (pattern) => {
    const reason = reasons.get(pattern);
    const entry = { config, setting: "ignores", pattern, tool: "markdownlint" };
    return { pattern, ...(reason ? { reason } : { finding: describeWithoutReason(entry) }) };
  };
  return { config, globs, ignores: ignores?.map(toEntry) };
}

function createFolderLookup(root) {
  const known = new Map();
  const readFolder = (folder) => {
    if (!known.has(folder)) {
      const options = readMarkdownlintOptions(root, folder);
      const hasConfig =
        options !== undefined ||
        folder === REPOSITORY_ROOT ||
        MARKDOWNLINT_RULES.some((name) => existsSync(path.join(root, folder, name)));
      const parent = folder === REPOSITORY_ROOT ? {} : readFolder(path.posix.dirname(folder));
      known.set(folder, {
        options,
        base: hasConfig ? folder : parent.base,
        ignores: options?.ignores ?? parent.ignores ?? [],
      });
    }
    return known.get(folder);
  };
  return readFolder;
}

function findIgnoring(file, readFolder) {
  const ofRepository = readFolder(REPOSITORY_ROOT).ignores.filter(
    ({ pattern }) => isDoubleNegation(pattern) || isLeftOutOfRun(file, pattern),
  );
  const { base, ignores } = readFolder(path.posix.dirname(file));
  const nameInBase = path.posix.relative(base, file);
  const ofFolder = ignores.filter(
    ({ pattern }) => isDoubleNegation(pattern) || matchesAny(nameInBase, [normalizeGlob(pattern)]),
  );
  return [...ofRepository, ...ofFolder];
}

const splitGlobs = (value) => [value ?? []].flat().join(" ").split(/\s+/u).filter(Boolean);

function describeWithoutPlace({ config, setting, pattern }) {
  const cause = pattern
    ? `leaves Markdown files out with '${showControlCharacters(pattern)}'`
    : "leaves Markdown out";
  return unexplained(
    config,
    `${setting} ${cause}, and no reason is possible there. Fix: correct the setting so that markdownlint reads the files. Only when a tool or owner outside the files forces it, name them in "ignores" of .markdownlint-cli2.jsonc instead, with ${REASON_FORM} in the comment directly above the entry. Not a fix: a reason that is not true.`,
  );
}

function readMarkdownSelection(settings, options) {
  const { markdownGlobs, markdownExtraGlobs } = settings?.checks?.runChecks ?? {};
  const chosen = splitGlobs(markdownGlobs);
  const hasChosen = chosen.length > 0;
  const setting = `checks.runChecks.${hasChosen ? "markdownGlobs" : "markdownExtraGlobs"}`;
  const toEntry = (place) => (glob) => {
    const pattern = glob.replace(/^#/u, "!");
    const isNegated = pattern.startsWith("!");
    const finding = describeWithoutPlace({ ...place, pattern });
    return { glob: pattern.replace(/^!/u, ""), isNegated, finding, isLastResort: true };
  };
  const ofRun = { config: settings?.file, setting };
  return {
    start: hasChosen ? { finding: describeWithoutPlace(ofRun), isLastResort: true } : undefined,
    entries: [
      ...(hasChosen ? chosen : splitGlobs(markdownExtraGlobs)).map(toEntry(ofRun)),
      ...(options?.globs ?? []).map(toEntry({ config: options?.config, setting: "globs" })),
    ],
  };
}

function findDeselecting(file, { start, entries }) {
  let cause = start;
  for (const entry of entries) {
    const isCause = entry.isNegated && cause === undefined;
    const isSelected = !entry.isNegated && cause !== undefined;
    if ((isCause || isSelected) && isLeftOutOfRun(file, entry.glob)) {
      cause = isCause ? entry : undefined;
    }
  }
  return cause;
}

function readMarkdownExclude(root, files, settings) {
  const readFolder = createFolderLookup(root);
  const selection = readMarkdownSelection(settings, readFolder(REPOSITORY_ROOT).options);
  const leftOut = new Map();
  for (const file of files.filter((name) => MARKDOWN_RE.test(name))) {
    const causes = [...findIgnoring(file, readFolder), findDeselecting(file, selection)];
    for (const cause of causes.filter(Boolean)) {
      leftOut.set(cause, (leftOut.get(cause) ?? new Set()).add(file));
    }
  }
  return [...leftOut].map(([{ reason, finding, isLastResort }, names]) => ({
    ...(reason ? { reason } : { finding, isLastResort }),
    matches: ({ file }) => names.has(file),
  }));
}

export function readRepositoryExclude(root, files) {
  const settings = readWorktreeSettings(root);
  const checks = settings?.checks ?? {};
  const byTool = Object.keys(checks.staticAnalysis?.tools ?? {}).flatMap((tool) =>
    listWholeFileExclusions(tool, checks),
  );
  return [...byTool, ...readBiomeExclude(root), ...readMarkdownExclude(root, files, settings)];
}
