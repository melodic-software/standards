#!/usr/bin/env node

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { isMap, LineCounter, parseDocument } from "yaml";

import { checkCiStatusNeeds } from "./ci-status-needs.mjs";
import {
  checkActionDirectory,
  checkActivityName,
  checkJobId,
  checkJobName,
  checkPrivateWorkflowTriggers,
  checkStepName,
  checkWorkflowFilename,
  exemptionsFor,
  extractWorkflowTriggers,
  finding,
  isPrivateWorkflowStem,
  isValidPartitionSlug,
  isWaived,
  parseSlotName,
  scalarText,
  stepFindings,
  testMatrixPartitionFindings,
  titleCaseName,
} from "./naming-rules.mjs";
import { originRepository } from "./origin-repository.mjs";
import { crossRepoPrivateWorkflowTarget, platformBoundaryFindings } from "./platform-boundary.mjs";
import { checkQueueReuse } from "./queue-reuse.mjs";
import { checkRunGraph } from "./run-graph.mjs";
import {
  ConfigurationError,
  DEFAULT_VOCABULARY_PATH,
  loadRepositoryConfig,
  loadVocabulary,
  validateRepositoryConfig,
  validateVocabulary,
} from "./vocabulary-validation.mjs";
import { checkStepGuardrails, checkWorkflowGuardrails, lineOf } from "./workflow-guardrails.mjs";
import { checkWorkflowsSwitch } from "./workflows-switch.mjs";

export {
  ConfigurationError,
  checkActivityName,
  checkJobName,
  checkStepName,
  DEFAULT_VOCABULARY_PATH,
  isValidPartitionSlug,
  loadRepositoryConfig,
  loadVocabulary,
  parseSlotName,
  titleCaseName,
  validateRepositoryConfig,
  validateVocabulary,
};

const GATE_STEM = "pr-require-checks";
const MODES = ["advisory", "enforcing"];
const FORMATS = ["text", "json", "github"];

async function readDirectory(directory) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function readWorkflow(directory, name, { repository, vocabulary }) {
  const file = `.github/workflows/${name}`;
  const lineCounter = new LineCounter();
  const source = await readFile(path.join(directory, name), "utf8");
  const document = parseDocument(source, { lineCounter });
  const isParsed = document.errors.length === 0 && isMap(document.contents);
  const onPair = isParsed
    ? document.contents.items.find((pair) => scalarText(pair.key) === "on")
    : undefined;
  return {
    contents: isParsed ? document.contents : undefined,
    exemptions: exemptionsFor(file, repository, vocabulary),
    file,
    lineCounter,
    onPair,
    parseProblem: document.errors[0]?.message ?? "top level is not a mapping",
    repository,
    source,
    stem: name.replace(/\.ya?ml$/u, ""),
    triggerInfo: isParsed ? extractWorkflowTriggers(onPair?.value) : undefined,
    vocabulary,
  };
}

function filenameFindings({ exemptions, file, stem, triggerInfo, vocabulary }) {
  const problem = checkWorkflowFilename(stem, triggerInfo, vocabulary);
  return problem === undefined || isWaived(exemptions, "workflow-filename")
    ? []
    : [finding("error", "workflow-filename", file, 1, problem)];
}

function privateTriggerFindings({ file, lineCounter, onPair, stem, triggerInfo, vocabulary }) {
  if (!isPrivateWorkflowStem(stem, vocabulary)) {
    return [];
  }
  const problem = checkPrivateWorkflowTriggers({
    stem,
    onPair,
    triggerInfo,
    lineCounter,
    vocabulary,
  });
  return problem === undefined
    ? []
    : [finding("error", "workflow-private-trigger", file, problem.line, problem.message)];
}

function expectedWorkflowName({ exemptions, stem, vocabulary }) {
  const nameExemption = exemptions.find((exemption) => exemption.rules.includes("workflow-name"));
  if (nameExemption) {
    return {
      allowedNames: [nameExemption.expectedName],
      target: `the recorded exception \`${nameExemption.expectedName}\``,
    };
  }
  const isPrivate = isPrivateWorkflowStem(stem, vocabulary);
  const privatePrefix = vocabulary.privateWorkflows.prefix;
  const displayStem = isPrivate ? stem.slice(privatePrefix.length) : stem;
  const titleCase = titleCaseName(displayStem, vocabulary.displayWords);
  if (!isPrivate || titleCase === "") {
    return {
      allowedNames: [titleCase],
      target: `the Title Case form of the file stem, \`${titleCase}\``,
    };
  }
  const prefixedTitleCase = `${privatePrefix}${titleCase}`;
  return {
    allowedNames: [prefixedTitleCase, titleCase],
    target: `the Title Case form of the file stem (\`${prefixedTitleCase}\` or \`${titleCase}\`)`,
  };
}

