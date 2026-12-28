import { validateRelativeLinks } from "../../glossary-policy/lib/links.mjs";
import {
  compareFindings,
  filterFindingsForChangedFiles,
  normalizeFilesInput,
} from "../../glossary-policy/lib/validate.mjs";
import { REPO_CONFIG_RELATIVE_PATH } from "./config.mjs";
import { adrFileMatcher, adrNumber, parseAdr } from "./parse-adr.mjs";

const CEILING = "allowOverCeilingFiles";
const SUBHEADINGS = "allowExtraSubheadingsFiles";
const DUPLICATES = "allowDuplicateBaselines";

function checkContent({ file, record, config, exempt, findings }) {
  const report = (issue) => findings.push({ file, severity: "error", ...issue });
  if (config.forbidNumberedH1 && record.numberedTitle) {
    report({
      rule: "numbered-h1",
      line: record.numberedTitle.line,
      message: "The title starts with an ADR number.",
      remediation: "Remove the number from the H1 and keep it in the filename.",
    });
  }
  for (const { line, prefix } of record.metadata) {
    report({
      rule: "forbidden-metadata",
      line,
      message: `The "${prefix}" metadata field is forbidden.`,
      remediation: "Remove the metadata line and leave the change history in Git.",
    });
  }
  for (const { line, date } of record.dates) {
    report({
      rule: "raw-date",
      line,
      message: `The record contains a raw date (${date}).`,
      remediation: "Remove the date or link to the dated source.",
    });
  }
  if (config.extraSubheadingsSeverity !== "off" && record.extraSubheadings.length > 0) {
    if (exempt(SUBHEADINGS, file)) return;
    for (const { line, text } of record.extraSubheadings) {
      report({
        rule: "extra-subheading",
        severity: config.extraSubheadingsSeverity,
        line,
        message: `Unexpected ADR subheading "${text}".`,
        remediation: `Fold this section into the decision or use an allowed heading (${config.allowedSubheadings.join(", ")}).`,
      });
    }
  }
}

function checkLength({ file, wordCount, config, exempt, findings }) {
  if (wordCount <= config.softWordLimit) return;
  const blocking = wordCount > config.hardWordLimit && !exempt(CEILING, file);
  const limit = blocking ? config.hardWordLimit : config.softWordLimit;
  findings.push({
    rule: blocking ? "hard-word-limit" : "soft-word-limit",
    severity: blocking ? "error" : "warning",
    file,
    line: 1,
    message: `The record has ${wordCount} words, exceeding the ${limit}-word ${blocking ? "ceiling" : "target"}.`,
    remediation: `Shorten the record to ${limit} words or fewer by linking to implementation details.`,
  });
}

function checkNumbers({ records, config, retiredNumbers, exempt, findings }) {
  const groups = Map.groupBy(records, adrNumber);
  for (const [number, files] of groups) {
    if (!number) continue;
    if (config.forbidReusedRetiredNumbers && retiredNumbers.has(number)) {
      for (const file of files) {
        findings.push({
          rule: "reused-retired-number",
          severity: "error",
          file,
          line: 1,
          message: `ADR number ${number} was retired in first-parent history.`,
          remediation: "Choose an unused ADR number and update links to the record.",
        });
      }
    }
    if (!config.forbidDuplicateNumbers || files.length < 2) continue;
    const uncovered = files.filter((file) => !exempt(DUPLICATES, file));
    if (uncovered.length === 0) continue;
    findings.push({
      rule: "duplicate-number",
      severity: "error",
      file: uncovered.at(-1),
      relatedFiles: files,
      line: 1,
      message: `ADR number ${number} is shared by ${files.join(", ")}.`,
      remediation: "Give the new record an unused number and update its references.",
    });
  }
}

function staleFindings({ unused, config, sources }) {
  const findings = [];
  for (const [key, paths] of unused) {
    const configFile = sources.get(key) ?? REPO_CONFIG_RELATIVE_PATH;
    for (const file of paths) {
      const relatedFiles =
        key === DUPLICATES
          ? config[key].filter((other) => adrNumber(other) === adrNumber(file))
          : [file];
      findings.push({
        rule: "stale-baseline",
        severity: "error",
        file: configFile,
        relatedFiles,
        line: 1,
        message: `"${file}" is missing or no longer needs its ${key} exemption.`,
        remediation: `Remove "${file}" from ${key} in ${configFile}.`,
      });
    }
  }
  return findings;
}

export function validateAdrs({
  files,
  config,
  trackedPaths,
  retiredNumbers = new Set(),
  sources = new Map(),
  configFile = "",
  changedFiles = null,
}) {
  const { fileMap, allPaths } = normalizeFilesInput(files, trackedPaths);
  const matches = adrFileMatcher(config);
  const records = [];
  const findings = [];
  const slugCache = new Map();
  const unused = new Map(
    [CEILING, SUBHEADINGS, DUPLICATES].map((key) => [key, new Set(config[key])]),
  );
  const exempt = (key, file) => unused.get(key).delete(file);

  for (const file of allPaths) {
    if (!file.startsWith(`${config.adrDirectory}/`)) continue;
    if (!matches(file)) {
      if (config.forbidNonAdrFilesInDirectory) {
        findings.push({
          rule: "non-adr-file",
          severity: "error",
          file,
          line: 1,
          message: `Only ADR files matching ${config.fileNamePattern} belong in ${config.adrDirectory}.`,
          remediation: `Move this file outside ${config.adrDirectory} or rename it to match the ADR pattern.`,
        });
      }
      continue;
    }
    records.push(file);
    const record = parseAdr({ content: fileMap.get(file), config });
    checkContent({ file, record, config, exempt, findings });
    checkLength({ file, wordCount: record.wordCount, config, exempt, findings });
    const links = validateRelativeLinks({
      sourceFile: file,
      links: record.links,
      fileMap,
      allPaths,
      slugCache,
    });
    for (const link of links) findings.push({ ...link, severity: "error" });
  }
  records.sort((a, b) => a.localeCompare(b));
  checkNumbers({ records, config, retiredNumbers, exempt, findings });
  if (config.requireStaleBaselineCleanup) {
    findings.push(...staleFindings({ unused, config, sources }));
  }

  const scoped = filterFindingsForChangedFiles(findings, changedFiles, [
    REPO_CONFIG_RELATIVE_PATH,
    configFile,
  ])
    .sort(compareFindings)
    .map(({ relatedFiles, remediation, ...item }) => ({
      ...item,
      remediation: `Fix: ${remediation}`,
    }));
  return { findings: scoped, stats: { adrCount: records.length, findingCount: scoped.length } };
}
