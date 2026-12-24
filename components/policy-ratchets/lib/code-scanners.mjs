import {
  BINARY_EXTENSIONS,
  CODEPOINT_RULES,
  classifyCodePoint,
  decodeBuffer,
  formatCodePoint,
  hasUtf16Bom,
  isKnownTextPath,
  isValidUtf8,
  scanText,
  TEXT_BASENAMES,
  TEXT_EXTENSIONS,
} from "../../bidi-unicode/check-bidi-unicode.mjs";
import { evaluateCantFailTests, maskJsLiterals } from "./cant-fail-scanners.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { SKIPPED_PATH_RE } from "./test-files.mjs";
import {
  countPhysicalLines,
  evaluateInlineRunLines,
  evaluateInlineScriptLines,
} from "./workflow-scanners.mjs";

export {
  BINARY_EXTENSIONS,
  CODEPOINT_RULES,
  classifyCodePoint,
  DEFAULT_RATCHETS,
  evaluateCantFailTests,
  evaluateInlineRunLines,
  evaluateInlineScriptLines,
  formatCodePoint,
  hasUtf16Bom,
  isKnownTextPath,
  isValidUtf8,
  maskJsLiterals,
  TEXT_BASENAMES,
  TEXT_EXTENSIONS,
};

export const BIDI_UNICODE_REGEX = new RegExp(
  [
    "\\u0000",
    "\\u061C",
    "\\u200B-\\u200F",
    "\\u202A-\\u202E",
    "\\u2060-\\u2064",
    "\\u2066-\\u2069",
    "\\uFE00-\\uFE0F",
    "\\uFEFF",
    "\\u{E0000}-\\u{E007F}",
    "\\u{E0100}-\\u{E01EF}",
  ]
    .join("")
    .replace(/^/u, "[")
    .concat("]"),
  "u",
);

const BYTES_PER_KB = 1024;
const BUDGET_REMEDY =
  "Fix: move detail to a file that is read on demand and link to it in one line. Not a fix: cutting rules, terse shorthand, or raising the budget.";
const MUTANT_REMEDY =
  "Fix: add an assertion that fails when the code is changed this way. Not a fix: a test that runs the line without checking its result.";
const OPEN_NEST = new Set(["(", "[", "{"]);
const CLOSE_NEST = new Set([")", "]", "}"]);
const DEEP_PARENT_TRAVERSAL_RE = /(?:\.\.[\\/]){3,}/gu;
const SOURCE_OR_CONFIG_EXT_RE = /\.(?:[cm]?js|[cm]?ts|py|go|sh|bash|ps1|ya?ml|json)$/u;
const SKIP_SCAN_FILE_RE =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|packages\.lock\.json)$/u;
const CAPABILITY_SPOKE_RE = /^packages\/automation-core\/src\/capabilities\/[^/]+\/README\.md$/u;
const CAPABILITY_DOC_RE = /^packages\/automation-core\/src\/capabilities\/[^/]+\/[^/]+\.md$/u;

