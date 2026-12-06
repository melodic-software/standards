import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { parseDocument } from "yaml";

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
  const document = parseDocument(source, YAML_PARSE_OPTIONS);
  const lineStarts = [0];
  for (const match of source.matchAll(/\n/gu)) {
    lineStarts.push(match.index + 1);
  }
  const lineIndexAt = (offset) => {
    let low = 0;
    let high = lineStarts.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (lineStarts[middle] <= offset) low = middle;
      else high = middle;
    }
    return low;
  };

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
          line: lineIndexAt(node.range[0]) + 1,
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
  const absoluteFile = path.join(root, ".github", "workflows", "actions.lock");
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

export async function repositoryWorkflowIndex(root) {
  const directory = path.join(root, ".github", "workflows");
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") {
      return new Map();
    }
    throw error;
  }
  const records = new Map();
  for (const entry of entries
    .filter((candidate) => /\.ya?ml$/i.test(candidate.name))
    .sort((left, right) => left.name.localeCompare(right.name))) {
    const file = `.github/workflows/${entry.name}`;
    const absoluteFile = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      records.set(file, {
        file,
        absoluteFile,
        error: `${file} must be a regular file; workflow symlinks are forbidden`,
      });
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    let source;
    try {
      source = await readFile(absoluteFile, "utf8");
      records.set(file, {
        file,
        absoluteFile,
        source,
        workflow: parseWorkflow(source, file),
      });
    } catch (error) {
      records.set(file, { file, absoluteFile, source, error: error.message });
    }
  }
  return records;
}
