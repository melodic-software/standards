import { posix } from "node:path";

import {
  BINARY_EXTENSIONS,
  CODEPOINT_RULES,
  decodeBuffer,
  hasUtf16Bom,
  isKnownTextPath,
  isValidUtf8,
  scanText,
} from "../../bidi-unicode/check-bidi-unicode.mjs";
import { normalizePath, SKIPPED_PATH_RE } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { evaluateCantFailTests } from "./cant-fail-scanners.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import {
  countPhysicalLines,
  evaluateInlineRunLines,
  evaluateInlineScriptLines,
} from "./workflow-scanners.mjs";
import { resolveSeverity } from "./workflow-yaml.mjs";

export {
  CODEPOINT_RULES,
  DEFAULT_RATCHETS,
  evaluateCantFailTests,
  evaluateInlineRunLines,
  evaluateInlineScriptLines,
  isKnownTextPath,
};

const BYTES_PER_KB = 1024;
const BUDGET_REMEDY =
  "Fix: move detail to a file that is read on demand and link to it in one line. Not a fix: cutting rules, terse shorthand, or raising the budget.";
const MUTANT_REMEDY =
  "Fix: add an assertion that fails when the code is changed this way. Not a fix: a test that runs the line without checking its result.";
const DEEP_PARENT_TRAVERSAL_RE = /(?:\.\.[\\/]){3,}/gu;
const SOURCE_OR_CONFIG_EXT_RE = /\.(?:[cm]?js|[cm]?ts|py|go|sh|bash|ps1|ya?ml|json)$/u;
const SKIP_SCAN_FILE_RE =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|packages\.lock\.json)$/u;
const CI_PROMPT_RE = /^\.github\/prompts\/[^/]+\.md$/u;
const CAPABILITY_SPOKE_RE = /^packages\/automation-core\/src\/capabilities\/[^/]+\/README\.md$/u;
const CAPABILITY_DOC_RE = /^packages\/automation-core\/src\/capabilities\/[^/]+\/[^/]+\.md$/u;

export function isBinaryPath(filePath) {
  return BINARY_EXTENSIONS.has(posix.extname(normalizePath(filePath)).toLowerCase());
}

function isSkippedAsBinary(normalized, gitBinaryPaths) {
  return (
    isBinaryPath(normalized) ||
    (!isKnownTextPath(normalized) && Boolean(gitBinaryPaths?.has(normalized)))
  );
}

export function decodeBidiCandidateBytes(bytes) {
  return decodeBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

function globToRegExp(glob) {
  const pattern = glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/gu, (token) => {
    if (token === "**/") return "(?:.*/)?";
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    return `\\${token}`;
  });
  return new RegExp(`^${pattern}$`, "u");
}

function isInstructionFile(normalizedPath) {
  return (
    normalizedPath === "AGENTS.md" ||
    normalizedPath === "CLAUDE.md" ||
    normalizedPath.endsWith("/AGENTS.md")
  );
}

function budgetCategoryOf(normalizedPath) {
  if (isInstructionFile(normalizedPath)) return "AGENTS.md";
  if (CAPABILITY_SPOKE_RE.test(normalizedPath)) return "spokes";
  if (CI_PROMPT_RE.test(normalizedPath) || CAPABILITY_DOC_RE.test(normalizedPath)) return "prompts";
  return normalizedPath;
}

function resolveLimitKb(normalizedPath, budgetsKb) {
  const hasOwnLimit = isInstructionFile(normalizedPath) && budgetsKb[normalizedPath] !== undefined;
  return budgetsKb[hasOwnLimit ? normalizedPath : budgetCategoryOf(normalizedPath)];
}

function resolveSharedBudget(category, normalizedPath, contextBudgets, budgetsKb) {
  if (category === normalizedPath) return contextBudgets[category];
  const shared = contextBudgets[category];
  const hasOwnKbLimit = budgetsKb[normalizedPath] !== undefined;
  return shared && hasOwnKbLimit ? { maxLines: shared.maxLines } : shared;
}

function resolveExactBudget(normalizedPath, contextBudgets, budgetsKb) {
  if (!contextBudgets || typeof contextBudgets !== "object") return null;
  const own = contextBudgets[normalizedPath];
  const category = budgetCategoryOf(normalizedPath);
  const shared = resolveSharedBudget(category, normalizedPath, contextBudgets, budgetsKb);
  return own ? { ...shared, ...own } : shared;
}