function workflowNameFindings(workflow) {
  const nameNode = workflow.contents.get("name", true);
  const name = scalarText(nameNode);
  const { allowedNames, target } = expectedWorkflowName(workflow);
  if (allowedNames.includes(name)) {
    return [];
  }
  return [
    finding(
      "error",
      "workflow-name",
      workflow.file,
      lineOf(workflow.lineCounter, nameNode),
      name === undefined
        ? `workflow has no \`name:\`; set it to ${target}`
        : `workflow \`name: ${name}\` must equal ${target}`,
    ),
  ];
}

function privateCallFindings(id, uses, line, { exemptions, file, vocabulary }) {
  const { prefix } = vocabulary.privateWorkflows;
  const target = crossRepoPrivateWorkflowTarget(uses, prefix);
  const isAllowed = exemptions.some(
    ({ allowedTargets, rules }) =>
      rules.includes("workflow-private-cross-repo-call") && allowedTargets?.includes(target),
  );
  if (target === undefined || isAllowed) {
    return [];
  }
  return [
    finding(
      "error",
      "workflow-private-cross-repo-call",
      file,
      line,
      `job \`${id}\` references cross-repo private workflow \`${uses}\`; only local \`./\` or \`$/\` calls may target \`${prefix}*\` workflows`,
    ),
  ];
}

function jobNameFindings(id, jobName, line, { file, vocabulary }) {
  const problem = checkJobName(id, jobName, vocabulary);
  return problem === undefined
    ? []
    : [finding(vocabulary.displayNameLevel, "job-name", file, line, problem)];
}

const jobIdOf = (pair) => String(pair.key?.value ?? pair.key);

function jobFindings(pair, workflow) {
  const { file, lineCounter, repository, vocabulary } = workflow;
  const id = jobIdOf(pair);
  const idFinding = checkJobId(file, id, lineOf(lineCounter, pair.key), vocabulary);
  const job = isMap(pair.value) ? pair.value : undefined;
  const usesNode = job?.get("uses", true);
  const usesLine = lineOf(lineCounter, usesNode ?? pair.key);
  const jobNameNode = job?.get("name", true);
  const jobName = scalarText(jobNameNode);
  const steps = job?.get("steps", true);
  return [
    ...(idFinding === undefined ? [] : [idFinding]),
    ...privateCallFindings(id, scalarText(usesNode), usesLine, workflow),
    ...jobNameFindings(id, jobName, lineOf(lineCounter, jobNameNode ?? pair.key), workflow),
    ...testMatrixPartitionFindings({
      file,
      id,
      job,
      jobName,
      jobNameNode,
      lineCounter,
      vocabulary,
    }),
    ...stepFindings(file, steps, lineCounter, vocabulary),
    ...checkStepGuardrails(steps, { file, lineCounter, repository, vocabulary }),
  ];
}

