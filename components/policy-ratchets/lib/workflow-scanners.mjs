import {
  ACTION_FILE_RE,
  isWorkflowFile,
  isWorkflowOrAction,
  normalizePath,
} from "../../literal-ban-policy/lib/repository-paths.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { countPackedFormatPlaceholders, stripYamlCommentsFromLines } from "./if-format-packing.mjs";
import {
  advanceNestedBlock,
  BLOCK_SCALAR_INDICATOR,
  BLOCK_SCALAR_INDICATOR_RE,
  blockScalarIndent,
  collectBlockScalar,
  indentOf,
  isNonCommentLine,
  parentKeyPattern,
  readScalar,
  resolveSeverity,
} from "./workflow-yaml.mjs";

export { evaluateLegacyGithubJs } from "./legacy-github-js.mjs";
export { evaluateNegatedCompoundIf, hasNegatedCompoundCondition } from "./negated-compound-if.mjs";

const RUN_KEY_RE = /^(\s*(?:-\s+)?)(["']?)run\2\s*:\s*(.*)$/su;
const SCRIPT_KEY_RE = /^(\s*(?:-\s+)?)(["']?)script\2\s*:\s*(.*)$/su;
const RUN_OR_SCRIPT_BLOCK_RE = new RegExp(
  String.raw`^(?:-\s+)?(["']?)(?:run|script)\1\s*:\s*${BLOCK_SCALAR_INDICATOR}$`,
  "u",
);
const ENV_KEY_BLOCK_RE = new RegExp(
  String.raw`^(\s+)(["']?)(\w+)\2\s*:\s*${BLOCK_SCALAR_INDICATOR}$`,
  "u",
);
const IF_LINE_RE = /^([ \t]*(?:-[ \t]+)?)(["']?)if\2[ \t]*:([^\r\n]*)$/u;
const KEY_VALUE_LINE_RE = /^([ \t]*(?:-[ \t]+)?)(["']?)([A-Za-z0-9_.-]+)\2[ \t]*:([^\r\n]*)$/u;
const SHA_PIN_COMMENT_RE = /@[0-9a-f]{40}["']?[ \t]+#[ \t]*v?[0-9][A-Za-z0-9._-]*[ \t]*$/u;
const HEREDOC_START_RE = /<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/u;
const LOGICAL_OP_RE = /&&|\|\|/gu;
const FROM_JSON_RE = /\bfromJSON\s*\(/u;
const SHELL_LINE_INDICATOR_PATTERNS = [
  /^#!\//u,
  /^set[ \t]+-[a-zA-Z]*[euo]/u,
  /^(?:function[ \t]+[a-zA-Z_]|[a-zA-Z_][a-zA-Z0-9_]*[ \t]*\(\)[ \t]*\{)/u,
  /\b(?:eval|bash[ \t]+-c|source[ \t]+<\()/u,
];
const SHELL_CONTROL_START_RE = /^(?:if|for|while|case)[ \t]+/u;
const SHELL_CONTROL_CLAUSE_RE = /;[ \t]*(?:then|do|in)\b/u;
const KEY_VALUE_DATA_LINE_RE = /^[a-z0-9_.-]+=\S/u;
const SKIPPED_EXPRESSION_KEYS = new Set([
  "run",
  "script",
  "description",
  "matrix",
  "include",
  "exclude",
]);
const SYNC_MANAGED_CALLER_WORKFLOWS = new Set([
  ".github/workflows/maintenance-check-links-online.yml",
]);
const SYNC_MANAGED_MARKER = "# SYNC-MANAGED FILE: DO NOT EDIT IN THE CONSUMING REPOSITORY.";
const ENV_KEY_RE = parentKeyPattern("env");
const INPUTS_KEY_RE = parentKeyPattern("inputs");
const WORKFLOW_CALL_KEY_RE = parentKeyPattern("workflow_call");

export function countPhysicalLines(text) {
  const body = text.replace(/\r?\n$/u, "");
  return body === "" ? 0 : body.split("\n").length;
}

function scanInlineCode({ files, keyPattern, limit, onExceed }) {
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowOrAction(normalized)) continue;
    const lines = file.content.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
      const match = keyPattern.exec(lines[i] ?? "");
      if (!match) continue;
      const scalar = readScalar({ lines, index: i, keyIndent: match[1].length, tail: match[3] });
      if (!scalar) continue;
      const actual = scalar.valueLines.length;
      if (actual > limit) onExceed({ file: normalized, line: i + 1, actual, limit });
      i = scalar.nextIndex - 1;
    }
  }
}

export function evaluateInlineRunLines(
  files,
  maxInlineRunLines = DEFAULT_RATCHETS.maxInlineRunLines,
) {
  if (maxInlineRunLines <= 0) return [];
  const findings = [];
  scanInlineCode({
    files,
    keyPattern: RUN_KEY_RE,
    limit: maxInlineRunLines,
    onExceed: (m) => {
      findings.push({
        rule: "max-inline-run-lines",
        file: m.file,
        line: m.line,
        actual: m.actual,
        limit: m.limit,
        message: `inline run block has ${String(m.actual)} non-empty lines (max ${String(m.limit)}). Fix: move the commands to a tested script file and call it. Not a fix: joining commands with ; or &&, or raising maxInlineRunLines.`,
      });
    },
  });
  return findings;
}

export function evaluateInlineScriptLines(
  files,
  maxInlineScriptLines = DEFAULT_RATCHETS.maxInlineScriptLines,
) {
  if (maxInlineScriptLines <= 0) return [];
  const findings = [];
  scanInlineCode({
    files,
    keyPattern: SCRIPT_KEY_RE,
    limit: maxInlineScriptLines,
    onExceed: (m) => {
      findings.push({
        rule: "max-inline-script-lines",
        file: m.file,
        line: m.line,
        actual: m.actual,
        limit: m.limit,
        message: `inline script block has ${String(m.actual)} non-empty lines (max ${String(m.limit)}). Fix: move the code to a tested script file and load it. Not a fix: joining statements on one line, or raising maxInlineScriptLines.`,
      });
    },
  });
  return findings;
}

function isShellScriptIndicatorLine(line) {
  if (SHELL_LINE_INDICATOR_PATTERNS.some((pattern) => pattern.test(line))) return true;
  const startMatch = SHELL_CONTROL_START_RE.exec(line);
  if (!startMatch) return false;
  const clauseMatch = SHELL_CONTROL_CLAUSE_RE.exec(line.slice(startMatch[0].length));
  return clauseMatch !== null && clauseMatch.index > 0;
}

function isExecutableEnvBlock(blockLines) {
  const nonEmpty = blockLines.filter((line) => line.length > 0);
  if (nonEmpty.length === 0) return false;
  if (nonEmpty.some((line) => isShellScriptIndicatorLine(line))) return true;
  if (nonEmpty.length > 15) {
    return !nonEmpty.every((line) => KEY_VALUE_DATA_LINE_RE.test(line));
  }
  return false;
}

function recordEnvBlockFinding({ normalized, lineNo, envKey, blockLines, severity, findings }) {
  if (!isExecutableEnvBlock(blockLines)) return;
  const nonEmptyCount = blockLines.filter((entry) => entry.length > 0).length;
  findings.push({
    rule: "ban-env-scripts",
    severity,
    file: normalized,
    line: lineNo,
    actual: nonEmptyCount,
    limit: 0,
    name: envKey,
    message: `env.${envKey} embeds an executable script (${String(nonEmptyCount)} lines). Fix: move it to a tested script file or action and call that. Not a fix: renaming the variable, or splitting the script across variables.`,
  });
}

function scanFileEnvScripts(normalized, lines, severity, findings) {
  let inEnvIndent = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!isNonCommentLine(trimmed)) continue;
    const indent = indentOf(line);
    if (inEnvIndent >= 0 && indent <= inEnvIndent) inEnvIndent = -1;
    if (ENV_KEY_RE.test(trimmed)) {
      inEnvIndent = indent;
      continue;
    }
    const match = inEnvIndent >= 0 ? ENV_KEY_BLOCK_RE.exec(line) : null;
    if (!match) continue;
    const { blockLines, nextIndex } = collectBlockScalar(lines, i + 1, match[1]?.length ?? 0);
    recordEnvBlockFinding({
      normalized,
      lineNo: i + 1,
      envKey: match[3] ?? "ENV",
      blockLines,
      severity,
      findings,
    });
    i = nextIndex - 1;
  }
}

export function evaluateEnvScripts(files, mode = DEFAULT_RATCHETS.banEnvScripts) {
  if (mode === "off") return [];
  const severity = resolveSeverity(mode);
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowOrAction(normalized)) continue;
    scanFileEnvScripts(normalized, file.content.split(/\r?\n/u), severity, findings);
  }
  return findings;
}

function extractDelimitedBlocks(text, openToken, closeToken) {
  const results = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf(openToken, cursor);
    if (start < 0) break;
    const end = text.indexOf(closeToken, start + openToken.length);
    if (end < 0) break;
    results.push(text.slice(start + openToken.length, end));
    cursor = end + closeToken.length;
  }
  return results;
}

function recordExpressionFindings({
  normalized,
  lineNumber,
  keyLabel,
  expression,
  maxIfOperators,
  findings,
}) {
  const opCount = expression.match(LOGICAL_OP_RE)?.length ?? 0;
  if (opCount > maxIfOperators) {
    findings.push({
      rule: "max-if-operators",
      severity: "error",
      file: normalized,
      line: lineNumber,
      actual: opCount,
      limit: maxIfOperators,
      expression,
      name: keyLabel,
      message: `${keyLabel}: expression has ${String(opCount)} logical operators (max ${String(maxIfOperators)}). Fix: simplify it, or decide in a script step or gate job and read its one output here. Not a fix: hiding conditions in format() or contains(), or raising maxIfOperators.`,
    });
  }
  if (FROM_JSON_RE.test(expression)) {
    findings.push({
      rule: "ban-if-fromjson",
      severity: "error",
      file: normalized,
      line: lineNumber,
      actual: 1,
      limit: 0,
      name: keyLabel,
      message: `${keyLabel}: expression uses fromJSON(...). Fix: parse the value in a script step or gate job and read a plain output here. Not a fix: searching the raw JSON text with contains().`,
    });
  }
}

function collectExpressionValue(lines, index, keyIndent, tail) {
  const isBlockScalar = BLOCK_SCALAR_INDICATOR_RE.test(tail);
  const collected = collectBlockScalar(lines, index + 1, keyIndent);
  if (isBlockScalar) {
    return { value: collected.blockLines.join(" "), nextIndex: collected.nextIndex };
  }
  if (collected.blockLines.length > 0) {
    return {
      value: `${tail} ${collected.blockLines.join(" ")}`.trim(),
      nextIndex: collected.nextIndex,
    };
  }
  return { value: tail, nextIndex: index + 1 };
}

function scanKvExpressionLine({ normalized, lines, index, kvMatch, maxIfOperators, findings }) {
  const keyIndent = kvMatch[1]?.length ?? 0;
  const keyName = kvMatch[3] ?? "";
  const tail = (kvMatch[4] ?? "").trim();
  const isBlockScalar = BLOCK_SCALAR_INDICATOR_RE.test(tail);
  if (SKIPPED_EXPRESSION_KEYS.has(keyName)) {
    return isBlockScalar ? collectBlockScalar(lines, index + 1, keyIndent).nextIndex - 1 : index;
  }
  if (!isBlockScalar && !tail.includes("${{")) return index;
  const { value, nextIndex } = collectExpressionValue(lines, index, keyIndent, tail);
  for (const inner of extractDelimitedBlocks(value, "${{", "}}")) {
    recordExpressionFindings({
      normalized,
      lineNumber: index + 1,
      keyLabel: keyName,
      expression: inner,
      maxIfOperators,
      findings,
    });
  }
  return nextIndex - 1;
}

function scanIfDirectiveLine({ normalized, lines, index, ifMatch, maxIfOperators, findings }) {
  const { value, nextIndex } = collectExpressionValue(
    lines,
    index,
    ifMatch[1]?.length ?? 0,
    (ifMatch[3] ?? "").trim(),
  );
  recordExpressionFindings({
    normalized,
    lineNumber: index + 1,
    keyLabel: "if",
    expression: value,
    maxIfOperators,
    findings,
  });
  return nextIndex - 1;
}

function scanWorkflowIfLines(normalized, lines, maxIfOperators, findings) {
  let matrixIndent = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!isNonCommentLine(trimmed)) continue;
    const indent = indentOf(line);
    if (matrixIndent >= 0 && indent <= matrixIndent) matrixIndent = -1;
    const ifMatch = IF_LINE_RE.exec(line);
    if (ifMatch) {
      i = scanIfDirectiveLine({ normalized, lines, index: i, ifMatch, maxIfOperators, findings });
      continue;
    }
    const kvMatch = KEY_VALUE_LINE_RE.exec(line);
    if (!kvMatch) continue;
    if (kvMatch[3] === "matrix") {
      matrixIndent = indent;
    } else if (matrixIndent < 0) {
      i = scanKvExpressionLine({ normalized, lines, index: i, kvMatch, maxIfOperators, findings });
    }
  }
}

export function evaluateWorkflowIfComplexity(
  files,
  maxIfOperators = DEFAULT_RATCHETS.maxIfOperators,
) {
  if (maxIfOperators <= 0) return [];
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowOrAction(normalized)) continue;
    scanWorkflowIfLines(normalized, file.content.split(/\r?\n/u), maxIfOperators, findings);
  }
  return findings;
}