function evaluateExactBudget(normalized, content, actualBytes, budget, lineSeverity = "error") {
  const hits = [];
  const { maxBytes, maxLines } = budget;
  if (typeof maxBytes === "number" && maxBytes >= 1 && actualBytes > maxBytes) {
    hits.push(
      Object.freeze({
        rule: "context-budget",
        severity: "error",
        file: normalized,
        actualBytes,
        maxBytes,
        message: `${normalized} budget exceeded: ${String(actualBytes)} bytes > ${String(maxBytes)} bytes. ${BUDGET_REMEDY}`,
      }),
    );
  }
  if (typeof maxLines === "number" && maxLines >= 1) {
    const actualLines = countPhysicalLines(content);
    if (actualLines > maxLines) {
      hits.push(
        Object.freeze({
          rule: "context-budget",
          severity: lineSeverity,
          file: normalized,
          actualBytes,
          actualLines,
          maxLines,
          message: `${normalized} line budget exceeded: ${String(actualLines)} lines > ${String(maxLines)} lines. ${BUDGET_REMEDY}`,
        }),
      );
    }
  }
  return hits;
}

export function evaluateContextBudgets(
  files,
  budgetsKb = DEFAULT_RATCHETS.contextBudgetsKb,
  contextBudgets = DEFAULT_RATCHETS.contextBudgets,
) {
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    const actualBytes = Buffer.byteLength(file.content, "utf8");
    const exact = resolveExactBudget(normalized, contextBudgets, budgetsKb);
    if (exact) {
      const hasOwnLineBudget = typeof contextBudgets?.[normalized]?.maxLines === "number";
      const lineSeverity = hasOwnLineBudget || isInstructionFile(normalized) ? "error" : "warning";
      findings.push(
        ...evaluateExactBudget(normalized, file.content, actualBytes, exact, lineSeverity),
      );
      if (typeof exact.maxBytes === "number") continue;
    }
    const limitKb = resolveLimitKb(normalized, budgetsKb);
    if (typeof limitKb !== "number" || limitKb < 1) continue;
    const maxBytes = limitKb * BYTES_PER_KB;
    if (actualBytes > maxBytes) {
      findings.push(
        Object.freeze({
          rule: "context-budget",
          severity: "warning",
          file: normalized,
          actualBytes,
          maxBytes,
          message: `${normalized} budget exceeded: ${String(actualBytes)} bytes > ${String(maxBytes)} bytes (${String(limitKb)} KB). ${BUDGET_REMEDY}`,
        }),
      );
    }
  }
  return Object.freeze(findings);
}

function scanTextForBidiUnicode(text, filePath, severity = "error") {
  const normalized = normalizePath(filePath);
  const findings = scanText(text, normalized).map((hit) =>
    Object.freeze({
      rule: "bidi-unicode",
      severity,
      file: normalized,
      line: hit.line,
      column: hit.column,
      codePoint: hit.codePoint,
      category: hit.category,
      message: `${hit.category} (${hit.codePoint}) detected at line ${String(hit.line)}, column ${String(hit.column)}. Fix: delete the character, or write it as an escape sequence if the code needs it. Not a fix: a bidiUnicodeExclude entry.`,
    }),
  );
  return Object.freeze(findings);
}

const MARK_BINARY = "; if it is binary, mark it binary in .gitattributes on the base branch first";
const NOT_AN_EXCLUDE = "Not a fix: a bidiUnicodeExclude entry.";

function describeNulByte(bytes, at, isKnownText) {
  const linesBefore = decodeBidiCandidateBytes(bytes.subarray(0, at)).split("\n");
  const line = linesBefore.length;
  return {
    line,
    column: [...linesBefore.at(-1)].length + 1,
    codePoint: "U+0000",
    category: "nul-byte",
    message: `file contains NUL bytes, the first at line ${String(line)}. Fix: delete them, or save UTF-16 text as UTF-8${isKnownText ? "" : MARK_BINARY}. ${NOT_AN_EXCLUDE}`,
  };
}

function describeNotText(bytes, normalized) {
  const isKnownText = isKnownTextPath(normalized);
  const nulAt = bytes.indexOf(0);
  if (nulAt >= 0) return describeNulByte(bytes, nulAt, isKnownText);
  if (isKnownText || hasUtf16Bom(bytes) || isValidUtf8(bytes)) return null;
  return {
    line: 1,
    column: 1,
    codePoint: "non-UTF-8",
    category: "unclassified-non-utf8",
    message: `file is neither valid UTF-8 nor marked binary. Fix: save it as UTF-8${MARK_BINARY}. ${NOT_AN_EXCLUDE}`,
  };
}

