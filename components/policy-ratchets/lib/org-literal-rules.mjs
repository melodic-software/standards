import { readFileSync } from "node:fs";

import {
  compileRules,
  scanFile,
  selectRules,
} from "../../literal-ban-policy/check-literal-bans.mjs";
import {
  DEFAULT_POLICY_PATH,
  KNOWN_ACCOUNT_ID_POLICY_PATH,
} from "../../literal-ban-policy/lib/exceptions.mjs";
import { normalizePath } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { resolveSeverity } from "./workflow-yaml.mjs";

const readRules = (policyPath) => compileRules(JSON.parse(readFileSync(policyPath, "utf8")));
const BANNED_LITERALS = readRules(DEFAULT_POLICY_PATH);
const KNOWN_ACCOUNT_IDS = readRules(KNOWN_ACCOUNT_ID_POLICY_PATH);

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

function findBannedLiterals(files, compiledRules, { bannedLiterals, bannedLiteralExceptions }) {
  const byRule = new Map(compiledRules.map(({ id }) => [id, []]));
  if (bannedLiterals === "off") return byRule;
  for (const { path, content } of files) {
    const file = normalizePath(path);
    const rules = selectRules(file, compiledRules).filter(
      ({ id }) => !Object.hasOwn(bannedLiteralExceptions[id] ?? {}, file),
    );
    if (rules.length === 0) continue;
    const findings = scanFile(content, file, rules);
    for (const finding of toRatchetFindings(findings, bannedLiterals)) {
      byRule.get(finding.rule).push(finding);
    }
  }
  return byRule;
}

export function collectOrgLiteralPairs(
  { files, baseFiles, fixtureFiles, baseFixtureFiles },
  ratchets,
) {
  const pairByRule = (compiledRules, headFiles, filesAtBase) => {
    const head = findBannedLiterals(headFiles, compiledRules, ratchets);
    const base = baseFiles && findBannedLiterals(filesAtBase, compiledRules, ratchets);
    return compiledRules.map(({ id }) => [head.get(id), base?.get(id) ?? null]);
  };
  return [
    ...pairByRule(
      BANNED_LITERALS,
      [...files, ...fixtureFiles],
      [...(baseFiles ?? []), ...(baseFixtureFiles ?? [])],
    ),
    ...pairByRule(KNOWN_ACCOUNT_IDS, files, baseFiles).map((pair) => [...pair, "auto"]),
  ];
}