function collectIfExpressionValue(lines, index, keyIndent, tail) {
  const isBlockScalar = BLOCK_SCALAR_INDICATOR_RE.test(tail);
  const collected = collectBlockScalar(lines, index + 1, keyIndent);
  if (isBlockScalar) {
    return { value: collected.blockLines.join(" "), nextIndex: collected.nextIndex };
  }
  const rawLines = tail.length > 0 ? [tail, ...collected.blockLines] : collected.blockLines;
  const nextIndex = collected.blockLines.length > 0 ? collected.nextIndex : index + 1;
  return { value: stripYamlCommentsFromLines(rawLines).join(" ").trim(), nextIndex };
}

function scanIfFormatPackingDirective({ normalized, lines, index, ifMatch, severity, findings }) {
  const { value, nextIndex } = collectIfExpressionValue(
    lines,
    index,
    ifMatch[1]?.length ?? 0,
    (ifMatch[3] ?? "").trim(),
  );
  const packed = countPackedFormatPlaceholders(value);
  if (packed >= 2) {
    findings.push({
      rule: "ban-if-format-packing",
      severity,
      file: normalized,
      line: index + 1,
      actual: packed,
      limit: 1,
      name: "if",
      message:
        "if: expression packs multiple conditions into format(...). Fix: decide in a script step or gate job and read its one output here. Not a fix: packing the conditions with contains() or join().",
    });
  }
  return nextIndex - 1;
}

