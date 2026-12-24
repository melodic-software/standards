import { readFileSync } from "node:fs";

import {
  compileRules,
  DEFAULT_POLICY_PATH,
  scanFile,
  selectRules,
} from "../../literal-ban-policy/check-literal-bans.mjs";
import { scanText, shouldScanPath } from "../../no-magic-ids/check-no-magic-ids.mjs";
import { hasCategoryAndReason, SUPPRESSION_CATEGORIES } from "./suppression-scanner.mjs";
import { normalizePath, resolveSeverity } from "./workflow-yaml.mjs";

const BANNED_LITERALS = compileRules(JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8")));
const BANNED_LITERAL_IDS = new Set(BANNED_LITERALS.map(({ id }) => id));
const REASON_FORMAT = `"<category>: <why>: <link to the evidence>" with a category of ${Object.keys(SUPPRESSION_CATEGORIES).join(", ")}`;

export function findExceptionProblems({ bannedLiteralExceptions = {} }, location) {
  return Object.entries(bannedLiteralExceptions).flatMap(([id, reasonByPath]) => {
    const ruleLocation = `${location}.bannedLiteralExceptions.${id}`;
    if (!BANNED_LITERAL_IDS.has(id)) {
      return [`${ruleLocation} names no rule of components/literal-ban-policy/policy.json`];
    }
    return Object.entries(reasonByPath)
      .filter(([, reason]) => !hasCategoryAndReason(reason, { needsLink: true }))
      .map(
        ([path, reason]) =>
          `${ruleLocation}.${path} is ${JSON.stringify(reason)}, not ${REASON_FORMAT}`,
      );
  });
}

function toRatchetFindings(findings, mode) {
  return findings.map(({ rule, file, line, message }) => ({
    rule,
    severity: resolveSeverity(mode),
    file,
    line,
    actual: 1,
    message,
  }));
}

function findBannedLiteral(files, rule, { bannedLiterals, bannedLiteralExceptions }) {
  if (bannedLiterals === "off") return [];
  const exceptions = bannedLiteralExceptions[rule.id] ?? {};
  return files.flatMap(({ path, content }) => {
    const file = normalizePath(path);
    if (Object.hasOwn(exceptions, file)) return [];
    const findings = scanFile(content, file, selectRules(file, [rule]));
    return toRatchetFindings(findings, bannedLiterals);
  });
}

function findMagicIds(files, { magicIds }) {
  if (magicIds === "off") return [];
  return files.flatMap(({ path, content }) => {
    const file = normalizePath(path);
    return shouldScanPath(file) ? toRatchetFindings(scanText(content, file), magicIds) : [];
  });
}

export function collectOrgLiteralPairs({ files, baseFiles }, ratchets) {
  const pairWithBase = (find) => [find(files), baseFiles ? find(baseFiles) : null];
  const findIds = (scanned) => findMagicIds(scanned, ratchets);
  return [
    ...BANNED_LITERALS.map((rule) =>
      pairWithBase((scanned) => findBannedLiteral(scanned, rule, ratchets)),
    ),
    ratchets.magicIds === "error" ? pairWithBase(findIds) : [findIds(files), null],
  ];
}
