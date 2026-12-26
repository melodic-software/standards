export const SCHEMA_VERSION = 1;

const MIN_HEADING_LEVEL = 1;
const MAX_HEADING_LEVEL = 6;

const BOOLEAN_KEYS = Object.freeze([
  "requireMapWhenMultipleGlossaries",
  "forbidEmptyGlossary",
  "forbidDuplicateTermsInFile",
  "forbidLowercaseGlossaryFile",
  "forbidBoldTermDefinitions",
  "forbidEmphasisAvoidMarkers",
  "forbidTableTermDefinitions",
  "requireRelationshipsForSharedTerms",
]);

const STRING_ARRAY_KEYS = Object.freeze(["allowedMetadataPrefixes", "nonTermHeadings"]);

const ALLOWED_POLICY_KEYS = new Set([
  "$schema",
  "schemaVersion",
  "glossaryFileName",
  "glossaryMapFileName",
  "entryHeadingLevels",
  "avoidPrefix",
  "alsoCalledPrefix",
  "allowedMetadataPrefixes",
  "nonTermHeadings",
  "mapSections",
  "maxBytes",
  "ignoreDirectories",
  "additionalGlossaryPaths",
  ...BOOLEAN_KEYS,
]);

const REQUIRED_BASE_KEYS = Object.freeze([
  "schemaVersion",
  "glossaryFileName",
  "glossaryMapFileName",
  "entryHeadingLevels",
  "avoidPrefix",
  "alsoCalledPrefix",
  "allowedMetadataPrefixes",
  "nonTermHeadings",
  "mapSections",
  "maxBytes",
  "ignoreDirectories",
  "additionalGlossaryPaths",
  ...BOOLEAN_KEYS,
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function assertSingleFileName(value, fieldName, source) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${source}: ${fieldName} must be a non-empty filename string.`);
  }
  const trimmed = value.trim();
  const hasSeparator = trimmed.includes("/") || trimmed.includes("\\");
  const isDotName = trimmed === "." || trimmed === "..";
  if (hasSeparator || isDotName || trimmed !== value) {
    throw new Error(
      `${source}: ${fieldName} must be a single filename without path separators or traversal (got "${value}").`,
    );
  }
  return trimmed;
}

export function assertRepoRelativePath(value, fieldName, source) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${source}: ${fieldName} must be a non-empty repo-relative path.`);
  }
  if (value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/u.test(value)) {
    throw new Error(`${source}: ${fieldName} must be a repo-relative POSIX path (got "${value}").`);
  }
  const segments = value.split("/");
  const hasInvalidSegment = segments.some((seg) => seg === "" || seg === "." || seg === "..");
  if (hasInvalidSegment) {
    throw new Error(
      `${source}: ${fieldName} must not contain empty, ".", or ".." segments (got "${value}").`,
    );
  }
  return value;
}

function assertNonEmptyString(value, fieldName, source) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${source}: ${fieldName} must be a non-empty string.`);
  }
  return value;
}

function assertHeadingLevels(value, source) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${source}: entryHeadingLevels must be a non-empty array of integers 1..6.`);
  }
  for (const level of value) {
    const valid =
      Number.isInteger(level) && level >= MIN_HEADING_LEVEL && level <= MAX_HEADING_LEVEL;
    if (!valid) {
      throw new Error(
        `${source}: entryHeadingLevels entries must be integers in ${MIN_HEADING_LEVEL}..${MAX_HEADING_LEVEL}.`,
      );
    }
  }
  return [...new Set(value)].sort((a, b) => a - b);
}

function assertStringArray(value, fieldName, source) {
  if (!Array.isArray(value)) {
    throw new Error(`${source}: ${fieldName} must be an array of non-empty strings.`);
  }
  return value.map((item, idx) => assertNonEmptyString(item, `${fieldName}[${idx}]`, source));
}

function assertDirectoryList(value, source) {
  if (!Array.isArray(value)) {
    throw new Error(`${source}: ignoreDirectories must be an array of directory names.`);
  }
  return value.map((item, idx) => assertSingleFileName(item, `ignoreDirectories[${idx}]`, source));
}