function scanFileIfFormatPacking(normalized, lines, severity, findings) {
  let blockIndent = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (!isNonCommentLine(line.trim())) continue;
    const indent = indentOf(line);
    if (blockIndent >= 0 && indent > blockIndent) continue;
    blockIndent = -1;
    const ifMatch = IF_LINE_RE.exec(line);
    if (ifMatch) {
      i = scanIfFormatPackingDirective({
        normalized,
        lines,
        index: i,
        ifMatch,
        severity,
        findings,
      });
      continue;
    }
    blockIndent = blockScalarIndent(line) ?? -1;
  }
}

export function evaluateIfFormatPacking(files, mode = DEFAULT_RATCHETS.banIfFormatPacking) {
  if (!mode || mode === "off") return [];
  const severity = resolveSeverity(mode);
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowOrAction(normalized)) continue;
    scanFileIfFormatPacking(normalized, file.content.split(/\r?\n/u), severity, findings);
  }
  return findings;
}

function countChildKeysAtIndent(lines, startIndex, parentIndent) {
  let childIndent = -1;
  let count = 0;
  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const indent = indentOf(line);
    if (indent <= parentIndent) break;
    if (childIndent < 0) childIndent = indent;
    if (indent === childIndent && /^(["']?)[A-Za-z0-9_-]+\1\s*:/u.test(trimmed)) count += 1;
  }
  return count;
}

function makeWorkflowInputFinding(file, line, count, limit) {
  return {
    rule: "max-workflow-inputs",
    severity: "error",
    file,
    line,
    actual: count,
    limit,
    name: "workflow_call.inputs",
    message: `workflow_call declares ${String(count)} inputs (max ${String(limit)}). Fix: move fixed settings to automation.json, or group related inputs into one options-json input. Not a fix: raising maxWorkflowInputs, or a maxWorkflowInputsByFile entry.`,
  };
}

function isWorkflowCallKey(indent, trimmed) {
  return indent > 0 && WORKFLOW_CALL_KEY_RE.test(trimmed);
}

function scanWorkflowCallInputs(file, lines, limit) {
  let inCallIndent = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!isNonCommentLine(trimmed)) continue;
    const indent = indentOf(line);
    if (inCallIndent >= 0 && indent <= inCallIndent) inCallIndent = -1;
    if (isWorkflowCallKey(indent, trimmed)) {
      inCallIndent = indent;
    } else if (inCallIndent >= 0 && INPUTS_KEY_RE.test(trimmed)) {
      const count = countChildKeysAtIndent(lines, i + 1, indent);
      return count > limit ? makeWorkflowInputFinding(file, i + 1, count, limit) : null;
    }
  }
  return null;
}