function gateFindings(jobsNode, { file, lineCounter, vocabulary }, { advisoryJobs }) {
  const { reservedJobIds } = vocabulary;
  const jobIds = isMap(jobsNode) ? jobsNode.items.map(jobIdOf) : [];
  if (jobIds.some((id) => reservedJobIds.includes(id))) {
    return checkCiStatusNeeds({
      file,
      jobsNode,
      lineCounter,
      reservedJobId: reservedJobIds[0] ?? "ci-status",
      advisoryJobs,
    });
  }
  return [
    finding(
      "error",
      "gate-ci-status",
      file,
      1,
      `the gate workflow must keep the job ${reservedJobIds.map((id) => `\`${id}\``).join(", ")}, the only required check`,
    ),
  ];
}

function lintWorkflow(workflow, repositoryConfig, privateWorkflows) {
  const { contents, exemptions, file, lineCounter, onPair, stem, triggerInfo } = workflow;
  if (contents === undefined) {
    const message = `workflow could not be parsed: ${workflow.parseProblem}`;
    return [
      ...filenameFindings(workflow),
      finding("error", "workflow-unparsable", file, 1, message),
    ];
  }
  const jobsNode = contents.get("jobs", true);
  const jobPairs = isMap(jobsNode) ? jobsNode.items : [];
  return [
    ...filenameFindings(workflow),
    ...privateTriggerFindings(workflow),
    ...workflowNameFindings(workflow),
    ...jobPairs.flatMap((pair) => jobFindings(pair, workflow)),
    ...checkWorkflowGuardrails({
      file,
      stem,
      gateStem: GATE_STEM,
      onPair,
      triggerInfo,
      lineCounter,
    }),
    ...checkWorkflowsSwitch({
      file,
      jobsNode,
      triggerInfo,
      lineCounter,
      privateWorkflows,
      stopsManualRuns: isWaived(exemptions, "workflows-switch-blocks-manual-run"),
    }).filter(({ rule }) => !isWaived(exemptions, rule)),
    ...(stem === GATE_STEM ? gateFindings(jobsNode, workflow, repositoryConfig) : []),
  ];
}

async function workflowFindings(root, repository, vocabulary, repositoryConfig) {
  const directory = path.join(root, ".github", "workflows");
  const names = (await readDirectory(directory))
    .filter((candidate) => candidate.isFile() && /\.ya?ml$/u.test(candidate.name))
    .map(({ name }) => name)
    .sort((left, right) => left.localeCompare(right));
  const workflows = await Promise.all(
    names.map((name) => readWorkflow(directory, name, { repository, vocabulary })),
  );
  const privateWorkflows = new Map(
    workflows
      .filter(({ contents, stem }) => contents && isPrivateWorkflowStem(stem, vocabulary))
      .map(({ contents, file }) => [file, contents.get("jobs", true)]),
  );
  return [
    ...workflows.flatMap((workflow) => lintWorkflow(workflow, repositoryConfig, privateWorkflows)),
    ...checkQueueReuse(workflows),
    ...checkRunGraph(workflows, {
      recordedColumns: vocabulary.calledWorkflowColumns,
      repository,
      hasReason: ({ exemptions }) => isWaived(exemptions, "run-graph-columns"),
    }),
  ];
}

async function actionDirectories(root) {
  const base = path.join(root, ".github", "actions");
  const found = [];
  async function walk(relative) {
    const entries = await readDirectory(path.join(base, relative));
    const metadata = entries.find(
      (entry) => entry.isFile() && (entry.name === "action.yml" || entry.name === "action.yaml"),
    );
    if (metadata !== undefined && relative !== "") {
      found.push({ segments: relative.split("/"), metadata: metadata.name });
    }
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith(".")) {
        await walk(relative === "" ? entry.name : `${relative}/${entry.name}`);
      }
    }
  }
  await walk("");
  return found.sort((left, right) =>
    left.segments.join("/").localeCompare(right.segments.join("/")),
  );
}

async function actionMetadataFindings(root, repository, file, directory, vocabulary) {
  const lineCounter = new LineCounter();
  const document = parseDocument(await readFile(path.join(root, file), "utf8"), { lineCounter });
  if (document.errors.length > 0 || !isMap(document.contents)) {
    return [
      finding(
        "error",
        "action-unparsable",
        file,
        1,
        `action metadata could not be parsed: ${document.errors[0]?.message ?? "top level is not a mapping"}`,
      ),
    ];
  }
  const findings = [];
  const nameNode = document.contents.get("name", true);
  const name = scalarText(nameNode);
  const expected = titleCaseName(directory, vocabulary.displayWords);
  if (name !== expected) {
    findings.push(
      finding(
        "error",
        "action-name",
        file,
        lineOf(lineCounter, nameNode),
        name === undefined
          ? `action has no \`name:\`; set it to the Title Case form of its directory, \`${expected}\``
          : `action \`name: ${name}\` must equal the Title Case form of its directory, \`${expected}\``,
      ),
    );
  }
  const runs = document.contents.get("runs", true);
  const runsSteps = isMap(runs) ? runs.get("steps", true) : undefined;
  findings.push(...stepFindings(file, runsSteps, lineCounter, vocabulary));
  findings.push(...checkStepGuardrails(runsSteps, { file, lineCounter, repository, vocabulary }));
  return findings;
}

