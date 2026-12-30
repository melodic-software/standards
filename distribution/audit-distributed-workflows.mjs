#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { LineCounter, parseDocument, parse as parseYaml } from "yaml";

import { extractWorkflowTriggers } from "../components/github-actions-conventions/naming-rules.mjs";
import {
  checkWorkflowGuardrails,
  extractExpressions,
} from "../components/github-actions-conventions/workflow-guardrails.mjs";
import { DEFAULT_BRANCH, GATE_NAME } from "./render-workflow-callers.mjs";

const GIT_REF_NOT_FOUND = 2;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW_DIRECTORY = ".github/workflows";
const GATE_STEM = "pr-require-checks";
const GATE_PATH = `${WORKFLOW_DIRECTORY}/${GATE_STEM}.yml`;
const STANDARDS = "melodic-software/standards";
const RULESETS =
  "melodic-software/github-iac/.github/governance-verify/manifest/repository-rulesets";
const RECOVERY = "red-main-recovery-caller";
const SHARED_CALLER = "automation-event-caller";
const LISTENERS = [RECOVERY, SHARED_CALLER];
const QUEUE_BRANCHES = "gh-readonly-queue/**";
const DETECTOR = ".github/actions/detect-earlier-pass";
const REPORT = ".github/actions/pr-require-checks/report-ci-status";
const AUTOMATION = "automation.json";
const CAPABILITY = "recover-red-main";
const QUEUE = "queue";
const PUSH = "push";
const UNKNOWN = "unknown";
const UNRESOLVED_JSON_VALUE = "false";
const MANIFEST = "distribution/sync-manifest.yml";
const STALE_REASON = new RegExp(`\\binstead of ${GATE_NAME}\\b`, "iu");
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

function componentFiles(manifest, target, component) {
  return { ...manifest.components?.[component]?.files, ...target["dest-overrides"]?.[component] };
}