function scanActionInputs(file, lines, limit) {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (indentOf(line) !== 0 || !INPUTS_KEY_RE.test(line.trim())) continue;
    const count = countChildKeysAtIndent(lines, i + 1, 0);
    if (count <= limit) return null;
    return {
      rule: "max-action-inputs",
      severity: "error",
      file,
      line: i + 1,
      actual: count,
      limit,
      name: "action.inputs",
      message: `Composite action declares ${String(count)} inputs (max ${String(limit)}). Fix: move fixed settings to automation.json, or group related inputs into one payload-file input. Not a fix: raising maxActionInputs.`,
    };
  }
  return null;
}

function scanFileInputs(file, limits, findings) {
  const normalized = normalizePath(file.path);
  const lines = file.content.split(/\r?\n/u);
  const workflowLimit = limits.maxWorkflowInputsByFile[normalized] ?? limits.maxWorkflowInputs;
  if (workflowLimit > 0 && isWorkflowFile(normalized)) {
    const hit = scanWorkflowCallInputs(normalized, lines, workflowLimit);
    if (hit) findings.push(hit);
  }
  if (limits.maxActionInputs > 0 && ACTION_FILE_RE.test(normalized)) {
    const hit = scanActionInputs(normalized, lines, limits.maxActionInputs);
    if (hit) findings.push(hit);
  }
}

