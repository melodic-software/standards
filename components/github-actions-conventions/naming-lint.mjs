#!/usr/bin/env node

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";

import { checkCiStatusNeeds } from "./ci-status-needs.mjs";
import { originRepository } from "./origin-repository.mjs";
import { crossRepoPrivateWorkflowTarget, platformBoundaryFindings } from "./platform-boundary.mjs";
import {
  ConfigurationError,
  DEFAULT_VOCABULARY_PATH,
  leadingLifecyclePhase,
  lifecyclePhaseNames,
  loadRepositoryConfig,
  loadVocabulary,
  longestPrefix,
  validateRepositoryConfig,
  validateVocabulary,
} from "./vocabulary-validation.mjs";
import {
  checkStepGuardrails,
  checkWorkflowGuardrails,
  flattenSteps,
  lineOf,
} from "./workflow-guardrails.mjs";

export {
  ConfigurationError,
  DEFAULT_VOCABULARY_PATH,
  loadRepositoryConfig,
  loadVocabulary,
  validateRepositoryConfig,
  validateVocabulary,
};

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/u;
const PARTITION_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const PARTITION_MAX_LENGTH = 32;
const DISALLOWED_TEST_MATRIX_KEYS = new Set(["leg", "shard"]);
const MATRIX_OVERLOAD_EXPR = /\$\{\{[^}]*\bmatrix\.(leg|shard)\b[^}]*\}\}/u;
const MATRIX_PARTITION_EXPR = /\$\{\{[^}]*\bmatrix\.partition\b[^}]*\}\}/u;
const GATE_STEM = "pr-require-checks";
const MODES = ["advisory", "enforcing"];
const FORMATS = ["text", "json", "github"];

function scalarText(node) {
  return isScalar(node) ? String(node.value) : undefined;
}

export function parseSlotName(name, vocabulary) {
  const lifecyclePhase = leadingLifecyclePhase(name, vocabulary);
  if (lifecyclePhase === undefined || name === lifecyclePhase) {
    return { lifecyclePhase };
  }
  const rest = name.slice(lifecyclePhase.length + 1);
  const fn = longestPrefix(
    vocabulary.functions[lifecyclePhase].map((entry) => entry.name),
    rest,
  );
  if (fn === undefined) {
    return { lifecyclePhase };
  }
  const modifier = rest === fn ? undefined : rest.slice(fn.length + 1);
  return { lifecyclePhase, function: fn, modifier };
}

export function titleCaseName(stem, displayWords) {
  return stem
    .replace(/^_+/u, "")
    .split("-")
    .map((word) =>
      Object.hasOwn(displayWords, word)
        ? displayWords[word]
        : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
    )
    .join(" ");
}

function displayTokens(name) {
  return name
    .replace(/\$\{\{.*?\}\}/gu, " ")
    .replace(/`[^`]*`/gu, " ")
    .split(/\s+/u)
    .map((token) => token.replace(/^[^\p{L}\p{N}.]+|[^\p{L}\p{N}]+$/gu, "").replace(/'s$/u, ""))
    .filter((token) => token !== "");
}

function knownNames(vocabulary) {
  return new Set([
    ...Object.values(vocabulary.displayWords),
    ...vocabulary.properNouns.filter((noun) => !noun.includes(" ")),
    ...vocabulary.toolNames,
    ...vocabulary.engines,
  ]);
}

export function checkJobName(id, name, vocabulary) {
  const exception = vocabulary.jobNameExceptions.find((entry) => entry.jobId === id);
  if (exception !== undefined) {
    return name === exception.name
      ? undefined
      : `job \`${id}\` is a recorded exception and must be named exactly \`${exception.name}\``;
  }
  const suggestion = titleCaseName(id, vocabulary.displayWords);
  if (name === undefined) {
    return `job \`${id}\` has no \`name:\`; give it a Title Case display name such as \`${suggestion}\``;
  }
  if (vocabulary.reservedJobIds.includes(id) && name !== suggestion) {
    return `job \`${id}\` is the required check and must be named exactly \`${suggestion}\``;
  }
  const displayForms = new Set(Object.values(vocabulary.displayWords));
  const lower = displayTokens(name).filter(
    (token) => /^\p{Ll}/u.test(token) && !displayForms.has(token),
  );
  if (lower.length > 0) {
    return `job \`${id}\` name \`${name}\` is not Title Case (${lower.map((token) => `\`${token}\``).join(", ")}); for example \`${suggestion}\``;
  }
  return undefined;
}