function collectTargetWorkflows(manifest, delivered) {
  const managedDeliveries = new Set();
  for (const target of Object.values(manifest.targets ?? {})) {
    for (const component of target.managed ?? []) {
      const files = componentFiles(manifest, target, component);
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

function actionSteps(steps = []) {
  return steps.flatMap((step) => (step.parallel ? actionSteps(step.parallel) : [step]));
}

function listCiWorkflowsReferences(workflow) {
  const uses = Object.values(workflow.jobs ?? {}).flatMap((job) => [
    job.uses,
    ...actionSteps(job.steps).map((step) => step.uses),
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

function usesAction(step, action) {
  return (
    step.uses === `$/${action}` ||
    step.uses === `./${action}` ||
    CI_WORKFLOWS_REFERENCE.exec(step.uses ?? "")?.[1] === action
  );
}

function reportOptions(text = "{}") {
  for (const expression of extractExpressions(text)) {
    text = text.replace(`\${{${expression}}}`, UNRESOLVED_JSON_VALUE);
  }
  return JSON.parse(text);
}

function handles(trigger, type) {
  return Array.isArray(trigger?.types) && trigger.types.includes(type);
}

function checkDraftReuse({ jobs = {}, on }, report) {
  const detectors = Object.entries(jobs).filter(([, job]) =>
    actionSteps(job.steps).some((step) => usesAction(step, DETECTOR)),
  );
  if (!detectors.length) return;
  const [[id]] = detectors;
  const status = actionSteps(jobs["ci-status"]?.steps).find((step) => usesAction(step, REPORT));
  const inputs = status?.with ?? {};
  const options = reportOptions(inputs["options-json"]);
  if (detectors.length !== 1 || options["earlier-pass-job"] !== id) {
    report(`set report-ci-status earlier-pass-job to the detect-earlier-pass job ${id}`);
  }
  if ((options.draft ?? inputs.draft) !== "refuse") {
    report("set draft: refuse on report-ci-status for detect-earlier-pass");
  }
  if (String(options["fail-on-draft"] ?? inputs["fail-on-draft"] ?? true) !== "true") {
    report("keep fail-on-draft enabled on report-ci-status");
  }
  if (!handles(on?.pull_request, "ready_for_review")) {
    report("add ready_for_review so a draft gets a fresh pass when marked ready");
  }
}

function checkGate(text, mode, report) {
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { lineCounter });
  if (document.errors.length) throw document.errors[0];
  const gate = document.toJS();
  if (gate?.name !== GATE_NAME) report(`name the gate ${GATE_NAME}`);
  const on = gate?.on ?? {};
  if (!Object.hasOwn(on, "pull_request")) report("restore the pull_request trigger");
  if (mode === QUEUE) {
    if (!handles(on.merge_group, "checks_requested")) {
      report("restore merge_group with checks_requested for this queue repository");
    }
    const onPair = document.contents?.items?.find((pair) => pair.key?.value === "on");
    const guardrails = checkWorkflowGuardrails({
      file: GATE_PATH,
      stem: GATE_STEM,
      gateStem: GATE_STEM,
      lineCounter,
      onPair,
      triggerInfo: extractWorkflowTriggers(onPair?.value),
    });
    for (const { message } of guardrails) report(message);
  } else if (
    !isDeepStrictEqual(on.push, { branches: [DEFAULT_BRANCH] }) ||
    Object.hasOwn(on, "merge_group") ||
    Object.hasOwn(on, "schedule")
  ) {
    report(`use push to ${DEFAULT_BRANCH} without merge_group or schedule for this non-queue gate`);
  }
  checkDraftReuse(gate, report);
}

function listensToGate(trigger, component) {
  if (!isDeepStrictEqual(trigger?.types, ["completed"])) return false;
  if (component === SHARED_CALLER) {
    return (
      trigger.workflows?.includes(GATE_NAME) &&
      trigger.branches === undefined &&
      isDeepStrictEqual(trigger["branches-ignore"], [QUEUE_BRANCHES])
    );
  }
  return (
    isDeepStrictEqual(trigger.workflows, [GATE_NAME]) &&
    isDeepStrictEqual(trigger.branches, [DEFAULT_BRANCH])
  );
}

function checkListener(text, component, report) {
  if (listensToGate(parseYaml(text)?.on?.workflow_run, component)) return;
  const branches =
    component === SHARED_CALLER
      ? `every branch, with no filter but branches-ignore: ["${QUEUE_BRANCHES}"]`
      : DEFAULT_BRANCH;
  report(`listen for completed ${GATE_NAME} runs on ${branches}`);
}

function queueRepositories(fleetRoot) {
  const directory = path.join(fleetRoot, RULESETS);
  const queued = new Set();
  for (const file of fs.readdirSync(directory)) {
    if (!file.endsWith(".json")) continue;
    const rules = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
    if (rules["merge-queue"]?.enforcement === "active") queued.add(path.basename(file, ".json"));
  }
  return queued;
}

function recoveryState(directory, present) {
  const config = JSON.parse(fs.readFileSync(path.join(directory, AUTOMATION), "utf8"));
  const capability = config.capabilities?.[CAPABILITY];
  const enabled = capability === undefined ? true : capability?.enabled;
  if (typeof enabled !== "boolean") {
    throw new Error(`${AUTOMATION}: ${CAPABILITY}.enabled must be boolean`);
  }
  if (!present) return "absent";
  return enabled ? "enabled" : "disabled";
}

function recoveryRow(input, findings) {
  const { repository, directory, mode, component, destination, managedText } = input;
  const report = (file, problem) => findings.push(`${repository}: ${file}: ${problem}`);
  const gate = path.join(directory, GATE_PATH);
  if (fs.existsSync(gate)) {
    checkGate(fs.readFileSync(gate, "utf8"), mode, (problem) => report(GATE_PATH, problem));
  } else {
    report(GATE_PATH, `missing ${GATE_NAME} gate`);
  }
  const listener = path.join(directory, destination);
  const present = fs.existsSync(listener);
  const state = recoveryState(directory, present);
  let sync = "opt-out";
  if (present) {
    const text = fs.readFileSync(listener, "utf8");
    checkListener(text, component, (problem) => report(destination, problem));
    sync = "local";
    if (managedText !== undefined) {
      sync = text === managedText ? "synced" : "drift";
      if (sync === "drift") report(destination, "managed listener drift, sync the rendered caller");
    }
  } else if (repository === STANDARDS || managedText !== undefined) {
    sync = "missing";
    report(component, `missing listener ${destination}`);
  }
  return { repository, mode, state, sync };
}

function checkEnrollment(repository, target, findings) {
  const managed = LISTENERS.find((component) => target.managed?.includes(component));
  const reason = target["locally-owned"]?.[RECOVERY]?.reason?.trim();
  if (!managed && !reason) {
    findings.push(`${repository}: manage ${RECOVERY} or supply a locally-owned opt-out reason`);
  } else if (reason && STALE_REASON.test(reason)) {
    findings.push(`${repository}: stale ${RECOVERY} reason, the gate is ${GATE_NAME}`);
  }
  return managed;
}

function readRecoveryRow(input, findings) {
  try {
    return recoveryRow(input, findings);
  } catch (error) {
    const { repository, mode } = input;
    const problem =
      error.code === "ENOENT" ? `missing ${path.basename(error.path)}` : error.message;
    findings.push(`${repository}: incomplete recovery evidence: ${problem}`);
    return { repository, mode, state: UNKNOWN, sync: UNKNOWN };
  }
}

function readListenerTemplates({ root, manifest, findings }) {
  const templates = {};
  for (const component of LISTENERS.filter((name) => manifest.components[name])) {
    const [source, defaultPath] = Object.entries(manifest.components[component].files)[0];
    const text = fs.readFileSync(path.join(root, source), "utf8");
    checkListener(text, component, (problem) => findings.push(`${source}: ${problem}`));
    templates[component] = { source, defaultPath, text };
  }
  return templates;
}

function describeListener({ manifest, target, managed, templates, local }) {
  const component = managed || (local ? SHARED_CALLER : RECOVERY);
  const { source, defaultPath, text } = templates[component];
  if (!managed) return { component, destination: defaultPath };
  return {
    component,
    destination: componentFiles(manifest, target, component)[source],
    managedText: text,
  };
}

export function auditRecoveryContracts({ root, manifest, fleetRoot }) {
  const rows = [];
  const findings = [];
  const templates = readListenerTemplates({ root, manifest, findings });
  const queued = fleetRoot && queueRepositories(fleetRoot);
  const targets = { ...manifest.targets, [STANDARDS]: {} };
  for (const repository of Object.keys(targets).sort((a, b) => a.localeCompare(b, "en"))) {
    const target = targets[repository];
    const local = repository === STANDARDS;
    const managed = !local && checkEnrollment(repository, target, findings);
    if (!local && !fleetRoot) continue;
    const input = {
      repository,
      directory: local ? root : path.join(fleetRoot, repository),
      mode: queued && !queued.has(path.basename(repository)) ? PUSH : QUEUE,
      ...describeListener({ manifest, target, managed, templates, local }),
    };
    rows.push(readRecoveryRow(input, findings));
  }
  return { rows, findings };
}

export function auditDistributedWorkflows({ root, ciWorkflowsUrl, fleetRoot }) {
  const manifest = parseYaml(fs.readFileSync(path.join(root, MANIFEST), "utf8"));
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
    if (manifest.components?.[RECOVERY]) {
      const recovery = auditRecoveryContracts({ root, manifest, fleetRoot });
      findings.push(...recovery.findings);
      return { sources, findings, recovery: recovery.rows };
    }
    return { sources, findings };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    options: { "recovery-root": { type: "string" }, help: { type: "boolean" } },
  });
  if (values.help) {
    process.stdout.write(`Usage: node distribution/audit-distributed-workflows.mjs [--recovery-root DIR]
Check distributed workflows, recovery enrollment and the local standards gate.
For a fleet report, supply a snapshot under DIR/OWNER/REPO with each target's
${GATE_PATH}, recovery caller (if present) and ${AUTOMATION}.
Include the complete queue inventory from DIR/${RULESETS}.
The state describes the listener and configured capability. Runtime switches are not queried.
`);
    process.exit(0);
  }
  const fleetRoot = values["recovery-root"];
  const { sources, findings, recovery } = auditDistributedWorkflows({
    fleetRoot,
    root: ROOT,
    ciWorkflowsUrl: CI_WORKFLOWS_URL,
  });
  if (fleetRoot) process.stdout.write(`${JSON.stringify(recovery, null, 2)}\n`);
  for (const finding of findings) process.stderr.write(`error: ${finding}\n`);
  if (findings.length > 0) process.exit(1);
  if (!fleetRoot) process.stdout.write(`ok: ${String(sources.length)} distributed workflows\n`);
}
