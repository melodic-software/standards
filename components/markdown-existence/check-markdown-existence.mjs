#!/usr/bin/env node

import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { globToRegExp } from "../max-file-lines/check-max-file-lines.mjs";
import {
  listChanges,
  listWorktreeChanges,
  readFileAt,
  readRepositoryName,
  resolveBase,
  resolveCommit,
} from "../max-file-lines/git-changes.mjs";

const POLICY_PATH = path.join(import.meta.dirname, "policy.json");
export const CONFIG_REL = ".github/markdown-existence.json";
const MARKDOWN = /\.(?:md|markdown|mdx)$/i;
const GIT_INDEX = "";
const GUIDANCE =
  "Fix: put a decision in an ADR (docs/adr/), a word's meaning in the glossary (GLOSSARY.md), usage in the command's help, and delete the rest. " +
  `Only for a file that standards/engineering/documentation-existence.md keeps, add { "glob", "reason" } to "allow" in ${CONFIG_REL}.`;

function namesSomething(glob) {
  const segments = glob.split("/");
  segments.push(segments.pop().replace(/\.[^.]*$/, ""));
  return segments.some((segment) => /[^*?]/.test(segment));
}

export function validateConfig(config) {
  const extra = Object.keys(config).filter(
    (key) => !["$schema", "schemaVersion", "allow"].includes(key),
  );
  if (config.schemaVersion !== 1 || !Array.isArray(config.allow) || extra.length > 0) {
    throw new Error('expected only "schemaVersion": 1 and an "allow" array');
  }
  for (const [index, entry] of config.allow.entries()) {
    const { glob, reason, ...rest } = entry ?? {};
    const isText = (value) => typeof value === "string" && value.trim() !== "";
    if (!isText(glob) || !isText(reason) || Object.keys(rest).length > 0) {
      throw new Error(
        `allow[${index}] must hold a non-empty "glob" and "reason", and nothing else`,
      );
    }
    if (!namesSomething(glob)) {
      throw new Error(`allow[${index}] "${glob}" allows everything; name a folder or a file`);
    }
  }
  return config;
}

function readConfig(text) {
  if (text === null) {
    return { allow: [] };
  }
  try {
    return validateConfig(JSON.parse(text));
  } catch (error) {
    throw new Error(`${CONFIG_REL}: ${error.message}`);
  }
}

function readWorktreeConfig(root) {
  try {
    return readFileSync(path.join(root, CONFIG_REL), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function compileAllowed(config, repo) {
  const policy = JSON.parse(readFileSync(POLICY_PATH, "utf8"));
  const own = policy.repositoryAllowances.filter(
    (entry) => entry.repo.toLowerCase() === repo?.toLowerCase(),
  );
  return [
    ...policy.allowedGlobs.map(({ glob }) => glob),
    ...own.flatMap(({ globs }) => globs),
    ...config.allow.map(({ glob }) => glob),
  ].map(globToRegExp);
}

function newMarkdown(changes) {
  return changes
    .filter(({ file, baseFile, baseBlob }) => baseBlob === null || baseFile !== file)
    .map(({ file }) => file)
    .filter((file) => MARKDOWN.test(file));
}

// During a merge a file is new only if neither parent has it.
function listNewStaged(root, stagedFiles) {
  const wanted = new Set(
    stagedFiles.map((file) =>
      path.relative(root, path.resolve(root, file)).split(path.sep).join("/"),
    ),
  );
  let added = newMarkdown(listChanges(root, null, { staged: true })).filter((file) =>
    wanted.has(file),
  );
  if (resolveCommit(root, "MERGE_HEAD") !== null) {
    const againstMerged = new Set(newMarkdown(listChanges(root, "MERGE_HEAD", { staged: true })));
    added = added.filter((file) => againstMerged.has(file));
  }
  return added;
}

function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { default: ".", type: "string" },
      repo: { type: "string" },
      "base-ref": { type: "string" },
      files: { default: false, type: "boolean" },
    },
  });
  const baseRef = values["base-ref"];
  if ((values.files && baseRef !== undefined) || (!values.files && positionals.length > 0)) {
    throw new Error("pass either --base-ref <ref> or --files -- <staged paths>");
  }
  if (!values.files && baseRef === undefined) {
    process.stdout.write("markdown-existence: no --base-ref, so nothing was compared.\n");
    return 0;
  }
  const root = path.resolve(values.root);
  const config = readConfig(
    values.files ? readFileAt(root, GIT_INDEX, CONFIG_REL) : readWorktreeConfig(root),
  );
  const allowed = compileAllowed(config, values.repo ?? readRepositoryName(root));
  const added = values.files
    ? listNewStaged(root, positionals)
    : newMarkdown(listWorktreeChanges(root, resolveBase(root, baseRef).ref));
  const refused = added.filter((file) => !allowed.some((matcher) => matcher.test(file)));
  for (const file of refused) {
    process.stderr.write(`${file}: markdown-existence: a new Markdown file is not allowed here.\n`);
  }
  if (refused.length > 0) {
    process.stderr.write(`${GUIDANCE}\n`);
  }
  process.stdout.write(
    `markdown-existence: ${added.length} new Markdown file(s) checked, ${refused.length} finding(s).\n`,
  );
  return refused.length === 0 ? 0 : 1;
}

const entryPoint = process.argv[1];
if (entryPoint && realpathSync(entryPoint) === realpathSync(import.meta.filename)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`markdown-existence: ${error.message}\n`);
    process.exitCode = 2;
  }
}