export function scanBytesForBidiUnicode(bytes, filePath, severity = "error", gitBinaryPaths) {
  const normalized = normalizePath(filePath);
  if (isSkippedAsBinary(normalized, gitBinaryPaths)) {
    return Object.freeze({ skipped: true, findings: Object.freeze([]) });
  }
  const notText = describeNotText(bytes, normalized);
  if (notText) {
    const finding = Object.freeze({ rule: "bidi-unicode", severity, file: normalized, ...notText });
    return Object.freeze({ skipped: false, findings: Object.freeze([finding]) });
  }
  const findings = scanTextForBidiUnicode(decodeBidiCandidateBytes(bytes), normalized, severity);
  return Object.freeze({ skipped: false, findings });
}

export function scanRepositoryEntriesForBidiUnicode(
  entries,
  mode = DEFAULT_RATCHETS.bidiUnicode,
  gitBinaryPaths = new Set(),
  excludePaths = DEFAULT_RATCHETS.bidiUnicodeExclude,
) {
  if (mode === "off") {
    return Object.freeze({ findings: Object.freeze([]), scannedCount: 0, skippedBinaryCount: 0 });
  }
  const severity = resolveSeverity(mode);
  const excludeMatchers = excludePaths.map(globToRegExp);
  const findings = [];
  let scannedCount = 0;
  let skippedBinaryCount = 0;

  for (const entry of entries) {
    const normalized = normalizePath(entry.path);
    if (excludeMatchers.some((re) => re.test(normalized))) continue;
    if (entry.bytes) {
      const result = scanBytesForBidiUnicode(entry.bytes, normalized, severity, gitBinaryPaths);
      if (result.skipped) {
        skippedBinaryCount += 1;
      } else {
        scannedCount += 1;
        findings.push(result.findings);
      }
      continue;
    }
    if (isSkippedAsBinary(normalized, gitBinaryPaths)) {
      skippedBinaryCount += 1;
      continue;
    }
    scannedCount += 1;
    findings.push(scanTextForBidiUnicode(entry.content ?? "", normalized, severity));
  }

  return Object.freeze({
    findings: Object.freeze(findings.flat()),
    scannedCount,
    skippedBinaryCount,
  });
}

export function evaluateBidiUnicode(
  files,
  mode = DEFAULT_RATCHETS.bidiUnicode,
  gitBinaryPaths = new Set(),
  excludePaths = DEFAULT_RATCHETS.bidiUnicodeExclude,
) {
  return scanRepositoryEntriesForBidiUnicode(files, mode, gitBinaryPaths, excludePaths).findings;
}

export function evaluateDeepParentTraversals(files, mode = DEFAULT_RATCHETS.noDeepParentTraversal) {
  if (mode === "off") return Object.freeze([]);
  const severity = resolveSeverity(mode);
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (
      SKIPPED_PATH_RE.test(normalized) ||
      SKIP_SCAN_FILE_RE.test(normalized) ||
      !SOURCE_OR_CONFIG_EXT_RE.test(normalized) ||
      file.content.search(DEEP_PARENT_TRAVERSAL_RE) < 0
    ) {
      continue;
    }
    const lines = file.content.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
      for (const match of (lines[i] ?? "").matchAll(DEEP_PARENT_TRAVERSAL_RE)) {
        const depth = Math.floor(match[0].length / 3);
        findings.push(
          Object.freeze({
            rule: "no-deep-parent-traversal",
            severity,
            file: normalized,
            line: i + 1,
            actual: depth,
            message: `cross-boundary parent traversal (${String(depth)} levels). Fix: use a package import alias, search upward for a marker file, or use a full URL. Not a fix: building the same path from pieces.`,
          }),
        );
      }
    }
  }
  return Object.freeze(findings);
}

function skippedMutationReport() {
  return Object.freeze({
    status: "skip",
    detected: 0,
    survived: 0,
    total: 0,
    scopedFiles: Object.freeze([]),
    findings: Object.freeze([]),
  });
}

function buildMutationReport({ detected, survived, total, scopedFiles, findings }) {
  if (total <= 0) return skippedMutationReport();
  return Object.freeze({
    status: findings.length === 0 ? "clean" : "reported",
    detected,
    survived,
    total,
    scopedFiles: Object.freeze([...scopedFiles]),
    findings: Object.freeze(findings),
  });
}