function assertPathList(value, fieldName, source) {
  if (!Array.isArray(value)) {
    throw new Error(`${source}: ${fieldName} must be an array of repo-relative paths.`);
  }
  return value.map((item, idx) => assertRepoRelativePath(item, `${fieldName}[${idx}]`, source));
}

function assertMapSections(value, source, requireBoth) {
  if (!isPlainObject(value)) {
    throw new Error(`${source}: mapSections must be an object.`);
  }
  const result = {};
  for (const key of Object.keys(value)) {
    if (key !== "contexts" && key !== "relationships") {
      throw new Error(`${source}: unknown mapSections key "${key}".`);
    }
    result[key] = assertNonEmptyString(value[key], `mapSections.${key}`, source);
  }
  if (requireBoth && (!result.contexts || !result.relationships)) {
    throw new Error(`${source}: mapSections must define both "contexts" and "relationships".`);
  }
  return result;
}

function validateScalarOverrides(raw, source, validated) {
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`${source}: schemaVersion must be ${SCHEMA_VERSION}.`);
  }
  if (raw.glossaryFileName !== undefined) {
    validated.glossaryFileName = assertSingleFileName(
      raw.glossaryFileName,
      "glossaryFileName",
      source,
    );
  }
  if (raw.glossaryMapFileName !== undefined) {
    validated.glossaryMapFileName = assertSingleFileName(
      raw.glossaryMapFileName,
      "glossaryMapFileName",
      source,
    );
  }
  if (raw.avoidPrefix !== undefined) {
    validated.avoidPrefix = assertNonEmptyString(raw.avoidPrefix, "avoidPrefix", source);
  }
  if (raw.alsoCalledPrefix !== undefined) {
    validated.alsoCalledPrefix = assertNonEmptyString(
      raw.alsoCalledPrefix,
      "alsoCalledPrefix",
      source,
    );
  }
  if (raw.maxBytes !== undefined) {
    if (!Number.isInteger(raw.maxBytes) || raw.maxBytes < 1) {
      throw new Error(`${source}: maxBytes must be a positive integer.`);
    }
    validated.maxBytes = raw.maxBytes;
  }
}

function validateCollectionOverrides(raw, source, validated, requireBothSections) {
  if (raw.entryHeadingLevels !== undefined) {
    validated.entryHeadingLevels = assertHeadingLevels(raw.entryHeadingLevels, source);
  }
  for (const key of STRING_ARRAY_KEYS) {
    if (raw[key] !== undefined) {
      validated[key] = assertStringArray(raw[key], key, source);
    }
  }
  if (raw.mapSections !== undefined) {
    validated.mapSections = assertMapSections(raw.mapSections, source, requireBothSections);
  }
  if (raw.ignoreDirectories !== undefined) {
    validated.ignoreDirectories = assertDirectoryList(raw.ignoreDirectories, source);
  }
  if (raw.additionalGlossaryPaths !== undefined) {
    validated.additionalGlossaryPaths = assertPathList(
      raw.additionalGlossaryPaths,
      "additionalGlossaryPaths",
      source,
    );
  }
  for (const key of BOOLEAN_KEYS) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== "boolean") {
        throw new Error(`${source}: ${key} must be a boolean.`);
      }
      validated[key] = raw[key];
    }
  }
}

export function validatePolicyOverride(raw, source = "override", { requireAll = false } = {}) {
  if (!isPlainObject(raw)) {
    throw new Error(`${source}: policy must be a JSON object.`);
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_POLICY_KEYS.has(key)) {
      throw new Error(`${source}: unknown policy key "${key}".`);
    }
  }
  if (requireAll) {
    for (const key of REQUIRED_BASE_KEYS) {
      if (raw[key] === undefined) {
        throw new Error(`${source}: missing required policy key "${key}".`);
      }
    }
  }
  const validated = {};
  if (raw.schemaVersion !== undefined) {
    validated.schemaVersion = raw.schemaVersion;
  }
  validateScalarOverrides(raw, source, validated);
  validateCollectionOverrides(raw, source, validated, requireAll);
  return validated;
}
