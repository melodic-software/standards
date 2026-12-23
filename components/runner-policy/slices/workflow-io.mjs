import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { LineCounter, parseDocument } from "yaml";

import { isMapping } from "../policy-input.mjs";
import { ACTIONS_LOCK_PATH, finding, YAML_PARSE_OPTIONS } from "./constants.mjs";

const COMMENT_HEX_TOKENS = /(?<=^|[^0-9a-f])[0-9a-f]{7,40}(?=[^0-9a-f]|$)/giu;

function parseYamlMapping(source, file, noun = "workflow") {
  const document = parseDocument(source, YAML_PARSE_OPTIONS);
  if (document.errors.length > 0) {
    throw new Error(document.errors.map((error) => error.message).join("; "));
  }
  const value = document.toJS({ maxAliasCount: 0 });
  if (!isMapping(value)) {
    throw new Error(`${file} must contain a ${noun} mapping`);
  }
  return value;
}

function parseWorkflow(source, file) {
  const workflow = parseYamlMapping(source, file);
  if (!isMapping(workflow.jobs)) {
    throw new Error(`${file} must contain a jobs mapping`);
  }
  return workflow;
}

function isShaClaim(token) {
  return token.length === 40 || (/[0-9]/u.test(token) && /[a-f]/iu.test(token));
}

function collectStepUsesPaths(steps, prefix, paths) {
  if (!Array.isArray(steps)) {
    return;
  }
  for (const [index, step] of steps.entries()) {
    if (!isMapping(step)) {
      continue;
    }
    paths.push([...prefix, index, "uses"]);
    if (Array.isArray(step.parallel)) {
      collectStepUsesPaths(step.parallel, [...prefix, index, "parallel"], paths);
    }
  }
}

function pinnedUsesEntries(source, workflow) {
  const lineCounter = new LineCounter();
  const document = parseDocument(source, { ...YAML_PARSE_OPTIONS, lineCounter });
  const entries = [];
  for (const [jobId, job] of Object.entries(workflow?.jobs ?? {})) {
    if (!isMapping(job)) {
      continue;
    }
    const paths = [["jobs", jobId, "uses"]];
    collectStepUsesPaths(job.steps, ["jobs", jobId, "steps"], paths);
    for (const parts of paths) {
      const node = document.getIn(parts, true);
      const pinned =
        typeof node?.value === "string" && node.value.match(/@(?<sha>[0-9a-f]{40})$/iu);
      if (!pinned || !Array.isArray(node.range)) {
        continue;
      }
      const trailing = source.slice(node.range[1], node.range[2] ?? node.range[1]);
      const comment = trailing.match(/^\s+#\s*(?<comment>[^\r\n]*)(?:\r?\n)?$/u);
      if (comment) {
        entries.push({
          comment: comment.groups.comment,
          line: lineCounter.linePos(node.range[0]).line,
          sha: pinned.groups.sha,
        });
      }
    }
  }
  return entries;
}

export function pinProvenanceFindings(source, file, workflow) {
  const findings = [];
  for (const { comment, line, sha } of pinnedUsesEntries(source, workflow)) {
    for (const token of comment.match(COMMENT_HEX_TOKENS) ?? []) {
      if (isShaClaim(token) && !sha.toLowerCase().startsWith(token.toLowerCase())) {
        findings.push(
          finding(
            "pin-provenance-drift",
            file,
            undefined,
            `line ${line}: pin comment claims commit ${token}, but the ` +
              `reference pins ${sha.slice(0, 12)}; update the provenance ` +
              "comment in the same change as the pin",
          ),
        );
      }
    }
  }
  return findings;
}

export async function readActionsLock(root) {
  const absoluteFile = path.join(root, ACTIONS_LOCK_PATH);
  let stat;
  try {
    stat = await lstat(absoluteFile);
  } catch (error) {
    if (error.code === "ENOENT") {
      return { present: false };
    }
    return { present: true, error: `${ACTIONS_LOCK_PATH} could not be read: ${error.message}` };
  }
  if (stat.isSymbolicLink()) {
    return {
      present: true,
      error: `${ACTIONS_LOCK_PATH} must be a regular file; workflow symlinks are forbidden`,
    };
  }
  if (!stat.isFile()) {
    return {
      present: true,
      error: `${ACTIONS_LOCK_PATH} must be a regular file`,
    };
  }
  try {
    const source = await readFile(absoluteFile, "utf8");
    return { present: true, lock: parseYamlMapping(source, ACTIONS_LOCK_PATH, "lockfile") };
  } catch (error) {
    return { present: true, error: error.message };
  }
}

/** The files among `entries`, by path from the root, each with its parsed document or the reason it has none. */
async function indexFiles(root, entries, documentKey, parse) {
  const records = new Map();
  for (const { entry, file } of entries.sort((left, right) =>
    left.file.localeCompare(right.file),
  )) {
    if (entry.isSymbolicLink()) {
      records.set(file, {
        file,
        error: `${file} must be a regular file; ${documentKey} symlinks are forbidden`,
      });
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    let source;
    try {
      source = await readFile(path.join(root, file), "utf8");
      records.set(file, { file, source, [documentKey]: parse(source, file) });
    } catch (error) {
      records.set(file, { file, source, error: error.message });
    }
  }
  return records;
}

async function listDirectory(root, directory, options = {}) {
  try {
    const entries = await readdir(path.join(root, directory), { withFileTypes: true, ...options });
    return entries.map((entry) => ({
      entry,
      file: path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
    }));
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

export async function repositoryWorkflowIndex(root) {
  const entries = await listDirectory(root, ".github/workflows");
  return indexFiles(
    root,
    entries.filter(({ entry }) => /\.ya?ml$/i.test(entry.name)),
    "workflow",
    parseWorkflow,
  );
}

/** The repository's own `action.yml` files. A linked folder would hide one, so every symlink is an error. */
export async function repositoryActionIndex(root) {
  const entries = await listDirectory(root, ".github/actions", { recursive: true });
  return indexFiles(
    root,
    entries.filter(
      ({ entry, file }) =>
        !file.includes("/node_modules/") &&
        (entry.isSymbolicLink() || /^action\.ya?ml$/u.test(entry.name)),
    ),
    "action",
    (source, file) => parseYamlMapping(source, file, "action"),
  );
}
