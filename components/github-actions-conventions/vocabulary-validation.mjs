import { lstat, readFile } from "node:fs/promises";
import path from "node:path";

import Ajv2020 from "ajv/dist/2020.js";
import { parseDocument } from "yaml";

export class ConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigurationError";
  }
}

const MODULE_DIRECTORY = import.meta.dirname;
export const DEFAULT_VOCABULARY_PATH = path.join(MODULE_DIRECTORY, "vocabulary.json");
const VOCABULARY_SCHEMA_PATH = path.join(MODULE_DIRECTORY, "vocabulary.schema.json");
const REPOSITORY_CONFIG_SCHEMA_PATH = path.join(MODULE_DIRECTORY, "repository-config.schema.json");
const DOMAIN_ENUMS_SCHEMA_PATH = path.resolve(
  MODULE_DIRECTORY,
  "../../schemas/v1/domain-enums.schema.json",
);
const DEFAULT_REPOSITORY_CONFIG_RELATIVE = path.join(".github", "naming-lint.json");

export function longestPrefix(candidates, text) {
  return candidates
    .filter((candidate) => text === candidate || text.startsWith(`${candidate}-`))
    .sort((left, right) => right.length - left.length)[0];
}

function lifecyclePhaseEntries(vocabulary) {
  return vocabulary.lifecyclePhases ?? vocabulary.stages ?? [];
}

export function lifecyclePhaseNames(vocabulary) {
  return lifecyclePhaseEntries(vocabulary).map((entry) => entry.name);
}

export function leadingLifecyclePhase(name, vocabulary) {
  return longestPrefix(lifecyclePhaseNames(vocabulary), name);
}

function parseJson(source, location) {
  // uniqueKeys rejects duplicate keys, which JSON.parse silently resolves to the last
  // value: https://eemeli.org/yaml/#parse-options
  const document = parseDocument(source, { schema: "json", strict: true, uniqueKeys: true });
  if (document.errors.length > 0) {
    throw new ConfigurationError(`${location} is not valid JSON: ${document.errors[0].message}`);
  }
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new ConfigurationError(`${location} is not valid JSON: ${error.message}`);
  }
}

function compilePattern(pattern, location) {
  try {
    return new RegExp(pattern, "u");
  } catch (error) {
    throw new ConfigurationError(`${location} is not a valid regular expression: ${error.message}`);
  }
}

let validateVocabularyStructure;
let validateRepositoryConfigStructure;
let schemaError;
try {
  const ajv = new Ajv2020({
    allErrors: false,
    strict: true,
    validateFormats: false,
  });
  const vocabularySchema = parseJson(
    await readFile(VOCABULARY_SCHEMA_PATH, "utf8"),
    VOCABULARY_SCHEMA_PATH,
  );
  ajv.addSchema(
    parseJson(await readFile(DOMAIN_ENUMS_SCHEMA_PATH, "utf8"), DOMAIN_ENUMS_SCHEMA_PATH),
  );
  validateVocabularyStructure = ajv.compile(vocabularySchema);
  validateRepositoryConfigStructure = ajv.compile(
    parseJson(await readFile(REPOSITORY_CONFIG_SCHEMA_PATH, "utf8"), REPOSITORY_CONFIG_SCHEMA_PATH),
  );
} catch (error) {
  schemaError =
    error instanceof ConfigurationError
      ? error
      : new ConfigurationError(`cannot load ${VOCABULARY_SCHEMA_PATH}: ${error.message}`);
}

export function validateRepositoryConfig(
  config,
  location = "repository config",
  reservedJobIds = ["ci-status"],
) {
  if (schemaError !== undefined) {
    throw schemaError;
  }
  if (!validateRepositoryConfigStructure(config)) {
    const [error] = validateRepositoryConfigStructure.errors;
    throw new ConfigurationError(
      `${location} does not match repository-config.schema.json: ${error.instancePath || "/"} ${error.message}`,
    );
  }
  const advisoryJobs = config.advisoryJobs ?? [];
  const seen = new Set();
  for (const entry of advisoryJobs) {
    if (reservedJobIds.includes(entry.jobId)) {
      throw new ConfigurationError(
        `${location} advisoryJobs cannot exempt reserved job \`${entry.jobId}\``,
      );
    }
    if (seen.has(entry.jobId)) {
      throw new ConfigurationError(`${location} advisoryJobs lists \`${entry.jobId}\` twice`);
    }
    seen.add(entry.jobId);
  }
  return { schemaVersion: 1, advisoryJobs };
}

export async function loadRepositoryConfig(root, configPath, reservedJobIds = ["ci-status"]) {
  const explicit = configPath !== undefined;
  const target = explicit
    ? path.resolve(configPath)
    : path.join(path.resolve(root), DEFAULT_REPOSITORY_CONFIG_RELATIVE);
  let stats;
  try {
    stats = await lstat(target);
  } catch (error) {
    if (error.code === "ENOENT" && !explicit) {
      return { schemaVersion: 1, advisoryJobs: [] };
    }
    throw new ConfigurationError(`cannot read ${target}: ${error.message}`);
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new ConfigurationError(`${target} must be a regular file, not a symlink or directory`);
  }
  const raw = await readFile(target, "utf8");
  return validateRepositoryConfig(parseJson(raw, target), target, reservedJobIds);
}

