import schema from "../policy.schema.json" with { type: "json" };

const PATH_PATTERN = new RegExp(schema.$defs.repoRelativePath.pattern, "u");
const TEXT_PATTERN = new RegExp(schema.$defs.nonWhitespaceString.pattern, "u");

export function assertRepoPath(value, field) {
  if (typeof value !== "string" || !PATH_PATTERN.test(value)) {
    throw new Error(`${field} must be a repo-relative POSIX path without traversal.`);
  }
  return value;
}

function assertText(value, field) {
  if (typeof value !== "string" || !TEXT_PATTERN.test(value)) {
    throw new Error(`${field} must be a non-empty string.`);
  }
}

function assertList(value, field, assertItem) {
  if (!Array.isArray(value) || new Set(value).size !== value.length) {
    throw new Error(`${field} must be an array of unique strings.`);
  }
  for (const [index, item] of value.entries()) {
    assertItem(item, `${field}[${index}]`);
  }
}

function assertField(definition, value, field) {
  if (definition.const !== undefined) {
    if (value !== definition.const) {
      throw new Error(`${field} must be ${definition.const}.`);
    }
    return;
  }
  if (definition.enum) {
    if (!definition.enum.includes(value)) {
      throw new Error(`${field} must be one of ${definition.enum.join(", ")}.`);
    }
    return;
  }
  switch (definition.type ?? definition.$ref) {
    case "boolean":
      if (typeof value !== "boolean") throw new Error(`${field} must be a boolean.`);
      return;
    case "integer":
      if (!Number.isInteger(value) || value < definition.minimum) {
        throw new Error(`${field} must be a positive integer.`);
      }
      return;
    case "#/$defs/nonWhitespaceString":
      return assertText(value, field);
    case "#/$defs/repoRelativePath":
      return assertRepoPath(value, field);
    case "#/$defs/stringList":
      return assertList(value, field, assertText);
    case "#/$defs/pathList":
      return assertList(value, field, assertRepoPath);
    default:
      throw new Error(`Unsupported policy field ${field}.`);
  }
}

function assertPattern(pattern, field) {
  try {
    return new RegExp(pattern, "u");
  } catch (error) {
    throw new Error(`${field} must be a valid regular expression.`, { cause: error });
  }
}

export function validatePolicyOverride(raw, source = "override", { requireAll = false } = {}) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${source}: policy must be a JSON object.`);
  }
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(schema.properties, key)) {
      throw new Error(`${source}: unknown policy key "${key}".`);
    }
    assertField(schema.properties[key], value, `${source}: ${key}`);
  }
  if (requireAll) {
    for (const key of Object.keys(schema.properties)) {
      if (key !== "$schema" && !Object.hasOwn(raw, key)) {
        throw new Error(`${source}: missing required policy key "${key}".`);
      }
    }
  }
  if (raw.fileNamePattern) assertPattern(raw.fileNamePattern, `${source}: fileNamePattern`);
  raw.allowedDatePatterns?.forEach((pattern, index) => {
    assertPattern(pattern, `${source}: allowedDatePatterns[${index}]`);
  });
  if (raw.softWordLimit > raw.hardWordLimit) {
    throw new Error(`${source}: softWordLimit must not exceed hardWordLimit.`);
  }
  return raw;
}