export function checkStepName(name, vocabulary) {
  const known = knownNames(vocabulary);
  const tokens = displayTokens(name);
  const exempt = tokens.map((token) => known.has(token));
  for (const noun of vocabulary.properNouns.filter((entry) => entry.includes(" "))) {
    const words = noun.split(" ");
    for (let start = 0; start + words.length <= tokens.length; start += 1) {
      if (words.every((word, offset) => tokens[start + offset] === word)) {
        words.forEach((_, offset) => {
          exempt[start + offset] = true;
        });
      }
    }
  }
  const [first] = tokens;
  const opensWithSpan = /^\s*(\$\{\{|`)/u.test(name);
  if (first !== undefined && !opensWithSpan && !exempt[0] && /^\p{Ll}+$/u.test(first)) {
    return `step name \`${name}\` must start with a capital letter (sentence case)`;
  }
  const capitalized = tokens.filter(
    (token, index) => index > 0 && !exempt[index] && /^\p{Lu}\p{Ll}+$/u.test(token),
  );
  if (capitalized.length > 0) {
    return (
      `step name \`${name}\` is not sentence case: ${capitalized.map((token) => `\`${token}\``).join(", ")} ` +
      "is capitalized; lower-case it, or add the proper noun to `properNouns`"
    );
  }
  return undefined;
}

function isSlotName(name, vocabulary) {
  return KEBAB.test(name) && parseSlotName(name, vocabulary).function !== undefined;
}

function isVerbFirst(name, vocabulary) {
  return vocabulary.verbs.includes(name.split("-")[0]);
}

export function checkActivityName(name, vocabulary) {
  const grammar = vocabulary.activityGrammar;
  if (!new RegExp(grammar.pattern, "u").test(name)) {
    return `activity \`${name}\` does not match ${grammar.pattern}`;
  }
  const [activity, mode] = name.split("#");
  if (mode !== undefined && !grammar.modes.flat().includes(mode)) {
    return `activity \`${name}\` uses mode \`${mode}\`, which is not one of ${grammar.modes.flat().join(", ")}`;
  }
  if (vocabulary.engines.includes(activity)) {
    return undefined;
  }
  const lifecyclePhase = leadingLifecyclePhase(activity, vocabulary);
  if (lifecyclePhase !== undefined) {
    return `activity \`${name}\` starts with the lifecycle phase \`${lifecyclePhase}\``;
  }
  if (!isVerbFirst(activity, vocabulary)) {
    return `activity \`${name}\` does not start with an accepted verb`;
  }
  return undefined;
}

function exemptionsFor(file, repository, vocabulary) {
  return vocabulary.exemptions.filter((exemption) => {
    if (exemption.repository !== undefined && exemption.repository !== repository) {
      return false;
    }
    return exemption.path.endsWith("*")
      ? file.startsWith(exemption.path.slice(0, -1))
      : file === exemption.path;
  });
}

function isWaived(exemptions, rule) {
  return exemptions.some(
    (exemption) => exemption.rules.includes("*") || exemption.rules.includes(rule),
  );
}

function finding(level, rule, file, line, message) {
  return { level, rule, file, line, message };
}

function isPrivateWorkflowStem(stem, vocabulary) {
  return stem.startsWith(vocabulary.privateWorkflows.prefix);
}

function triggerNodes(onNode) {
  if (isScalar(onNode)) {
    return [onNode];
  }
  if (isSeq(onNode)) {
    return onNode.items;
  }
  return isMap(onNode) ? onNode.items.map((pair) => pair.key) : [];
}

function extractWorkflowTriggers(onNode) {
  const nodes = triggerNodes(onNode);
  const ok =
    nodes.length > 0 &&
    nodes.every(
      (node) => isScalar(node) && typeof node.value === "string" && node.value.trim() !== "",
    );
  return { ok, triggers: ok ? nodes.map((node) => node.value) : [] };
}

function checkPrivateWorkflowTriggers({ stem, onPair, triggerInfo, lineCounter, vocabulary }) {
  const { allowedTriggers } = vocabulary.privateWorkflows;
  const allowedText = allowedTriggers.map((trigger) => `\`${trigger}\``).join(", ");
  const line = lineOf(lineCounter, onPair?.key);
  if (!triggerInfo.ok) {
    return {
      line,
      message: `private workflow \`${stem}\` must declare \`on:\` with ${allowedText} only`,
    };
  }
  const disallowed = [
    ...new Set(triggerInfo.triggers.filter((trigger) => !allowedTriggers.includes(trigger))),
  ];
  if (disallowed.length > 0) {
    return {
      line,
      message:
        `private workflow \`${stem}\` may only declare ${allowedText} under \`on:\` ` +
        `(found ${disallowed.map((trigger) => `\`${trigger}\``).join(", ")})`,
    };
  }
  return undefined;
}

function listInVocabularyFix(key) {
  return (
    `first add it to \`${key}\` in components/github-actions-conventions/vocabulary.json ` +
    "in melodic-software/standards. Not a fix: an exemption."
  );
}