function formatMutantFinding(file, survivedCount, detail) {
  const mutatorPrefix = detail?.mutator ? `[${detail.mutator}] ` : "";
  const message = detail
    ? `surviving diff mutant: ${mutatorPrefix}${detail.description ?? "mutant escaped changed-file tests"}. ${MUTANT_REMEDY}`
    : `${String(survivedCount)} surviving mutant(s) in changed file. ${MUTANT_REMEDY}`;
  return Object.freeze({
    rule: "diff-surviving-mutants",
    severity: "warning",
    file,
    ...(typeof detail?.line === "number" ? { line: detail.line } : {}),
    survivedCount,
    message,
  });
}

function collectFromMutantRecords(mutants, changedSet) {
  let detected = 0;
  let survived = 0;
  let total = 0;
  const scopedFiles = new Set();
  const findings = [];
  for (const record of mutants) {
    const norm = normalizePath(record.file);
    if (changedSet !== null && !changedSet.has(norm)) continue;
    scopedFiles.add(norm);
    total += 1;
    const status = String(record.status ?? "")
      .trim()
      .toLowerCase();
    if (status === "killed" || status === "timeout") {
      detected += 1;
    } else if (status === "survived" || status === "nocoverage") {
      survived += 1;
      findings.push(formatMutantFinding(norm, 1, record));
    }
  }
  return buildMutationReport({ detected, survived, total, scopedFiles, findings });
}

function pushEntryMutantFindings(norm, entry, fileSurvived, findings) {
  if (Array.isArray(entry.survivingMutants) && entry.survivingMutants.length > 0) {
    for (const detail of entry.survivingMutants) {
      findings.push(formatMutantFinding(norm, 1, detail));
    }
    return;
  }
  if (fileSurvived > 0) findings.push(formatMutantFinding(norm, fileSurvived));
}

function evaluatePerFileMutationReport(files, changedSet) {
  const scoped = changedSet
    ? files.filter((entry) => changedSet.has(normalizePath(entry.path)))
    : files;
  let detected = 0;
  let survived = 0;
  let total = 0;
  const scopedFiles = [];
  const findings = [];
  for (const entry of scoped) {
    const norm = normalizePath(entry.path);
    const fileDetected = (entry.killed ?? 0) + (entry.timeout ?? 0);
    const fileSurvived = (entry.survived ?? 0) + (entry.noCoverage ?? 0);
    const fileTotal = fileDetected + fileSurvived;
    if (fileTotal <= 0) continue;
    scopedFiles.push(norm);
    detected += fileDetected;
    survived += fileSurvived;
    total += fileTotal;
    pushEntryMutantFindings(norm, entry, fileSurvived, findings);
  }
  return buildMutationReport({ detected, survived, total, scopedFiles, findings });
}

const BANNED_GDTOOLKIT_CONFIG_RE = /(?:^|\/)\.?gd(?:lint|format)rc$/iu;
const GDTOOLKIT_CONFIG_REMEDY =
  "Consumer gdtoolkit config file is disallowed because gdlint parses it with unsafe PyYAML yaml.Loader. Fix: delete the file and use the shared GDScript configuration. Not a fix: emptying the file, renaming it, or adding an exception.";

export function evaluateBannedGdtoolkitConfigs(files) {
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!BANNED_GDTOOLKIT_CONFIG_RE.test(normalized)) continue;
    findings.push(
      Object.freeze({
        rule: "ban-gdtoolkit-config",
        severity: "error",
        file: normalized,
        line: 1,
        message: `${normalized}: ${GDTOOLKIT_CONFIG_REMEDY}`,
      }),
    );
  }
  return Object.freeze(findings);
}

export function evaluateDiffMutationReport({ mutationReport, changedFiles } = {}) {
  if (!mutationReport) return skippedMutationReport();
  const changedSet =
    changedFiles && changedFiles.length > 0 ? new Set(changedFiles.map(normalizePath)) : null;
  if (Array.isArray(mutationReport.mutants) && mutationReport.mutants.length > 0) {
    return collectFromMutantRecords(mutationReport.mutants, changedSet);
  }
  if (Array.isArray(mutationReport.files) && mutationReport.files.length > 0) {
    return evaluatePerFileMutationReport(mutationReport.files, changedSet);
  }
  const detected = (mutationReport.killed ?? 0) + (mutationReport.timeout ?? 0);
  const survived = (mutationReport.survived ?? 0) + (mutationReport.noCoverage ?? 0);
  const total = detected + survived;
  const findings = survived > 0 ? [formatMutantFinding("mutation-report", survived)] : [];
  return buildMutationReport({ detected, survived, total, scopedFiles: [], findings });
}
