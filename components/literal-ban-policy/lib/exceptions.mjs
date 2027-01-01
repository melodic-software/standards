import { readFileSync } from "node:fs";
import path from "node:path";

export const DEFAULT_POLICY_PATH = path.resolve(import.meta.dirname, "../policy.json");
export const MODEL_VERSION_POLICY_PATH = path.resolve(import.meta.dirname, "../model-version.json");
export const KNOWN_ACCOUNT_ID_POLICY_PATH = path.resolve(
  import.meta.dirname,
  "../known-account-id.json",
);
const readRuleIds = (policyPath) =>
  JSON.parse(readFileSync(policyPath, "utf8")).rules.map(({ id }) => id);
const RULE_IDS = new Set(readRuleIds(DEFAULT_POLICY_PATH));
const MARKER_RULE_IDS = new Set([
  ...RULE_IDS,
  ...readRuleIds(MODEL_VERSION_POLICY_PATH),
  ...readRuleIds(KNOWN_ACCOUNT_ID_POLICY_PATH),
]);
export const canMarkerAllow = (ruleId) => MARKER_RULE_IDS.has(ruleId);
export const ALLOW_MARKER_RE = /literal-ban:[ \t]*allow[ \t]+(?<rules>[a-z0-9-]+)(?=[ \t]+\S)/iu;

export const SUPPRESSION_CATEGORIES = Object.freeze({
  "outside-limit": "a tool or owner outside this file forces it",
  "false-positive": "the rule matches text that is not its target",
  "owner-keep": "an owner decision keeps it, with its link in the reason",
});
const REASON_FORMAT = `"<category>: <why>: <link to the evidence>" with a category of ${Object.keys(SUPPRESSION_CATEGORIES).join(", ")}`;
const REASON_RE = new RegExp(
  String.raw`(?<![\w-])(${Object.keys(SUPPRESSION_CATEGORIES).join("|")}):([^\n]*)`,
  "gu",
);
const PLACEHOLDER_RE = /<(?![ \t]*https?:)[ \t\d_*.)]*\p{L}(?:[^<>\n]|<[^<>\n]*>)*>/gu;

function holdsWord(reason) {
  const written = reason.replace(PLACEHOLDER_RE, " ");
  const words = written === reason ? reason : written.replace(/https?:\/\/\S+/gu, " ");
  return /\p{L}{2}/u.test(words);
}

export function readReason(text) {
  const [, category] =
    [...text.matchAll(REASON_RE)].find(([, , reason]) => holdsWord(reason)) ?? [];
  return { category, hasLink: /https?:\/\/\S/u.test(text) };
}

export const joinReasons = (reasons) => ({
  category: reasons.find(({ category }) => category)?.category,
  hasLink: reasons.some(({ hasLink }) => hasLink),
});

export function isReasonEnough({ category, hasLink }, { needsLink = false } = {}) {
  if (!category) return false;
  return hasLink || !(needsLink || category === "owner-keep");
}

export const hasCategoryAndReason = (text, options) => isReasonEnough(readReason(text), options);

const isMapping = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function findReasonProblems(reasonByPath, location) {
  if (!isMapping(reasonByPath)) return [`${location} is not an object`];
  return Object.entries(reasonByPath)
    .filter(([, reason]) => !hasCategoryAndReason(String(reason), { needsLink: true }))
    .map(
      ([file, reason]) => `${location}.${file} is ${JSON.stringify(reason)}, not ${REASON_FORMAT}`,
    );
}

export function findExceptionProblems({ bannedLiteralExceptions = {} }, location) {
  const settingLocation = `${location}.bannedLiteralExceptions`;
  if (!isMapping(bannedLiteralExceptions)) return [`${settingLocation} is not an object`];
  return Object.entries(bannedLiteralExceptions).flatMap(([id, reasonByPath]) => {
    const ruleLocation = `${settingLocation}.${id}`;
    if (!RULE_IDS.has(id)) {
      return [`${ruleLocation} names no rule of components/literal-ban-policy/policy.json`];
    }
    return findReasonProblems(reasonByPath, ruleLocation);
  });
}
