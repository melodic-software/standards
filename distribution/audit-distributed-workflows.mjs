#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

const GIT_REF_NOT_FOUND = 2;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW_DIRECTORY = ".github/workflows";
const CI_WORKFLOWS_URL = "https://github.com/melodic-software/ci-workflows.git";
const CI_WORKFLOWS_REFERENCE = /^melodic-software\/ci-workflows\/([^@]+)@(.+)$/u;
const INLINE_IGNORE = /#.*zizmor:\s*ignore\[/u;
const EDIT_SOURCE = "edit distribution/render-workflow-callers.mjs when it renders the file";
const NOT_A_FIX =
  "Not a fix: an inline ignore, any other ignore entry, or taking the component out of the manifest.";
const WORKFLOW_RUN_EXCEPTION =
  'One exception, for dangerous-triggers on a workflow_run caller that runs no code from outside the repository: add its delivered file name to .github/zizmor.yaml and its reason to components/zizmor/README.md, "Ignored callers".';

function addDeliveredWorkflow(delivered, source, destination) {
  const normalized = path.posix.normalize(destination);
  if (path.posix.dirname(normalized) !== WORKFLOW_DIRECTORY) return false;
  const fileName = path.posix.basename(normalized);
  delivered.set(`${source}\0${fileName}`, { source, fileName });
  return true;
}

function collectTargetWorkflows(manifest, delivered) {
  const managedDeliveries = new Set();
  for (const target of Object.values(manifest.targets ?? {})) {
    for (const component of target.managed ?? []) {
      const files = {
        ...manifest.components?.[component]?.files,
        ...target["dest-overrides"]?.[component],
      };
      for (const [source, destination] of Object.entries(files)) {
        if (addDeliveredWorkflow(delivered, source, destination)) {
          managedDeliveries.add(`${component}\0${source}`);
        }
      }
    }
  }
  return managedDeliveries;
}

function listDeliveredWorkflows(manifest) {
  const delivered = new Map();
  const managedDeliveries = collectTargetWorkflows(manifest, delivered);
  for (const [componentName, component] of Object.entries(manifest.components ?? {})) {
    for (const [source, destination] of Object.entries(component?.files ?? {})) {
      if (managedDeliveries.has(`${componentName}\0${source}`)) continue;
      addDeliveredWorkflow(delivered, source, destination);
    }
  }
  return [...delivered.values()];
}

function listCiWorkflowsReferences(workflow) {
  const uses = Object.values(workflow.jobs ?? {}).flatMap((job) => [
    job.uses,
    ...(job.steps ?? []).flatMap((step) => step.parallel ?? [step]).map((step) => step.uses),
  ]);
  return uses.flatMap((reference) => {
    const match = CI_WORKFLOWS_REFERENCE.exec(reference ?? "");
    return match ? [{ reference, target: match[1], ref: match[2] }] : [];
  });
}

function runGit(repository, args) {
  return spawnSync("git", ["-C", repository, ...args], { encoding: "utf8" });
}

function fetchCommit(repository, url, ref) {
  const fetched = runGit(repository, ["fetch", "--quiet", "--depth=1", url, ref]);
  if (fetched.status === 0) return runGit(repository, ["rev-parse", "FETCH_HEAD"]).stdout.trim();
  const listed = runGit(repository, [
    ...["ls-remote", "--exit-code", url],
    ...[`refs/heads/${ref}`, `refs/tags/${ref}`],
  ]);
  if (listed.status === GIT_REF_NOT_FOUND) return "";
  throw new Error(
    `could not read ${ref} from ${url}, so no workflow reference was checked. Fix: check the network and GitHub's status, then run again. git says: ${fetched.stderr.trim()}`,
  );
}

function createReferenceChecker(scratch, url) {
  const repository = path.join(scratch, "ci-workflows.git");
  runGit(scratch, ["init", "--quiet", "--bare", repository]);
  const commits = new Map();
  return ({ target, ref }) => {
    if (!commits.has(ref)) commits.set(ref, fetchCommit(repository, url, ref));
    const commit = commits.get(ref);
    if (!commit) return `ref ${ref} does not exist in melodic-software/ci-workflows`;
    const files = target.startsWith(`${WORKFLOW_DIRECTORY}/`)
      ? [target]
      : [`${target}/action.yml`, `${target}/action.yaml`];
    const found = runGit(repository, ["ls-tree", "--name-only", commit, "--", ...files]);
    return found.stdout.trim() ? "" : `${target} does not exist at ${ref}`;
  };
}

