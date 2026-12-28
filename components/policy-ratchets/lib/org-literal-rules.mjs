import { readFileSync } from "node:fs";

import {
  compileRules,
  scanFile,
  selectRules,
} from "../../literal-ban-policy/check-literal-bans.mjs";
import { DEFAULT_POLICY_PATH } from "../../literal-ban-policy/lib/exceptions.mjs";
import { normalizePath } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { scanText, shouldScanPath } from "../../no-magic-ids/check-no-magic-ids.mjs";
import { resolveSeverity } from "./workflow-yaml.mjs";

const BANNED_LITERALS = compileRules(JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8")));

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

function findBannedLiterals(files, { bannedLiterals, bannedLiteralExceptions }) {
  const byRule = new Map(BANNED_LITERALS.map(({ id }) => [id, []]));
  if (bannedLiterals === "off") return byRule;
  for (const { path, content } of files) {
    const file = normalizePath(path);
    const rules = selectRules(file, BANNED_LITERALS).filter(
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

function findMagicIds(files, { magicIds }) {
  if (magicIds === "off") return [];
  return files.flatMap(({ path, content }) => {
    const file = normalizePath(path);
    return shouldScanPath(file) ? toRatchetFindings(scanText(content, file), magicIds) : [];
  });
}

export function collectOrgLiteralPairs(
  { files, baseFiles, fixtureFiles, baseFixtureFiles },
  ratchets,
) {
  const pairWithBase = (find) => [find(files), baseFiles ? find(baseFiles) : null];
  const head = findBannedLiterals([...files, ...fixtureFiles], ratchets);
  const base = baseFiles && findBannedLiterals([...baseFiles, ...baseFixtureFiles], ratchets);
  const findIds = (scanned) => findMagicIds(scanned, ratchets);
  return [
    ...BANNED_LITERALS.map(({ id }) => [head.get(id), base?.get(id) ?? null]),
    ratchets.magicIds === "error" ? pairWithBase(findIds) : [findIds(files), null],
  ];
}