export function evaluateWorkflowAndActionInputs(
  files,
  maxWorkflowInputs = DEFAULT_RATCHETS.maxWorkflowInputs,
  maxActionInputs = DEFAULT_RATCHETS.maxActionInputs,
  maxWorkflowInputsByFile = DEFAULT_RATCHETS.maxWorkflowInputsByFile,
) {
  const hasPerFile = Object.keys(maxWorkflowInputsByFile).length > 0;
  if (maxWorkflowInputs <= 0 && maxActionInputs <= 0 && !hasPerFile) return [];
  const findings = [];
  const limits = { maxWorkflowInputs, maxActionInputs, maxWorkflowInputsByFile };
  for (const file of files) scanFileInputs(file, limits, findings);
  return findings;
}

function hasDisallowedInlineComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && i > 0 && /\s/u.test(line[i - 1] ?? "")) {
      return !SHA_PIN_COMMENT_RE.test(line);
    }
  }
  return false;
}

function makeCommentFinding(normalized, line, severity) {
  return {
    rule: "zero-workflow-comments",
    severity,
    file: normalized,
    line,
    actual: 1,
    limit: 0,
    message:
      "workflow and action YAML allows no comment except the version after a 40-character SHA pin. Fix: delete it and put any reason in the commit message; if it suppresses a linter, fix what the linter reports. Not a fix: moving the text into a name, description or variable.",
  };
}