function checkWorkflowFilename(stem, triggerInfo, vocabulary) {
  if (isPrivateWorkflowStem(stem, vocabulary)) {
    const pattern = new RegExp(vocabulary.privateWorkflows.pattern, "u");
    if (!pattern.test(stem)) {
      return (
        `private workflow file name \`${stem}\` must start with ` +
        `\`${vocabulary.privateWorkflows.prefix}\` followed by kebab-case`
      );
    }
    return undefined;
  }
  if (!KEBAB.test(stem)) {
    return `file name \`${stem}\` is not kebab-case`;
  }
  const isCallOnly =
    triggerInfo?.ok &&
    triggerInfo.triggers.length === 1 &&
    triggerInfo.triggers[0] === "workflow_call";
  const hasNonCallTrigger =
    triggerInfo?.ok && triggerInfo.triggers.some((trigger) => trigger !== "workflow_call");

  if (vocabulary.capabilities.some((entry) => entry.name === stem)) {
    if (triggerInfo !== undefined && !isCallOnly) {
      return `capability workflow \`${stem}\` must declare \`on: workflow_call\` only; consumer trigger workflows must use \`<lifecycle-phase>-<function>\` or \`on-*\``;
    }
    return undefined;
  }
  if (stem.startsWith("on-")) {
    if (stem === "on-workflow-call" || stem === "on-factory" || stem.startsWith("on-factory-")) {
      return `consumer workflow \`${stem}\` cannot use reserved \`${stem}\` naming`;
    }
    if (triggerInfo !== undefined && (!triggerInfo.ok || !hasNonCallTrigger)) {
      return triggerInfo.ok
        ? `consumer trigger workflow \`${stem}\` cannot be \`workflow_call\`-only; reusable capabilities use lifecycle-phase-free \`<verb>[-<noun>]\``
        : `consumer trigger workflow \`${stem}\` must declare a non-empty \`on:\` trigger`;
    }
    return undefined;
  }
  const parsed = parseSlotName(stem, vocabulary);
  if (parsed.lifecyclePhase === undefined) {
    return (
      `file name \`${stem}\` must start with a lifecycle phase ` +
      `(${lifecyclePhaseNames(vocabulary).join(", ")}), use \`on-<event>\`, or match a registered capability. ` +
      "Fix: give the file and its `name:` a name in one of these forms; if a reusable workflow needs a new capability, " +
      listInVocabularyFix("capabilities")
    );
  }
  if (parsed.function === undefined) {
    const allowed = vocabulary.functions[parsed.lifecyclePhase].map((entry) => entry.name);
    const problem = `file name \`${stem}\` has no function word allowed for lifecycle phase \`${parsed.lifecyclePhase}\``;
    const listFix = listInVocabularyFix(`functions.${parsed.lifecyclePhase}`);
    return allowed.length > 0
      ? `${problem} (${allowed.join(", ")}). Fix: name the file and its \`name:\` with the listed word that says what it does; if a new word is needed, ${listFix}`
      : `${problem} (the lifecycle phase has none yet). Fix: use the lifecycle phase that fits; if a new word is needed, ${listFix}`;
  }
  return undefined;
}

