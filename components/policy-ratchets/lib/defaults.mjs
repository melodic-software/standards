import { readFileSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_POLICY_PATH as CONTEXT_BUDGET_POLICY_PATH,
  derivePolicyRatchetDefaults,
} from "../../context-budget/check-context-budget.mjs";

const COMPONENT_DIR = path.resolve(import.meta.dirname, "..");
const DEFAULT_POLICY_PATH = path.join(COMPONENT_DIR, "policy.json");
const OVERRIDES_SCHEMA_PATH = path.join(COMPONENT_DIR, "ratchet-overrides.schema.json");
const DEFINITION_PREFIX = "#/$defs/";

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function loadDefaultRatchets() {
  const base = readJson(DEFAULT_POLICY_PATH);
  const canonicalBudgets = derivePolicyRatchetDefaults(readJson(CONTEXT_BUDGET_POLICY_PATH));
  return {
    ...base,
    ...(canonicalBudgets.maxWorkflowLines === undefined
      ? {}
      : { maxWorkflowLines: canonicalBudgets.maxWorkflowLines }),
    contextBudgetsKb: {
      ...base.contextBudgetsKb,
      ...canonicalBudgets.contextBudgetsKb,
    },
    contextBudgets: { ...base.contextBudgets, ...canonicalBudgets.contextBudgets },
  };
}

export const DEFAULT_RATCHETS = deepFreeze(loadDefaultRatchets());

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function describeInteger({ minimum, maximum }) {
  return maximum === undefined
    ? `an integer of at least ${String(minimum)}`
    : `an integer from ${String(minimum)} to ${String(maximum)}`;
}

const VALUE_TYPES = {
  array: { matches: Array.isArray, describe: () => "a list" },
  boolean: { matches: (value) => typeof value === "boolean", describe: () => "true or false" },
  integer: {
    matches: (value, { minimum, maximum = Number.POSITIVE_INFINITY }) =>
      Number.isInteger(value) && value >= minimum && value <= maximum,
    describe: describeInteger,
  },
  object: {
    matches: (value, { minProperties = 0 }) =>
      isPlainObject(value) && Object.keys(value).length >= minProperties,
    describe: ({ minProperties }) => (minProperties ? "a non-empty object" : "an object"),
  },
  string: {
    matches: (value, { minLength }) => typeof value === "string" && value.length >= minLength,
    describe: () => "a non-empty string",
  },
};

function mismatch(location, value, expected) {
  return `${location} is ${JSON.stringify(value)}, not ${expected}`;
}

function findValueProblem(rule, value, location) {
  if (rule.enum) {
    const allowed = rule.enum.map((choice) => JSON.stringify(choice)).join(", ");
    return rule.enum.includes(value) ? null : mismatch(location, value, `one of ${allowed}`);
  }
  const type = VALUE_TYPES[rule.type];
  return type.matches(value, rule) ? null : mismatch(location, value, type.describe(rule));
}

function findItemProblems({ schema, rule, value, location }) {
  return value.flatMap((item, index) => {
    const itemLocation = `${location}[${String(index)}]`;
    const isRepeated = rule.uniqueItems && value.indexOf(item) < index;
    return isRepeated
      ? [`${itemLocation} repeats ${JSON.stringify(item)}`]
      : findSchemaProblems({ schema, rule: rule.items, value: item, location: itemLocation });
  });
}

function findPropertyProblems({ schema, rule, value, location }) {
  const namePattern = rule.propertyNames && new RegExp(rule.propertyNames.pattern, "u");
  return Object.entries(value).flatMap(([key, child]) => {
    const childLocation = `${location}.${key}`;
    if (namePattern && !namePattern.test(key)) {
      return [`${childLocation} has a name that does not match ${rule.propertyNames.pattern}`];
    }
    const childRule = Object.hasOwn(rule.properties ?? {}, key)
      ? rule.properties[key]
      : rule.additionalProperties;
    return childRule
      ? findSchemaProblems({ schema, rule: childRule, value: child, location: childLocation })
      : [`${childLocation} is not a known setting`];
  });
}

function findSchemaProblems({ schema, rule, value, location }) {
  const resolvedRule = rule.$ref ? schema.$defs[rule.$ref.slice(DEFINITION_PREFIX.length)] : rule;
  const problem = findValueProblem(resolvedRule, value, location);
  if (problem) return [problem];
  const context = { schema, rule: resolvedRule, value, location };
  if (Array.isArray(value)) return findItemProblems(context);
  return isPlainObject(value) ? findPropertyProblems(context) : [];
}

export function findOverrideProblems(overrides, location) {
  const schema = readJson(OVERRIDES_SCHEMA_PATH);
  return findSchemaProblems({ schema, rule: schema, value: overrides, location });
}