function scanScriptBlockComments({
  normalized,
  lines,
  startIndex,
  blockIndent,
  severity,
  findings,
}) {
  let index = startIndex;
  let heredocDelimiter = null;
  while (index < lines.length) {
    const raw = lines[index] ?? "";
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      index += 1;
      continue;
    }
    if (indentOf(raw) <= blockIndent) break;
    if (heredocDelimiter !== null) {
      if (trimmed === heredocDelimiter) heredocDelimiter = null;
      index += 1;
      continue;
    }
    if (trimmed.startsWith("#")) {
      findings.push(makeCommentFinding(normalized, index + 1, severity));
      index += 1;
      continue;
    }
    const heredocMatch = HEREDOC_START_RE.exec(trimmed);
    if (heredocMatch?.[1]) heredocDelimiter = heredocMatch[1];
    index += 1;
  }
  return index;
}

function isSyncManagedCaller(normalized, lines) {
  return (
    SYNC_MANAGED_CALLER_WORKFLOWS.has(normalized) &&
    lines.slice(0, 5).some((line) => line.trim() === SYNC_MANAGED_MARKER)
  );
}

function handleRunOrScriptCommentLine({ normalized, lines, index, line, severity, findings }) {
  if (hasDisallowedInlineComment(line)) {
    findings.push(makeCommentFinding(normalized, index + 1, severity));
  }
  return (
    scanScriptBlockComments({
      normalized,
      lines,
      startIndex: index + 1,
      blockIndent: blockScalarIndent(line) ?? indentOf(line),
      severity,
      findings,
    }) - 1
  );
}

function scanFileComments(normalized, lines, severity, findings) {
  if (isSyncManagedCaller(normalized, lines)) return;
  let blockIndent = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const blockState = advanceNestedBlock(line, indentOf(line), blockIndent);
    if (blockState.skip) continue;
    blockIndent = blockState.nestedBlockIndent;
    if (RUN_OR_SCRIPT_BLOCK_RE.test(trimmed)) {
      blockIndent = -1;
      i = handleRunOrScriptCommentLine({ normalized, lines, index: i, line, severity, findings });
      continue;
    }
    if (trimmed.startsWith("#") || hasDisallowedInlineComment(line)) {
      findings.push(makeCommentFinding(normalized, i + 1, severity));
    }
  }
}

export function evaluateWorkflowComments(files, mode = DEFAULT_RATCHETS.zeroWorkflowComments) {
  if (mode === "off") return [];
  const severity = resolveSeverity(mode);
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowOrAction(normalized)) continue;
    scanFileComments(normalized, file.content.split(/\r?\n/u), severity, findings);
  }
  return findings;
}

export function evaluateWorkflowLineCount(
  files,
  maxWorkflowLines = DEFAULT_RATCHETS.maxWorkflowLines,
) {
  if (maxWorkflowLines <= 0) return [];
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowFile(normalized)) continue;
    const lineCount = countPhysicalLines(file.content);
    if (lineCount > maxWorkflowLines) {
      findings.push({
        rule: "max-workflow-lines",
        severity: "error",
        file: normalized,
        line: 1,
        actual: lineCount,
        limit: maxWorkflowLines,
        name: normalized,
        message: `workflow has ${String(lineCount)} lines (max ${String(maxWorkflowLines)}). Fix: move related jobs to a reusable workflow, or repeated steps to a composite action. Not a fix: deleting blank lines, joining lines, or raising maxWorkflowLines.`,
      });
    }
  }
  return findings;
}