function checkJobId(file, id, line, vocabulary) {
  if (!KEBAB.test(id)) {
    return finding("error", "job-id-kebab", file, line, `job id \`${id}\` is not kebab-case`);
  }
  if (
    vocabulary.reservedJobIds.includes(id) ||
    vocabulary.engines.includes(id) ||
    vocabulary.toolNames.includes(id) ||
    isSlotName(id, vocabulary)
  ) {
    return undefined;
  }
  const lifecyclePhase = leadingLifecyclePhase(id, vocabulary);
  if (lifecyclePhase !== undefined) {
    return finding(
      "warning",
      "job-id-lifecycle-phase",
      file,
      line,
      `job id \`${id}\` starts with the lifecycle phase \`${lifecyclePhase}\` but is not a known slot; ` +
        "a caller job id is the full slot name, and an activity carries no lifecycle phase",
    );
  }
  if (isVerbFirst(id, vocabulary)) {
    return undefined;
  }
  return finding(
    "warning",
    "job-id-verb-first",
    file,
    line,
    `job id \`${id}\` does not start with an accepted verb and is not a listed tool, engine ` +
      "or reserved id; name it for what it does, verb first",
  );
}

export function isValidPartitionSlug(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= PARTITION_MAX_LENGTH &&
    !/^\d+$/u.test(value) &&
    PARTITION_SLUG.test(value)
  );
}

function isTestJobId(id) {
  return id === "test" || id.startsWith("test-");
}

function partitionFinding({ file, level, lineCounter }, node, message) {
  return finding(level, "test-matrix-partition", file, lineOf(lineCounter, node), message);
}

function partitionEntryFindings(item, context) {
  const isObjectEntry = isMap(item);
  const node = isObjectEntry ? item.get("id", true) : item;
  const text = scalarText(node);
  if (text === undefined) {
    return isObjectEntry
      ? [
          partitionFinding(
            context,
            item,
            `job \`${context.id}\` object entry in \`matrix.partition\` must declare a semantic kebab-case \`id\` slug`,
          ),
        ]
      : [];
  }
  if (text.includes("${{") || isValidPartitionSlug(text)) {
    return [];
  }
  return [
    partitionFinding(
      context,
      node,
      `job \`${context.id}\` ${isObjectEntry ? "partition id" : "partition"} \`${text}\` must be a non-numeric lowercase kebab-case slug (\`[a-z0-9-]+\`, <= ${PARTITION_MAX_LENGTH} chars)`,
    ),
  ];
}

function inspectMatrixPair(pair, context) {
  const { id } = context;
  const key = scalarText(pair.key);
  if (DISALLOWED_TEST_MATRIX_KEYS.has(key)) {
    return {
      flaggedOverload: true,
      hasPartition: false,
      findings: [
        partitionFinding(
          context,
          pair.key,
          `job \`${id}\` uses overloaded \`matrix.${key}\`; use semantic \`matrix.partition\` slugs (\`[a-z0-9-]+\`, <= ${PARTITION_MAX_LENGTH} chars) instead (\`leg\` is reserved for credential fallback and \`shard\` for mechanical \`I/N\` slicing)`,
        ),
      ],
    };
  }
  if (key === "partition") {
    const findings = isSeq(pair.value)
      ? pair.value.items.flatMap((item) => partitionEntryFindings(item, context))
      : [];
    return { flaggedOverload: false, hasPartition: true, findings };
  }
  let flaggedOverload = false;
  let hasPartition = false;
  const findings = [];
  if (key === "include" && isSeq(pair.value)) {
    for (const entry of pair.value.items) {
      if (!isMap(entry)) continue;
      for (const entryPair of entry.items) {
        const entryKey = scalarText(entryPair.key);
        if (DISALLOWED_TEST_MATRIX_KEYS.has(entryKey)) {
          flaggedOverload = true;
          findings.push(
            partitionFinding(
              context,
              entryPair.key,
              `job \`${id}\` uses overloaded \`matrix.${entryKey}\` in \`include\`; use semantic \`matrix.partition\` slugs instead`,
            ),
          );
        } else if (entryKey === "partition") {
          hasPartition = true;
          findings.push(...partitionEntryFindings(entryPair.value, context));
        }
      }
    }
  }
  return { flaggedOverload, hasPartition, findings };
}