function normalizePath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function fileExtensionLower(filePath) {
  const normalized = normalizePath(filePath);
  const slash = normalized.lastIndexOf("/");
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

export function isBinaryPath(filePath) {
  return BINARY_EXTENSIONS.has(fileExtensionLower(filePath));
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

function resolveBudgetTarget(normalizedPath, budgetsKb) {
  if (isInstructionFile(normalizedPath)) {
    const exact = budgetsKb[normalizedPath];
    return {
      limitKb: exact ?? budgetsKb["AGENTS.md"],
      category: exact === undefined ? "AGENTS.md" : normalizedPath,
    };
  }
  if (CAPABILITY_SPOKE_RE.test(normalizedPath)) {
    return { limitKb: budgetsKb.spokes, category: "spokes" };
  }
  if (
    /^\.github\/prompts\/[^/]+\.md$/u.test(normalizedPath) ||
    (CAPABILITY_DOC_RE.test(normalizedPath) && !normalizedPath.endsWith("/README.md"))
  ) {
    return { limitKb: budgetsKb.prompts, category: "prompts" };
  }
  if (typeof budgetsKb[normalizedPath] === "number") {
    return { limitKb: budgetsKb[normalizedPath], category: normalizedPath };
  }
  return { limitKb: undefined, category: "" };
}

function sharedInstructionBudget(normalizedPath, contextBudgets, budgetsKb) {
  if (!isInstructionFile(normalizedPath)) return undefined;
  const shared = contextBudgets["AGENTS.md"];
  const hasOwnKbLimit = normalizedPath !== "AGENTS.md" && budgetsKb[normalizedPath] !== undefined;
  return shared && hasOwnKbLimit ? { maxLines: shared.maxLines } : shared;
}

function resolveExactBudget(normalizedPath, contextBudgets, budgetsKb) {
  if (!contextBudgets || typeof contextBudgets !== "object") return null;
  const own = contextBudgets[normalizedPath];
  const shared = sharedInstructionBudget(normalizedPath, contextBudgets, budgetsKb);
  if (own) return { category: normalizedPath, rule: { ...shared, ...own } };
  return shared ? { category: "AGENTS.md", rule: shared } : null;
}

function evaluateExactBudget(normalized, content, actualBytes, exact) {
  const hits = [];
  const { maxBytes, maxLines } = exact.rule;
  if (typeof maxBytes === "number" && maxBytes >= 1 && actualBytes > maxBytes) {
    hits.push(
      Object.freeze({
        rule: "context-budget",
        severity: "error",
        file: normalized,
        actualBytes,
        maxBytes,
        message: `${exact.category} budget exceeded: ${String(actualBytes)} bytes > ${String(maxBytes)} bytes. ${BUDGET_REMEDY}`,
      }),
    );
  }
  if (typeof maxLines === "number" && maxLines >= 1) {
    const actualLines = countPhysicalLines(content);
    if (actualLines > maxLines) {
      hits.push(
        Object.freeze({
          rule: "context-budget",
          severity: "error",
          file: normalized,
          actualBytes,
          actualLines,
          maxLines,
          message: `${exact.category} line budget exceeded: ${String(actualLines)} lines > ${String(maxLines)} lines. ${BUDGET_REMEDY}`,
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
      findings.push(...evaluateExactBudget(normalized, file.content, actualBytes, exact));
      if (typeof exact.rule.maxBytes === "number") continue;
    }
    const target = resolveBudgetTarget(normalized, budgetsKb);
    if (typeof target.limitKb !== "number" || target.limitKb < 1) continue;
    const maxBytes = target.limitKb * BYTES_PER_KB;
    if (actualBytes > maxBytes) {
      findings.push(
        Object.freeze({
          rule: "context-budget",
          severity: "error",
          file: normalized,
          actualBytes,
          maxBytes,
          message: `${target.category} budget exceeded: ${String(actualBytes)} bytes > ${String(maxBytes)} bytes (${String(target.limitKb)} KB). ${BUDGET_REMEDY}`,
        }),
      );
    }
  }
  return Object.freeze(findings);
}

export function scanTextForBidiUnicode(text, filePath, severity = "error") {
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

export function scanBytesForBidiUnicode(bytes, filePath, severity = "error", gitBinaryPaths) {
  const normalized = normalizePath(filePath);
  if (isBinaryPath(normalized)) {
    return Object.freeze({ skipped: true, findings: Object.freeze([]) });
  }
  const knownText = isKnownTextPath(normalized);
  if (!knownText && gitBinaryPaths?.has(normalized)) {
    return Object.freeze({ skipped: true, findings: Object.freeze([]) });
  }
  const decoded = decodeBidiCandidateBytes(bytes);
  const findings = [...scanTextForBidiUnicode(decoded, normalized, severity)];
  if (!knownText && !hasUtf16Bom(bytes) && !isValidUtf8(bytes)) {
    findings.push(
      Object.freeze({
        rule: "bidi-unicode",
        severity,
        file: normalized,
        line: 1,
        column: 1,
        codePoint: "non-UTF-8",
        category: "unclassified-non-utf8",
        message:
          "file is neither valid UTF-8 nor marked binary. Fix: save it as UTF-8; if it is binary, mark it binary in .gitattributes on the base branch first. Not a fix: a bidiUnicodeExclude entry.",
      }),
    );
  }
  return Object.freeze({ skipped: false, findings: Object.freeze(findings) });
}

export function scanRepositoryEntriesForBidiUnicode(
  entries,
  mode = DEFAULT_RATCHETS.bidiUnicode,
  gitBinaryPaths = new Set(),
  excludePaths = DEFAULT_RATCHETS.bidiUnicodeExclude,
) {
  if (mode === "off") {
    return Object.freeze({
      findings: Object.freeze([]),
      scannedCount: 0,
      skippedBinaryCount: 0,
    });
  }
  const severity = mode === "warn" ? "warning" : "error";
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
        findings.push(...result.findings);
      }
      continue;
    }
    if (
      isBinaryPath(normalized) ||
      (!isKnownTextPath(normalized) && gitBinaryPaths?.has(normalized))
    ) {
      skippedBinaryCount += 1;
      continue;
    }
    scannedCount += 1;
    findings.push(...scanTextForBidiUnicode(entry.content ?? "", normalized, severity));
  }

  return Object.freeze({
    findings: Object.freeze(findings),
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

function stepQuotedText(text, openIndex, quote) {
  let chunk = quote;
  for (let i = openIndex + 1; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    chunk += ch;
    if (ch === "\\" && i + 1 < text.length) {
      i += 1;
      chunk += text[i] ?? "";
    } else if (ch === quote) {
      return { chunk, endIndex: i };
    }
  }
  return { chunk, endIndex: text.length - 1 };
}

function isDefaultValueAssign(trimmed, index) {
  if (trimmed[index] !== "=") return false;
  const next = trimmed[index + 1] ?? "";
  if (next === "=" || next === ">") return false;
  return !"=!<>&|+-*/%^".includes(trimmed[index - 1] ?? "");
}

function stepGenericProbeNest(ch, state) {
  if (OPEN_NEST.has(ch)) {
    state.nest += 1;
    return "continue";
  }
  if (CLOSE_NEST.has(ch)) {
    if (state.nest === 0) return "abort";
    state.nest -= 1;
    return "continue";
  }
  if (state.nest !== 0) return "continue";
  if (ch === "<") {
    state.angle += 1;
    return "continue";
  }
  if (ch === ">") {
    state.angle -= 1;
    return state.angle === 0 ? "closed" : "continue";
  }
  return "continue";
}

function skipGenericProbeToken(trimmed, index) {
  const ch = trimmed[index] ?? "";
  if (ch === "'" || ch === '"' || ch === "`") return stepQuotedText(trimmed, index, ch).endIndex;
  if (ch === "=" && trimmed[index + 1] === ">") return index + 1;
  return -1;
}

function isDefaultValueGenericOpen(trimmed, openIndex) {
  if (!/[A-Za-z0-9_$]/u.test(trimmed[openIndex - 1] ?? "")) return false;
  const state = { angle: 1, nest: 0 };
  for (let i = openIndex + 1; i < trimmed.length; i += 1) {
    const skipped = skipGenericProbeToken(trimmed, i);
    if (skipped >= 0) {
      i = skipped;
      continue;
    }
    const ch = trimmed[i] ?? "";
    if (ch === "=" || ch === ";") return false;
    const status = stepGenericProbeNest(ch, state);
    if (status === "abort") return false;
    if (status === "closed") {
      return trimmed
        .slice(i + 1)
        .trimStart()
        .startsWith("(");
    }
  }
  return false;
}

function stepZeroDepthParamChar(trimmed, i, state, parts) {
  const ch = trimmed[i] ?? "";
  if (state.angleDepth === 0 && isDefaultValueAssign(trimmed, i)) {
    state.inDefaultValue = true;
    return false;
  }
  if (ch === "<" && (!state.inDefaultValue || isDefaultValueGenericOpen(trimmed, i))) {
    state.angleDepth += 1;
    return false;
  }
  if (ch === ">" && state.angleDepth > 0) {
    state.angleDepth -= 1;
    return false;
  }
  if (ch === "," && state.angleDepth === 0) {
    if (state.current.trim() !== "") parts.push(state.current.trim());
    state.current = "";
    state.inDefaultValue = false;
    return true;
  }
  return false;
}

function stepTopLevelParamChar(trimmed, i, state, parts) {
  const ch = trimmed[i] ?? "";
  if (ch === "'" || ch === '"' || ch === "`") {
    const lit = stepQuotedText(trimmed, i, ch);
    state.current += lit.chunk;
    return lit.endIndex;
  }
  if (ch === "=" && trimmed[i + 1] === ">") {
    state.current += "=>";
    return i + 1;
  }
  if (OPEN_NEST.has(ch)) state.nestDepth += 1;
  else if (CLOSE_NEST.has(ch)) state.nestDepth = Math.max(0, state.nestDepth - 1);
  else if (state.nestDepth === 0 && stepZeroDepthParamChar(trimmed, i, state, parts)) {
    return i;
  }
  state.current += ch;
  return i;
}

function splitTopLevelParams(trimmed) {
  const parts = [];
  const state = { nestDepth: 0, angleDepth: 0, inDefaultValue: false, current: "" };
  for (let i = 0; i < trimmed.length; i += 1) {
    i = stepTopLevelParamChar(trimmed, i, state, parts);
  }
  if (state.current.trim() !== "") parts.push(state.current.trim());
  return parts;
}

function countParameters(paramText, isPython) {
  const trimmed = paramText.trim();
  if (trimmed === "") return 0;
  return splitTopLevelParams(trimmed).filter(
    (p) => p !== "/" && p !== "*" && !(isPython && /^(?:self|cls)(?:\s*[:=].*)?$/u.test(p)),
  ).length;
}

function advanceIgnoredParamSpan(line, col, state) {
  const ch = line[col] ?? "";
  const next = line[col + 1] ?? "";
  if (state.inBlockComment) {
    if (ch === "*" && next === "/") {
      state.inBlockComment = false;
      return col + 1;
    }
    return col;
  }
  if (state.quote !== "") {
    state.collected += ch;
    if (ch === "\\" && col + 1 < line.length) {
      state.collected += line[col + 1] ?? "";
      return col + 1;
    }
    if (ch === state.quote) state.quote = "";
    return col;
  }
  return -1;
}

function stepUnquotedParamChar(ch, next, isPython, state) {
  if ((isPython && ch === "#") || (!isPython && ch === "/" && next === "/")) return "line-end";
  if (!isPython && ch === "/" && next === "*") {
    state.inBlockComment = true;
    return "block";
  }
  if (ch === "'" || ch === '"' || ch === "`") state.quote = ch;
  else if (ch === "(") state.depth += 1;
  else if (ch === ")") {
    state.depth -= 1;
    if (state.depth === 0) return "done";
  }
  state.collected += ch;
  return "continue";
}

function scanParamLine(line, startCol, isPython, state) {
  for (let col = startCol; col < line.length; col += 1) {
    const skipped = advanceIgnoredParamSpan(line, col, state);
    if (skipped >= 0) {
      col = skipped;
      continue;
    }
    const status = stepUnquotedParamChar(line[col] ?? "", line[col + 1] ?? "", isPython, state);
    if (status === "done") return true;
    if (status === "line-end") return false;
    if (status === "block") col += 1;
  }
  return false;
}

function collectBalancedParamList(lines, startLineIndex, afterOpenIndex, isPython) {
  const state = { depth: 1, quote: "", inBlockComment: false, collected: "" };
  const lastLine = Math.min(lines.length - 1, startLineIndex + 40);
  for (let lineIdx = startLineIndex; lineIdx <= lastLine; lineIdx += 1) {
    if (lineIdx > startLineIndex) state.collected += "\n";
    const startCol = lineIdx === startLineIndex ? afterOpenIndex : 0;
    if (scanParamLine(lines[lineIdx] ?? "", startCol, isPython, state)) {
      return { paramText: state.collected, endLineIndex: lineIdx };
    }
  }
  return null;
}

function selectFunctionPattern(normalizedPath) {
  if (/\.(?:[cm]?js|[cm]?ts)$/u.test(normalizedPath)) {
    return {
      isPy: false,
      pattern:
        /^[ \t]*(?:export[ \t]+)?(?:default[ \t]+)?(?:async[ \t]+)?function(?:[ \t]*\*[ \t]*|[ \t]+)([A-Za-z_$][A-Za-z0-9_$]*)(?:[ \t]*<[^>{}()]*>)?[ \t]*\(/u,
    };
  }
  if (/\.py$/u.test(normalizedPath)) {
    return {
      isPy: true,
      pattern: /^[ \t]*(?:async[ \t]+)?def[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(/u,
    };
  }
  if (/\.go$/u.test(normalizedPath)) {
    return {
      isPy: false,
      pattern:
        /^[ \t]*func[ \t]+(?:\([^)]*\)[ \t]*)?([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?[ \t]*\(/u,
    };
  }
  return null;
}

function scanFileFunctionParams(file, maxParams, findings) {
  const normalized = normalizePath(file.path);
  if (SKIPPED_PATH_RE.test(normalized)) return;
  const target = selectFunctionPattern(normalized);
  if (!target) return;
  const lines = file.content.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i += 1) {
    const match = target.pattern.exec(lines[i] ?? "");
    if (!match) continue;
    const collected = collectBalancedParamList(lines, i, match[0].length, target.isPy);
    if (!collected) continue;
    const count = countParameters(collected.paramText, target.isPy);
    if (count > maxParams) {
      const fnName = match[1] ?? "anonymous";
      findings.push(
        Object.freeze({
          rule: "max-params",
          file: normalized,
          line: i + 1,
          name: fnName,
          actual: count,
          limit: maxParams,
          message: `function "${fnName}" declares ${String(count)} parameters (max ${String(maxParams)}). Fix: group parameters that travel together into one object, or split the function. Not a fix: a rest parameter, or raising maxParams.`,
        }),
      );
    }
    i = collected.endLineIndex;
  }
}

export function evaluateFunctionParams(files, maxParams = DEFAULT_RATCHETS.maxParams) {
  if (maxParams <= 0) return Object.freeze([]);
  const findings = [];
  for (const file of files) scanFileFunctionParams(file, maxParams, findings);
  return Object.freeze(findings);
}

export function evaluateDeepParentTraversals(files, mode = DEFAULT_RATCHETS.noDeepParentTraversal) {
  if (mode === "off") return Object.freeze([]);
  const severity = mode === "warn" ? "warning" : "error";
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (
      SKIPPED_PATH_RE.test(normalized) ||
      SKIP_SCAN_FILE_RE.test(normalized) ||
      !SOURCE_OR_CONFIG_EXT_RE.test(normalized)
    ) {
      continue;
    }
    const lines = file.content.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
      DEEP_PARENT_TRAVERSAL_RE.lastIndex = 0;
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
  if (total === 0) return skippedMutationReport();
  return Object.freeze({
    status: findings.length === 0 ? "clean" : "reported",
    detected,
    survived,
    total,
    scopedFiles: Object.freeze([...scopedFiles]),
    findings: Object.freeze(findings),
  });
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
  if (total === 0) return skippedMutationReport();
  return Object.freeze({
    status: findings.length === 0 ? "clean" : "reported",
    detected,
    survived,
    total,
    scopedFiles: Object.freeze(scopedFiles),
    findings: Object.freeze(findings),
  });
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
  if (total <= 0) return skippedMutationReport();
  const findings = survived > 0 ? [formatMutantFinding("mutation-report", survived)] : [];
  return Object.freeze({
    status: findings.length === 0 ? "clean" : "reported",
    detected,
    survived,
    total,
    scopedFiles: Object.freeze([]),
    findings: Object.freeze(findings),
  });
}
