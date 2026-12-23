#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW_DIRECTORY = ".github/workflows";
const CI_WORKFLOWS_REFERENCE = /^melodic-software\/ci-workflows\/([^@]+)@(.+)$/u;
const NOT_A_FIX = "Not a fix: an ignore entry, or taking the component out of the manifest.";

export function listDeliveredWorkflows(manifest) {
  const delivered = new Map();
  for (const target of Object.values(manifest.targets)) {
    for (const component of target.managed ?? []) {
      const files = {
        ...manifest.components[component].files,
        ...target["dest-overrides"]?.[component],
      };
      for (const [source, destination] of Object.entries(files)) {
        if (path.posix.dirname(destination) !== WORKFLOW_DIRECTORY) continue;
        const fileName = path.posix.basename(destination);
        delivered.set(`${source} ${fileName}`, { source, fileName });
      }
    }
  }
  return [...delivered.values()];
}

export function listCiWorkflowsReferences(workflow) {
  const jobs = Object.values(workflow.jobs ?? {});
  const uses = jobs.flatMap((job) => [job.uses, ...(job.steps ?? []).map((step) => step.uses)]);
  return uses.flatMap((reference) => {
    const match = CI_WORKFLOWS_REFERENCE.exec(reference ?? "");
    return match ? [{ reference, target: match[1], ref: match[2] }] : [];
  });
}

function runGit(repository, args) {
  return spawnSync("git", ["-C", repository, ...args], { encoding: "utf8" });
}

function createReferenceChecker(ciWorkflowsDirectory) {
  const commits = new Map();
  const resolveCommit = (ref) => {
    if (!commits.has(ref)) {
      const fetched = runGit(ciWorkflowsDirectory, [
        "fetch",
        "--quiet",
        "--depth=1",
        "origin",
        ref,
      ]);
      const parsed = runGit(ciWorkflowsDirectory, ["rev-parse", "FETCH_HEAD"]);
      commits.set(ref, fetched.status === 0 ? parsed.stdout.trim() : "");
    }
    return commits.get(ref);
  };
  return ({ target, ref }) => {
    const commit = resolveCommit(ref);
    if (!commit) return `ref ${ref} does not exist in melodic-software/ci-workflows`;
    const files = target.startsWith(`${WORKFLOW_DIRECTORY}/`)
      ? [target]
      : [`${target}/action.yml`, `${target}/action.yaml`];
    const found = runGit(ciWorkflowsDirectory, ["ls-tree", "--name-only", commit, "--", ...files]);
    return found.stdout.trim() ? "" : `${target} does not exist at ${ref}`;
  };
}

function findBrokenReferences(root, sources, ciWorkflowsDirectory) {
  const check = createReferenceChecker(ciWorkflowsDirectory);
  return sources.flatMap((source) =>
    listCiWorkflowsReferences(parseYaml(fs.readFileSync(path.join(root, source), "utf8")))
      .map((reference) => ({ reference: reference.reference, problem: check(reference) }))
      .filter(({ problem }) => problem)
      .map(
        ({ reference, problem }) =>
          `${source}: uses ${reference}, but ${problem}. Fix: name a workflow or action that exists there; edit distribution/render-workflow-callers.mjs when it renders this file. ${NOT_A_FIX}`,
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
    const names = [...folder].map(([fileName, source]) => `  ${fileName} is ${source}`).join("\n");
    return [
      `${linter} rejects a distributed workflow:\n${output}\n${names}\nFix: correct that source; edit distribution/render-workflow-callers.mjs when it renders the file. ${NOT_A_FIX}`,
    ];
  });
}

export function auditDistributedWorkflows({ root, ciWorkflowsDirectory }) {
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
    findings.push(...findBrokenReferences(root, sources, ciWorkflowsDirectory));
    return { sources, findings };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const ciWorkflowsDirectory = process.env.CI_WORKFLOWS_DIR ?? "";
  if (!ciWorkflowsDirectory) {
    process.stderr.write(
      "distributed-workflows: CI_WORKFLOWS_DIR is not set. Set it to a git checkout of melodic-software/ci-workflows.\n",
    );
    process.exit(2);
  }
  const { sources, findings } = auditDistributedWorkflows({ root: ROOT, ciWorkflowsDirectory });
  for (const finding of findings) process.stderr.write(`error: ${finding}\n`);
  if (findings.length > 0) process.exit(1);
  process.stdout.write(`ok: ${String(sources.length)} distributed workflows\n`);
}