function testMatrixPartitionFindings({
  file,
  id,
  job,
  jobName,
  jobNameNode,
  lineCounter,
  vocabulary,
}) {
  if (!isTestJobId(id) || job === undefined) {
    return [];
  }
  const level = vocabulary.partitionNamingLevel ?? "error";
  const context = { file, id, level, lineCounter };
  const findings = [];
  let flaggedOverload = false;
  let hasPartition = false;
  const strategy = job.get("strategy", true);
  const matrix = isMap(strategy) ? strategy.get("matrix", true) : undefined;
  if (isMap(matrix)) {
    for (const pair of matrix.items) {
      const pairResult = inspectMatrixPair(pair, context);
      findings.push(...pairResult.findings);
      if (pairResult.flaggedOverload) flaggedOverload = true;
      if (pairResult.hasPartition) hasPartition = true;
    }
  }
  if (hasPartition && jobName !== undefined && !MATRIX_PARTITION_EXPR.test(jobName)) {
    findings.push(
      partitionFinding(
        context,
        jobNameNode ?? matrix,
        `job \`${id}\` defines \`matrix.partition\` without displaying \`\${{ matrix.partition }}\` or \`\${{ matrix.partition.id }}\` in \`name:\``,
      ),
    );
  }
  if (!flaggedOverload && jobName !== undefined) {
    const match = MATRIX_OVERLOAD_EXPR.exec(jobName);
    if (match !== null) {
      findings.push(
        partitionFinding(
          context,
          jobNameNode,
          `job \`${id}\` name references overloaded \`matrix.${match[1]}\`; use semantic \`matrix.partition\` slugs (\`[a-z0-9-]+\`, <= ${PARTITION_MAX_LENGTH} chars) instead`,
        ),
      );
    }
  }
  return findings;
}

function stepFindings(file, steps, lineCounter, vocabulary) {
  const findings = [];
  for (const step of flattenSteps(steps)) {
    const nameNode = step.get("name", true);
    if (!isScalar(nameNode)) {
      continue;
    }
    const problem = checkStepName(String(nameNode.value), vocabulary);
    if (problem !== undefined) {
      findings.push(
        finding(
          vocabulary.displayNameLevel,
          "step-name",
          file,
          lineOf(lineCounter, nameNode),
          problem,
        ),
      );
    }
  }
  return findings;
}

