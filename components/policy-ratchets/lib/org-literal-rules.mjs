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

export function collectOrgLiteralPairs(
  { files, baseFiles, fixtureFiles, baseFixtureFiles },
  ratchets,
) {
  const pairWithBase = (find) => [find(files), baseFiles ? find(baseFiles) : null];
  const literalFiles = [...files, ...fixtureFiles];
  const baseLiteralFiles = baseFiles && [...baseFiles, ...baseFixtureFiles];
  const findIds = (scanned) => findMagicIds(scanned, ratchets);
  return [
    ...BANNED_LITERALS.map((rule) => [
      findBannedLiteral(literalFiles, rule, ratchets),
      baseLiteralFiles && findBannedLiteral(baseLiteralFiles, rule, ratchets),
    ]),
    ratchets.magicIds === "error" ? pairWithBase(findIds) : [findIds(files), null],
  ];
}