function findBrokenReferences({ root, sources, scratch, ciWorkflowsUrl }) {
  const check = createReferenceChecker(scratch, ciWorkflowsUrl);
  return sources.flatMap((source) =>
    listCiWorkflowsReferences(parseYaml(fs.readFileSync(path.join(root, source), "utf8")))
      .map((reference) => ({ reference: reference.reference, problem: check(reference) }))
      .filter(({ problem }) => problem)
      .map(
        ({ reference, problem }) =>
          `${source}: uses ${reference}, but ${problem}. Fix: name a workflow or action that exists there; ${EDIT_SOURCE}. Not a fix: taking the component out of the manifest.`,
      ),
  );
}

function findInlineIgnores(root, sources) {
  return sources.flatMap((source) =>
    fs
      .readFileSync(path.join(root, source), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        INLINE_IGNORE.test(line)
          ? [
              `${source}:${String(index + 1)}: an inline zizmor ignore would reach every repository that receives this workflow. Fix: delete the ignore and correct what zizmor reports; ${EDIT_SOURCE}. ${WORKFLOW_RUN_EXCEPTION} Not a fix: giving the ignore a reason.`,
            ]
          : [],
      ),
  );
}

function groupIntoFolders(workflows) {
  const folders = [];
  for (const workflow of workflows) {
    const folder = folders.find((names) => !names.has(workflow.fileName));
    if (folder) folder.set(workflow.fileName, workflow.source);
    else folders.push(new Map([[workflow.fileName, workflow.source]]));
  }
  return folders;
}

function lintFolder({ root, folder, scratch, index }) {
  const repository = path.join(scratch, String(index));
  const directory = path.join(repository, WORKFLOW_DIRECTORY);
  fs.mkdirSync(directory, { recursive: true });
  for (const [fileName, source] of folder) {
    fs.copyFileSync(path.join(root, source), path.join(directory, fileName));
  }
  const files = [...folder.keys()].map((fileName) => path.join(directory, fileName));
  const linters = [
    ["actionlint", ["-no-color", "-config-file", path.join(root, ".github/actionlint.yaml")]],
    [
      "zizmor",
      [
        "--offline",
        "--no-progress",
        "--color=never",
        `--config=${path.join(root, ".github/zizmor.yaml")}`,
      ],
    ],
  ];
  return linters.flatMap(([linter, args]) => {
    const result = spawnSync(linter, [...args, ...files], { encoding: "utf8" });
    if (result.error) {
      throw new Error(
        `${linter} could not start (${result.error.code}). Install it, then run again.`,
      );
    }
    if (result.status === 0) return [];
    const output = `${result.stdout}${result.stderr}`.replaceAll(`${directory}/`, "");
    const exception = output.includes("dangerous-triggers") ? ` ${WORKFLOW_RUN_EXCEPTION}` : "";
    const names = [...folder].map(([fileName, source]) => `  ${fileName} is ${source}`).join("\n");
    return [
      `${linter} rejects a distributed workflow:\n${output}\n${names}\nFix: correct that source; ${EDIT_SOURCE}.${exception} ${NOT_A_FIX}`,
    ];
  });
}

export function auditDistributedWorkflows({ root, ciWorkflowsUrl }) {
  const manifest = parseYaml(
    fs.readFileSync(path.join(root, "distribution/sync-manifest.yml"), "utf8"),
  );
  const workflows = listDeliveredWorkflows(manifest);
  const sources = [...new Set(workflows.map(({ source }) => source))];
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "distributed-workflows-"));
  try {
    const findings = groupIntoFolders(workflows).flatMap((folder, index) =>
      lintFolder({ root, folder, scratch, index }),
    );
    findings.push(
      ...findInlineIgnores(root, sources),
      ...findBrokenReferences({ root, sources, scratch, ciWorkflowsUrl }),
    );
    return { sources, findings };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { sources, findings } = auditDistributedWorkflows({
    root: ROOT,
    ciWorkflowsUrl: CI_WORKFLOWS_URL,
  });
  for (const finding of findings) process.stderr.write(`error: ${finding}\n`);
  if (findings.length > 0) process.exit(1);
  process.stdout.write(`ok: ${String(sources.length)} distributed workflows\n`);
}