async function workflowFindings(root, repository, vocabulary, repositoryConfig) {
  const directory = path.join(root, ".github", "workflows");
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const findings = [];
  for (const entry of entries
    .filter((candidate) => candidate.isFile() && /\.ya?ml$/u.test(candidate.name))
    .sort((left, right) => left.name.localeCompare(right.name))) {
    const file = `.github/workflows/${entry.name}`;
    const exemptions = exemptionsFor(file, repository, vocabulary);
    const stem = entry.name.replace(/\.ya?ml$/u, "");
    const lineCounter = new LineCounter();
    const document = parseDocument(await readFile(path.join(directory, entry.name), "utf8"), {
      lineCounter,
    });
    const parsedOk = document.errors.length === 0 && isMap(document.contents);
    const onPair = parsedOk
      ? document.contents.items.find((pair) => scalarText(pair.key) === "on")
      : undefined;
    const triggerInfo = parsedOk ? extractWorkflowTriggers(onPair?.value) : undefined;
    const filenameProblem = checkWorkflowFilename(stem, triggerInfo, vocabulary);
    if (filenameProblem !== undefined && !isWaived(exemptions, "workflow-filename")) {
      findings.push(finding("error", "workflow-filename", file, 1, filenameProblem));
    }
    if (!parsedOk) {
      findings.push(
        finding(
          "error",
          "workflow-unparsable",
          file,
          1,
          `workflow could not be parsed: ${document.errors[0]?.message ?? "top level is not a mapping"}`,
        ),
      );
      continue;
    }

    const isPrivate = isPrivateWorkflowStem(stem, vocabulary);
    if (isPrivate) {
      const triggerProblem = checkPrivateWorkflowTriggers({
        stem,
        onPair,
        triggerInfo,
        lineCounter,
        vocabulary,
      });
      if (triggerProblem !== undefined) {
        findings.push(
          finding(
            "error",
            "workflow-private-trigger",
            file,
            triggerProblem.line,
            triggerProblem.message,
          ),
        );
      }
    }

    const nameNode = document.contents.get("name", true);
    const name = scalarText(nameNode);
    const nameExemption = exemptions.find((exemption) => exemption.rules.includes("workflow-name"));
    const privatePrefix = vocabulary.privateWorkflows.prefix;
    const displayStem = isPrivate ? stem.slice(privatePrefix.length) : stem;
    const titleCase = titleCaseName(displayStem, vocabulary.displayWords);
    let allowedNames = [titleCase];
    let target = `the Title Case form of the file stem, \`${titleCase}\``;
    if (nameExemption) {
      allowedNames = [nameExemption.expectedName];
      target = `the recorded exception \`${nameExemption.expectedName}\``;
    } else if (isPrivate && titleCase !== "") {
      const prefixedTitleCase = `${privatePrefix}${titleCase}`;
      allowedNames = [prefixedTitleCase, titleCase];
      target = `the Title Case form of the file stem (\`${prefixedTitleCase}\` or \`${titleCase}\`)`;
    }
    if (!allowedNames.includes(name)) {
      findings.push(
        finding(
          "error",
          "workflow-name",
          file,
          lineOf(lineCounter, nameNode),
          name === undefined
            ? `workflow has no \`name:\`; set it to ${target}`
            : `workflow \`name: ${name}\` must equal ${target}`,
        ),
      );
    }

    const jobs = document.contents.get("jobs", true);
    const jobIds = [];
    if (isMap(jobs)) {
      for (const pair of jobs.items) {
        const id = String(pair.key?.value ?? pair.key);
        jobIds.push(id);
        const item = checkJobId(file, id, lineOf(lineCounter, pair.key), vocabulary);
        if (item !== undefined) {
          findings.push(item);
        }
        const job = isMap(pair.value) ? pair.value : undefined;
        const usesNode = job?.get("uses", true);
        const privateCrossRepoTarget = crossRepoPrivateWorkflowTarget(
          scalarText(usesNode),
          vocabulary.privateWorkflows.prefix,
        );
        if (privateCrossRepoTarget !== undefined) {
          const allowedCrossRepo = exemptions.some(
            (exemption) =>
              exemption.rules.includes("workflow-private-cross-repo-call") &&
              exemption.allowedTargets?.includes(privateCrossRepoTarget),
          );
          if (!allowedCrossRepo) {
            findings.push(
              finding(
                "error",
                "workflow-private-cross-repo-call",
                file,
                lineOf(lineCounter, usesNode ?? pair.key),
                `job \`${id}\` references cross-repo private workflow \`${scalarText(usesNode)}\`; only local \`./\` or \`$/\` calls may target \`${vocabulary.privateWorkflows.prefix}*\` workflows`,
              ),
            );
          }
        }
        const jobNameNode = job?.get("name", true);
        const jobName = scalarText(jobNameNode);
        const jobNameProblem = checkJobName(id, jobName, vocabulary);
        if (jobNameProblem !== undefined) {
          findings.push(
            finding(
              vocabulary.displayNameLevel,
              "job-name",
              file,
              lineOf(lineCounter, jobNameNode ?? pair.key),
              jobNameProblem,
            ),
          );
        }
        findings.push(
          ...testMatrixPartitionFindings({
            file,
            id,
            job,
            jobName,
            jobNameNode,
            lineCounter,
            vocabulary,
          }),
        );
        findings.push(...stepFindings(file, job?.get("steps", true), lineCounter, vocabulary));
        findings.push(...checkStepGuardrails(file, job?.get("steps", true), lineCounter));
      }
    }
    findings.push(
      ...checkWorkflowGuardrails({
        file,
        stem,
        gateStem: GATE_STEM,
        onPair,
        triggerInfo,
        lineCounter,
      }),
    );
    if (stem === GATE_STEM) {
      if (jobIds.some((id) => vocabulary.reservedJobIds.includes(id))) {
        findings.push(
          ...checkCiStatusNeeds({
            file,
            jobsNode: jobs,
            lineCounter,
            reservedJobId: vocabulary.reservedJobIds[0] ?? "ci-status",
            advisoryJobs: repositoryConfig.advisoryJobs,
          }),
        );
      } else {
        findings.push(
          finding(
            "error",
            "gate-ci-status",
            file,
            1,
            `the gate workflow must keep the job ${vocabulary.reservedJobIds.map((id) => `\`${id}\``).join(", ")}, the only required check`,
          ),
        );
      }
    }
  }
  return findings;
}

async function actionDirectories(root) {
  const base = path.join(root, ".github", "actions");
  const found = [];
  async function walk(relative) {
    let entries;
    try {
      entries = await readdir(path.join(base, relative), { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") {
        return;
      }
      throw error;
    }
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

function checkActionDirectory(segments, vocabulary) {
  const display = `.github/actions/${segments.join("/")}`;
  const badSegment = segments.find((segment) => !KEBAB.test(segment));
  if (badSegment !== undefined) {
    return `action directory \`${display}\` has a segment \`${badSegment}\` that is not kebab-case`;
  }
  const unitOk = (unit) =>
    isVerbFirst(unit, vocabulary) ||
    vocabulary.toolNames.includes(unit) ||
    vocabulary.engines.includes(unit);
  if (segments.length === 1) {
    return unitOk(segments[0])
      ? undefined
      : `action directory \`${display}\` must be verb-first, an engine, or the name of the one tool it wraps`;
  }
  if (segments.length === 2) {
    const [lane, unit] = segments;
    const validCapability = vocabulary.capabilities.some((entry) => entry.name === lane);
    if (!isSlotName(lane, vocabulary) && !validCapability) {
      return `action directory \`${display}\`: \`${lane}\` is not a lane slot (\`<lifecycle-phase>-<function>\`) or capability name`;
    }
    return unitOk(unit)
      ? undefined
      : `action directory \`${display}\`: unit \`${unit}\` must be verb-first, an engine, or the name of the one tool it wraps`;
  }
  return `action directory \`${display}\` is nested too deep; use \`.github/actions/<lane>/<unit>/\` or a flat directory`;
}

async function actionMetadataFindings(root, file, directory, vocabulary) {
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
  findings.push(...checkStepGuardrails(file, runsSteps, lineCounter));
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
    findings.push(...(await actionMetadataFindings(resolvedRoot, file, segments.at(-1), words)));
  }
  if (mode === "advisory") {
    for (const item of findings) {
      item.level = "warning";
    }
  }
  const sortKey = (item) => [item.file, String(item.line).padStart(6, "0"), item.rule].join("\0");
  return findings.sort((left, right) => sortKey(left).localeCompare(sortKey(right)));
}

function escapeData(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function escapeProperty(text) {
  return escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

export function formatAnnotation(item) {
  return (
    `::${item.level} file=${escapeProperty(item.file)},line=${item.line},` +
    `title=${escapeProperty(`naming-lint ${item.rule}`)}::${escapeData(item.message)}`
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