function canMatchWorkflowPath(exemptionPath) {
  if (!exemptionPath.endsWith("*")) {
    return exemptionPath.startsWith(".github/workflows/");
  }
  const prefix = exemptionPath.slice(0, -1);
  return prefix.startsWith(".github/workflows/") || ".github/workflows/".startsWith(prefix);
}

function validateExemptionEntry(exemption, location) {
  if (exemption.rules.includes("*") && canMatchWorkflowPath(exemption.path)) {
    throw new ConfigurationError(
      `${location} exemption ${exemption.path} cannot use wildcard "*" for workflow rules`,
    );
  }
  if (exemption.rules.includes("workflow-name") && exemption.expectedName === undefined) {
    throw new ConfigurationError(
      `${location} exemption ${exemption.path} waives workflow-name without an expectedName`,
    );
  }
  if (
    exemption.rules.includes("workflow-private-cross-repo-call") &&
    exemption.allowedTargets === undefined
  ) {
    throw new ConfigurationError(
      `${location} exemption ${exemption.path} waives workflow-private-cross-repo-call without allowedTargets`,
    );
  }
}

function validateLifecyclePhases(vocabulary, location) {
  if (
    vocabulary.lifecyclePhases !== undefined &&
    vocabulary.stages !== undefined &&
    JSON.stringify(vocabulary.lifecyclePhases) !== JSON.stringify(vocabulary.stages)
  ) {
    throw new ConfigurationError(
      `${location} lifecyclePhases and deprecated stages alias must match identically`,
    );
  }
  const phases = lifecyclePhaseNames(vocabulary);
  if (new Set(phases).size !== phases.length) {
    throw new ConfigurationError(`${location} lists a lifecycle phase twice`);
  }
  const keys = Object.keys(vocabulary.functions);
  const missing = phases.filter((phase) => !keys.includes(phase));
  const unknown = keys.filter((key) => !phases.includes(key));
  if (missing.length > 0 || unknown.length > 0) {
    throw new ConfigurationError(
      `${location} functions must be keyed by exactly the lifecycle phase list ` +
        `(missing ${JSON.stringify(missing)}, unknown ${JSON.stringify(unknown)})`,
    );
  }
}

const startsWithVerb = (name, vocabulary) => vocabulary.verbs.includes(name.split("-")[0]);

function validateFunctions(vocabulary, location) {
  for (const [phase, functions] of Object.entries(vocabulary.functions)) {
    const names = functions.map((entry) => entry.name);
    if (new Set(names).size !== names.length) {
      throw new ConfigurationError(`${location} lists a function word twice under ${phase}`);
    }
    const nameWithoutVerb = names.find((name) => !startsWithVerb(name, vocabulary));
    if (nameWithoutVerb !== undefined) {
      throw new ConfigurationError(
        `${location} function word ${phase}-${nameWithoutVerb} does not start with an accepted verb`,
      );
    }
  }
}

function validateCapabilities(vocabulary, location) {
  const names = vocabulary.capabilities.map((entry) => entry.name);
  if (new Set(names).size !== names.length) {
    throw new ConfigurationError(`${location} lists a capability twice`);
  }
  for (const name of names) {
    if (name === "on" || name.startsWith("on-")) {
      throw new ConfigurationError(
        `${location} capability ${name} must not use the consumer trigger prefix on-`,
      );
    }
    const phasePrefix = leadingLifecyclePhase(name, vocabulary);
    if (phasePrefix !== undefined) {
      throw new ConfigurationError(
        `${location} capability ${name} must not start with lifecycle phase prefix ${phasePrefix}`,
      );
    }
    if (!startsWithVerb(name, vocabulary)) {
      throw new ConfigurationError(
        `${location} capability ${name} does not start with an accepted verb`,
      );
    }
  }
}

function validateApps({ apps }, location) {
  const pattern = compilePattern(apps.pattern, `${location} apps.pattern`);
  for (const app of apps.names) {
    if (!pattern.test(app.name)) {
      throw new ConfigurationError(`${location} app ${app.name} does not match apps.pattern`);
    }
  }
}

export function validateVocabulary(vocabulary, location = "vocabulary") {
  if (schemaError !== undefined) {
    throw schemaError;
  }
  if (!validateVocabularyStructure(vocabulary)) {
    const [error] = validateVocabularyStructure.errors;
    throw new ConfigurationError(
      `${location} does not match vocabulary.schema.json: ${error.instancePath || "/"} ${error.message}`,
    );
  }
  validateLifecyclePhases(vocabulary, location);
  validateFunctions(vocabulary, location);
  validateCapabilities(vocabulary, location);
  for (const exemption of vocabulary.exemptions) {
    validateExemptionEntry(exemption, location);
  }
  compilePattern(vocabulary.activityGrammar.pattern, `${location} activityGrammar.pattern`);
  compilePattern(vocabulary.privateWorkflows.pattern, `${location} privateWorkflows.pattern`);
  validateApps(vocabulary, location);
  return vocabulary;
}

export async function loadVocabulary(file = DEFAULT_VOCABULARY_PATH) {
  let source;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    throw new ConfigurationError(`cannot read vocabulary ${file}: ${error.message}`);
  }
  return validateVocabulary(parseJson(source, file), file);
}
