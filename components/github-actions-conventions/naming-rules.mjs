import { isMap, isScalar, isSeq } from "yaml";

import {
  leadingLifecyclePhase,
  lifecyclePhaseNames,
  longestPrefix,
} from "./vocabulary-validation.mjs";
import { flattenSteps, lineOf } from "./workflow-guardrails.mjs";

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/u;
const PARTITION_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const PARTITION_MAX_LENGTH = 32;
const DISALLOWED_TEST_MATRIX_KEYS = new Set(["leg", "shard"]);
const MATRIX_OVERLOAD_EXPR = /\$\{\{[^}]*\bmatrix\.(leg|shard)\b[^}]*\}\}/u;
const MATRIX_PARTITION_EXPR = /\$\{\{[^}]*\bmatrix\.partition\b[^}]*\}\}/u;

export function scalarText(node) {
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

export function exemptionsFor(file, repository, vocabulary) {
  return vocabulary.exemptions.filter((exemption) => {
    if (exemption.repository !== undefined && exemption.repository !== repository) {
      return false;
    }
    return exemption.path.endsWith("*")
      ? file.startsWith(exemption.path.slice(0, -1))
      : file === exemption.path;
  });
}

export function isWaived(exemptions, rule) {
  return exemptions.some(
    (exemption) => exemption.rules.includes("*") || exemption.rules.includes(rule),
  );
}

export function finding(level, rule, file, line, message) {
  return { level, rule, file, line, message };
}

export function isPrivateWorkflowStem(stem, vocabulary) {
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

export function extractWorkflowTriggers(onNode) {
  const nodes = triggerNodes(onNode);
  const ok =
    nodes.length > 0 &&
    nodes.every(
      (node) => isScalar(node) && typeof node.value === "string" && node.value.trim() !== "",
    );
  return { ok, triggers: ok ? nodes.map((node) => node.value) : [] };
}

export function checkPrivateWorkflowTriggers({
  stem,
  onPair,
  triggerInfo,
  lineCounter,
  vocabulary,
}) {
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

function checkOnPrefixedWorkflowFilename(stem, triggerInfo) {
  if (stem === "on-workflow-call" || stem === "on-factory" || stem.startsWith("on-factory-")) {
    return `consumer workflow \`${stem}\` cannot use reserved \`${stem}\` naming`;
  }
  const hasNonCallTrigger =
    triggerInfo?.ok && triggerInfo.triggers.some((trigger) => trigger !== "workflow_call");
  if (triggerInfo !== undefined && (!triggerInfo.ok || !hasNonCallTrigger)) {
    return triggerInfo.ok
      ? `consumer trigger workflow \`${stem}\` cannot be \`workflow_call\`-only; reusable capabilities use lifecycle-phase-free \`<verb>[-<noun>]\``
      : `consumer trigger workflow \`${stem}\` must declare a non-empty \`on:\` trigger`;
  }
  return undefined;
}

function checkLifecycleSlotFilename(stem, vocabulary) {
  const parsed = parseSlotName(stem, vocabulary);
  if (parsed.lifecyclePhase === undefined) {
    return (
      `file name \`${stem}\` must start with a lifecycle phase ` +
      `(${lifecyclePhaseNames(vocabulary).join(", ")}), use \`on-<event>\`, or match a registered capability. ` +
      "Fix: give the file and its `name:` a name in one of these forms; if a reusable workflow needs a new capability, " +
      listInVocabularyFix("capabilities")
    );
  }
  if (parsed.function !== undefined) {
    return undefined;
  }
  const allowed = vocabulary.functions[parsed.lifecyclePhase].map((entry) => entry.name);
  const problem = `file name \`${stem}\` has no function word allowed for lifecycle phase \`${parsed.lifecyclePhase}\``;
  const listFix = listInVocabularyFix(`functions.${parsed.lifecyclePhase}`);
  return allowed.length > 0
    ? `${problem} (${allowed.join(", ")}). Fix: name the file and its \`name:\` with the listed word that says what it does; if a new word is needed, ${listFix}`
    : `${problem} (the lifecycle phase has none yet). Fix: use the lifecycle phase that fits; if a new word is needed, ${listFix}`;
}

export function checkWorkflowFilename(stem, triggerInfo, vocabulary) {
  if (isPrivateWorkflowStem(stem, vocabulary)) {
    const pattern = new RegExp(vocabulary.privateWorkflows.pattern, "u");
    return pattern.test(stem)
      ? undefined
      : `private workflow file name \`${stem}\` must start with \`${vocabulary.privateWorkflows.prefix}\` followed by kebab-case`;
  }
  if (!KEBAB.test(stem)) {
    return `file name \`${stem}\` is not kebab-case`;
  }
  if (vocabulary.capabilities.some((entry) => entry.name === stem)) {
    const isCallOnly =
      triggerInfo?.ok &&
      triggerInfo.triggers.length === 1 &&
      triggerInfo.triggers[0] === "workflow_call";
    return triggerInfo !== undefined && !isCallOnly
      ? `capability workflow \`${stem}\` must declare \`on: workflow_call\` only; consumer trigger workflows must use \`<lifecycle-phase>-<function>\` or \`on-*\``
      : undefined;
  }
  if (stem.startsWith("on-")) {
    return checkOnPrefixedWorkflowFilename(stem, triggerInfo);
  }
  return checkLifecycleSlotFilename(stem, vocabulary);
}

function isNamedAfterCalledWorkflow(id, uses, { privateWorkflows }) {
  const file = `.github/workflows/${privateWorkflows.prefix}${id}.yml`;
  return uses === `./${file}` || uses === `$/${file}`;
}

export function checkJobId(file, id, line, vocabulary, uses) {
  if (!KEBAB.test(id)) {
    return finding("error", "job-id-kebab", file, line, `job id \`${id}\` is not kebab-case`);
  }
  if (
    vocabulary.reservedJobIds.includes(id) ||
    vocabulary.engines.includes(id) ||
    vocabulary.toolNames.includes(id) ||
    isSlotName(id, vocabulary) ||
    isNamedAfterCalledWorkflow(id, uses, vocabulary)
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
      "or reserved id, nor the name of the private workflow it calls; name it for what it does, verb first",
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

function inspectMatrixIncludeEntry(entry, context) {
  let flaggedOverload = false;
  let hasPartition = false;
  const findings = [];
  if (!isMap(entry)) {
    return { flaggedOverload, hasPartition, findings };
  }
  for (const entryPair of entry.items) {
    const entryKey = scalarText(entryPair.key);
    if (DISALLOWED_TEST_MATRIX_KEYS.has(entryKey)) {
      flaggedOverload = true;
      findings.push(
        partitionFinding(
          context,
          entryPair.key,
          `job \`${context.id}\` uses overloaded \`matrix.${entryKey}\` in \`include\`; use semantic \`matrix.partition\` slugs instead`,
        ),
      );
    } else if (entryKey === "partition") {
      hasPartition = true;
      findings.push(...partitionEntryFindings(entryPair.value, context));
    }
  }
  return { flaggedOverload, hasPartition, findings };
}

function inspectMatrixPair(pair, context) {
  const key = scalarText(pair.key);
  if (DISALLOWED_TEST_MATRIX_KEYS.has(key)) {
    return {
      flaggedOverload: true,
      hasPartition: false,
      findings: [
        partitionFinding(
          context,
          pair.key,
          `job \`${context.id}\` uses overloaded \`matrix.${key}\`; use semantic \`matrix.partition\` slugs (\`[a-z0-9-]+\`, <= ${PARTITION_MAX_LENGTH} chars) instead (\`leg\` is reserved for credential fallback and \`shard\` for mechanical \`I/N\` slicing)`,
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
  if (key !== "include" || !isSeq(pair.value)) {
    return { flaggedOverload: false, hasPartition: false, findings: [] };
  }
  let flaggedOverload = false;
  let hasPartition = false;
  const findings = [];
  for (const entry of pair.value.items) {
    const entryResult = inspectMatrixIncludeEntry(entry, context);
    flaggedOverload = flaggedOverload || entryResult.flaggedOverload;
    hasPartition = hasPartition || entryResult.hasPartition;
    findings.push(...entryResult.findings);
  }
  return { flaggedOverload, hasPartition, findings };
}

function inspectMatrixMap(matrix, context) {
  const findings = [];
  let flaggedOverload = false;
  let hasPartition = false;
  if (!isMap(matrix)) {
    return { findings, flaggedOverload, hasPartition };
  }
  for (const pair of matrix.items) {
    const pairResult = inspectMatrixPair(pair, context);
    findings.push(...pairResult.findings);
    flaggedOverload = flaggedOverload || pairResult.flaggedOverload;
    hasPartition = hasPartition || pairResult.hasPartition;
  }
  return { findings, flaggedOverload, hasPartition };
}

function matrixJobNameFindings(
  { hasPartition, flaggedOverload, jobName, jobNameNode, matrix },
  context,
) {
  if (jobName === undefined) {
    return [];
  }
  const findings = [];
  if (hasPartition && !MATRIX_PARTITION_EXPR.test(jobName)) {
    findings.push(
      partitionFinding(
        context,
        jobNameNode ?? matrix,
        `job \`${context.id}\` defines \`matrix.partition\` without displaying \`\${{ matrix.partition }}\` or \`\${{ matrix.partition.id }}\` in \`name:\``,
      ),
    );
  }
  if (!flaggedOverload) {
    const match = MATRIX_OVERLOAD_EXPR.exec(jobName);
    if (match !== null) {
      findings.push(
        partitionFinding(
          context,
          jobNameNode,
          `job \`${context.id}\` name references overloaded \`matrix.${match[1]}\`; use semantic \`matrix.partition\` slugs (\`[a-z0-9-]+\`, <= ${PARTITION_MAX_LENGTH} chars) instead`,
        ),
      );
    }
  }
  return findings;
}

export function testMatrixPartitionFindings({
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
  const strategy = job.get("strategy", true);
  const matrix = isMap(strategy) ? strategy.get("matrix", true) : undefined;
  const { findings, flaggedOverload, hasPartition } = inspectMatrixMap(matrix, context);
  findings.push(
    ...matrixJobNameFindings(
      { hasPartition, flaggedOverload, jobName, jobNameNode, matrix },
      context,
    ),
  );
  return findings;
}

export function stepFindings(file, steps, lineCounter, vocabulary) {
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

export function checkActionDirectory(segments, vocabulary) {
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