export async function lintRepository({
  root = process.cwd(),
  repository = "",
  vocabulary,
  config,
  configPath,
  mode = "advisory",
} = {}) {
  if (!MODES.includes(mode)) {
    throw new ConfigurationError(`mode must be one of ${MODES.join(", ")}`);
  }
  const words = vocabulary ?? (await loadVocabulary());
  const resolvedRoot = path.resolve(root);
  const repositoryConfig =
    config === undefined
      ? await loadRepositoryConfig(resolvedRoot, configPath, words.reservedJobIds)
      : validateRepositoryConfig(config, "repository config", words.reservedJobIds);
  const findings = [
    ...(await workflowFindings(resolvedRoot, repository, words, repositoryConfig)),
    ...(await platformBoundaryFindings(resolvedRoot, (file, rule) =>
      isWaived(exemptionsFor(file, repository, words), rule),
    )),
  ];
  for (const { segments, metadata } of await actionDirectories(resolvedRoot)) {
    const file = `.github/actions/${segments.join("/")}/${metadata}`;
    const problem = checkActionDirectory(segments, words);
    if (problem !== undefined) {
      findings.push(finding("error", "action-directory", file, 1, problem));
    }
    findings.push(
      ...(await actionMetadataFindings(resolvedRoot, repository, file, segments.at(-1), words)),
    );
  }
  if (mode === "advisory") {
    for (const item of findings) {
      item.level = "warning";
    }
  }
  const sortKey = (item) => [item.file, String(item.line).padStart(6, "0"), item.rule].join("\0");
  return findings.sort((left, right) => sortKey(left).localeCompare(sortKey(right)));
}

function escapeWorkflowAnnotation(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function escapeAnnotationProperty(text) {
  return escapeWorkflowAnnotation(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

export function formatAnnotation(item) {
  return (
    `::${item.level} file=${escapeAnnotationProperty(item.file)},line=${item.line},` +
    `title=${escapeAnnotationProperty(`naming-lint ${item.rule}`)}::${escapeWorkflowAnnotation(item.message)}`
  );
}

export function parseArguments(argv, environment = process.env) {
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        config: { type: "string" },
        format: {
          default: environment.GITHUB_ACTIONS === "true" ? "github" : "text",
          type: "string",
        },
        mode: { default: "advisory", type: "string" },
        repository: { default: environment.GITHUB_REPOSITORY ?? "", type: "string" },
        root: { default: process.cwd(), type: "string" },
        vocabulary: { default: DEFAULT_VOCABULARY_PATH, type: "string" },
      },
      strict: true,
    });
    if (values.config !== undefined && values.config.trim() === "") {
      throw new Error("--config must be a non-empty path");
    }
    if (values.root.trim() === "") {
      throw new Error("--root must be a non-empty path");
    }
    if (!MODES.includes(values.mode)) {
      throw new Error(`--mode must be one of ${MODES.join(", ")}`);
    }
    if (!FORMATS.includes(values.format)) {
      throw new Error(`--format must be one of ${FORMATS.join(", ")}`);
    }
    const { config: configPath, ...rest } = values;
    return { ...rest, configPath };
  } catch (error) {
    throw new ConfigurationError(error instanceof Error ? error.message : String(error));
  }
}

async function main() {
  try {
    const options = parseArguments(process.argv.slice(2));
    const vocabulary = await loadVocabulary(options.vocabulary);
    const repository = options.repository || originRepository(options.root);
    const findings = await lintRepository({ ...options, repository, vocabulary });
    const errors = findings.filter((item) => item.level === "error").length;
    if (options.format === "json") {
      process.stdout.write(
        `${JSON.stringify({ mode: options.mode, ok: errors === 0, findings }, null, 2)}\n`,
      );
    } else {
      for (const item of findings) {
        process.stdout.write(
          options.format === "github"
            ? `${formatAnnotation(item)}\n`
            : `${item.file}:${item.line}: ${item.level}: ${item.rule}: ${item.message}\n`,
        );
      }
      process.stdout.write(
        `naming-lint (${options.mode}): ${findings.length} finding(s), ${errors} blocking.\n`,
      );
    }
    process.exitCode = errors > 0 ? 1 : 0;
  } catch (error) {
    process.stderr.write(`naming-lint: ${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
