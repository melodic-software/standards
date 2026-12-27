import {
  ACTION_FILE_RE,
  isWorkflowFile,
  normalizePath,
} from "../../literal-ban-policy/lib/repository-paths.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { countPackedFormatPlaceholders } from "./if-format-packing.mjs";
import {
  advanceNestedBlock,
  BLOCK_SCALAR_INDICATOR,
  BLOCK_SCALAR_INDICATOR_RE,
  blockScalarIndent,
  collectBlockScalar,
  IF_LINE_RE,
  indentOf,
  isNonCommentLine,
  parentKeyPattern,
  readIfConditions,
  readScalar,
  resolveSeverity,
  scanWorkflowsAndActions,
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
const KEY_VALUE_LINE_RE = /^([ \t]*(?:-[ \t]+)?)(["']?)([A-Za-z0-9_.-]+)\2[ \t]*:([^\r\n]*)$/u;
const UNAPPROVED_WORKFLOW_SUPPRESSION_RE =
  /#\s*(?:zizmor\s*:\s*ignore\b|actionlint\s*[:-]|shellcheck\s+(?:[\w-]+=\S+\s+)*disable\s*=)/iu;
const WORKFLOW_SECRET_ALLOW_RE = /gitleaks\s*:\s*allow\b/iu;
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

function scanInlineCode({ files, keyPattern, limit, rule, severity = "error", describe }) {
  if (limit <= 0) return [];
  return scanWorkflowsAndActions(files, (file, lines, findings) => {
    for (let i = 0; i < lines.length; i += 1) {
      const match = keyPattern.exec(lines[i]);
      if (!match) continue;
      const scalar = readScalar({ lines, index: i, keyIndent: match[1].length, tail: match[3] });
      if (!scalar) continue;
      const actual = scalar.valueLines.length;
      if (actual > limit) {
        findings.push({
          rule,
          severity,
          file,
          line: i + 1,
          actual,
          limit,
          message: describe(actual),
        });
      }
      i = scalar.nextIndex - 1;
    }
  });
}

export function evaluateInlineRunLines(files, limit = DEFAULT_RATCHETS.maxInlineRunLines) {
  return scanInlineCode({
    files,
    keyPattern: RUN_KEY_RE,
    limit,
    rule: "max-inline-run-lines",
    severity: "warning",
    describe: (actual) =>
      `inline run block has ${String(actual)} non-empty lines (max ${String(limit)}). Fix: move the commands to a tested script file and call it. Not a fix: joining commands with ; or &&, or raising maxInlineRunLines.`,
  });
}

export function evaluateInlineScriptLines(files, limit = DEFAULT_RATCHETS.maxInlineScriptLines) {
  return scanInlineCode({
    files,
    keyPattern: SCRIPT_KEY_RE,
    limit,
    rule: "max-inline-script-lines",
    describe: (actual) =>
      `inline script block has ${String(actual)} non-empty lines (max ${String(limit)}). Fix: move the code to a tested script file and load it. Not a fix: joining statements on one line, or raising maxInlineScriptLines.`,
  });
}

function isShellScriptIndicatorLine(line) {
  if (SHELL_LINE_INDICATOR_PATTERNS.some((pattern) => pattern.test(line))) return true;
  const startMatch = SHELL_CONTROL_START_RE.exec(line);
  if (!startMatch) return false;
  const clauseMatch = SHELL_CONTROL_CLAUSE_RE.exec(line.slice(startMatch[0].length));
  return clauseMatch !== null && clauseMatch.index > 0;
}

function isExecutableEnvBlock(blockLines) {
  if (blockLines.some(isShellScriptIndicatorLine)) return true;
  return blockLines.length > 15 && !blockLines.every((line) => KEY_VALUE_DATA_LINE_RE.test(line));
}

function recordEnvBlockFinding({ normalized, lineNo, envKey, blockLines, severity, findings }) {
  if (!isExecutableEnvBlock(blockLines)) return;
  const actual = blockLines.length;
  findings.push({
    rule: "ban-env-scripts",
    severity,
    file: normalized,
    line: lineNo,
    actual,
    limit: 0,
    name: envKey,
    message: `env.${envKey} embeds an executable script (${String(actual)} lines). Fix: move it to a tested script file or action and call that. Not a fix: renaming the variable, or splitting the script across variables.`,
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
    const { blockLines, nextIndex } = collectBlockScalar(lines, i + 1, match[1].length);
    recordEnvBlockFinding({
      normalized,
      lineNo: i + 1,
      envKey: match[3],
      blockLines: blockLines.filter((entry) => entry !== ""),
      severity,
      findings,
    });
    i = nextIndex - 1;
  }
}

export function evaluateEnvScripts(files, mode = DEFAULT_RATCHETS.banEnvScripts) {
  if (mode === "off") return [];
  const severity = resolveSeverity(mode);
  return scanWorkflowsAndActions(files, (normalized, lines, findings) =>
    scanFileEnvScripts(normalized, lines, severity, findings),
  );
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

function recordMaxIfOperatorsFinding({
  normalized,
  lineNumber,
  expression,
  maxIfOperators,
  findings,
}) {
  const opCount = expression.match(LOGICAL_OP_RE)?.length ?? 0;
  if (opCount <= maxIfOperators) return;
  findings.push({
    rule: "max-if-operators",
    severity: "error",
    file: normalized,
    line: lineNumber,
    actual: opCount,
    limit: maxIfOperators,
    expression,
    name: "if",
    message: `if: expression has ${String(opCount)} logical operators (max ${String(maxIfOperators)}). Fix: simplify it, or decide in a script step and read its one output here. Not a fix: hiding conditions in format() or contains(), or raising maxIfOperators.`,
  });
}

function recordFromJsonFinding({ normalized, lineNumber, keyLabel, expression, findings }) {
  if (!FROM_JSON_RE.test(expression)) return;
  findings.push({
    rule: "ban-if-fromjson",
    severity: "error",
    file: normalized,
    line: lineNumber,
    actual: 1,
    limit: 0,
    name: keyLabel,
    message: `${keyLabel}: expression uses fromJSON(...). Fix: parse the value in a script step and read a plain output here. Not a fix: searching the raw JSON text with contains().`,
  });
}

function collectExpressionValue(lines, index, keyIndent, tail) {
  const { blockLines, nextIndex } = collectBlockScalar(lines, index + 1, keyIndent);
  const value = BLOCK_SCALAR_INDICATOR_RE.test(tail)
    ? blockLines.join(" ")
    : [tail, ...blockLines].join(" ").trim();
  return { value, nextIndex };
}

function scanKvExpressionLine({ normalized, lines, index, kvMatch, findings }) {
  const keyIndent = kvMatch[1].length;
  const keyName = kvMatch[3];
  const tail = kvMatch[4].trim();
  const isBlockScalar = BLOCK_SCALAR_INDICATOR_RE.test(tail);
  if (SKIPPED_EXPRESSION_KEYS.has(keyName)) {
    return isBlockScalar ? collectBlockScalar(lines, index + 1, keyIndent).nextIndex - 1 : index;
  }
  if (!isBlockScalar && !tail.includes("${{")) return index;
  const { value, nextIndex } = collectExpressionValue(lines, index, keyIndent, tail);
  for (const inner of extractDelimitedBlocks(value, "${{", "}}")) {
    recordFromJsonFinding({
      normalized,
      lineNumber: index + 1,
      keyLabel: keyName,
      expression: inner,
      findings,
    });
  }
  return nextIndex - 1;
}

function scanIfDirectiveLine({ normalized, lines, index, ifMatch, maxIfOperators, findings }) {
  const { value, nextIndex } = collectExpressionValue(
    lines,
    index,
    ifMatch[1].length,
    ifMatch[3].trim(),
  );
  recordMaxIfOperatorsFinding({
    normalized,
    lineNumber: index + 1,
    expression: value,
    maxIfOperators,
    findings,
  });
  recordFromJsonFinding({
    normalized,
    lineNumber: index + 1,
    keyLabel: "if",
    expression: value,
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
      i = scanKvExpressionLine({ normalized, lines, index: i, kvMatch, findings });
    }
  }
}

export function evaluateWorkflowIfComplexity(
  files,
  maxIfOperators = DEFAULT_RATCHETS.maxIfOperators,
) {
  if (maxIfOperators <= 0) return [];
  return scanWorkflowsAndActions(files, (normalized, lines, findings) =>
    scanWorkflowIfLines(normalized, lines, maxIfOperators, findings),
  );
}

function scanFileIfFormatPacking(normalized, lines, severity, findings) {
  for (const { value, line } of readIfConditions(lines)) {
    const packed = countPackedFormatPlaceholders(value);
    if (packed < 2) continue;
    findings.push({
      rule: "ban-if-format-packing",
      severity,
      file: normalized,
      line,
      actual: packed,
      limit: 1,
      name: "if",
      message:
        "if: expression packs multiple conditions into format(...). Fix: decide in a script step and read its one output here. Not a fix: packing the conditions with contains() or join().",
    });
  }
}

export function evaluateIfFormatPacking(files, mode = DEFAULT_RATCHETS.banIfFormatPacking) {
  if (!mode || mode === "off") return [];
  const severity = resolveSeverity(mode);
  return scanWorkflowsAndActions(files, (normalized, lines, findings) =>
    scanFileIfFormatPacking(normalized, lines, severity, findings),
  );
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
    severity: "warning",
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
      severity: "warning",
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

function scanFileInputs(file, limits) {
  const normalized = normalizePath(file.path);
  const isWorkflow = isWorkflowFile(normalized);
  if (!isWorkflow && !ACTION_FILE_RE.test(normalized)) return null;
  const limit = isWorkflow
    ? (limits.maxWorkflowInputsByFile[normalized] ?? limits.maxWorkflowInputs)
    : limits.maxActionInputs;
  if (limit <= 0) return null;
  const scan = isWorkflow ? scanWorkflowCallInputs : scanActionInputs;
  return scan(normalized, file.content.split(/\r?\n/u), limit);
}

export function evaluateWorkflowAndActionInputs(
  files,
  maxWorkflowInputs = DEFAULT_RATCHETS.maxWorkflowInputs,
  maxActionInputs = DEFAULT_RATCHETS.maxActionInputs,
  maxWorkflowInputsByFile = DEFAULT_RATCHETS.maxWorkflowInputsByFile,
) {
  const hasPerFile = Object.keys(maxWorkflowInputsByFile).length > 0;
  if (maxWorkflowInputs <= 0 && maxActionInputs <= 0 && !hasPerFile) return [];
  const limits = { maxWorkflowInputs, maxActionInputs, maxWorkflowInputsByFile };
  return files.map((file) => scanFileInputs(file, limits)).filter(Boolean);
}

function hasDisallowedInlineComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && i > 0 && /\s/u.test(line[i - 1] ?? "")) {
      return UNAPPROVED_WORKFLOW_SUPPRESSION_RE.test(line.slice(i));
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
      "workflow and action YAML forbids inline linter-suppression comments (zizmor, actionlint, shellcheck disable, or secret-scanner allow directives). Fix: fix what the linter reports instead of suppressing it inline. Not a fix: moving the suppression to another comment or line.",
  };
}

function inspectScriptLine({ normalized, raw, trimmed, lineNumber, severity, findings }) {
  if (WORKFLOW_SECRET_ALLOW_RE.test(raw)) {
    findings.push(makeCommentFinding(normalized, lineNumber, severity));
    return trimmed.startsWith("#") ? null : (HEREDOC_START_RE.exec(trimmed)?.[1] ?? null);
  }
  if (!trimmed.startsWith("#")) {
    return HEREDOC_START_RE.exec(trimmed)?.[1] ?? null;
  }
  if (UNAPPROVED_WORKFLOW_SUPPRESSION_RE.test(trimmed)) {
    findings.push(makeCommentFinding(normalized, lineNumber, severity));
  }
  return null;
}

function scanScriptBlockComments({
  normalized,
  lines,
  startIndex,
  blockIndent,
  severity,
  findings,
}) {
  let heredocDelimiter = null;
  for (let index = startIndex; index < lines.length; index += 1) {
    const raw = lines[index];
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    if (indentOf(raw) <= blockIndent) return index;
    if (heredocDelimiter !== null) {
      if (WORKFLOW_SECRET_ALLOW_RE.test(raw)) {
        findings.push(makeCommentFinding(normalized, index + 1, severity));
      }
      if (trimmed === heredocDelimiter) heredocDelimiter = null;
      continue;
    }
    heredocDelimiter = inspectScriptLine({
      normalized,
      raw,
      trimmed,
      lineNumber: index + 1,
      severity,
      findings,
    });
  }
  return lines.length;
}

function isSyncManagedCaller(normalized, lines) {
  return (
    SYNC_MANAGED_CALLER_WORKFLOWS.has(normalized) &&
    lines.slice(0, 5).some((line) => line.trim() === SYNC_MANAGED_MARKER)
  );
}

function handleRunOrScriptCommentLine({ normalized, lines, index, line, severity, findings }) {
  if (WORKFLOW_SECRET_ALLOW_RE.test(line) || hasDisallowedInlineComment(line)) {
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

function hasUnapprovedWorkflowLineSuppression(line, trimmed) {
  return (
    WORKFLOW_SECRET_ALLOW_RE.test(line) ||
    (trimmed.startsWith("#") && UNAPPROVED_WORKFLOW_SUPPRESSION_RE.test(trimmed)) ||
    hasDisallowedInlineComment(line)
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
    if (blockState.skip) {
      if (WORKFLOW_SECRET_ALLOW_RE.test(line)) {
        findings.push(makeCommentFinding(normalized, i + 1, severity));
      }
      continue;
    }
    blockIndent = blockState.nestedBlockIndent;
    if (RUN_OR_SCRIPT_BLOCK_RE.test(trimmed)) {
      blockIndent = -1;
      i = handleRunOrScriptCommentLine({ normalized, lines, index: i, line, severity, findings });
      continue;
    }
    if (hasUnapprovedWorkflowLineSuppression(line, trimmed)) {
      findings.push(makeCommentFinding(normalized, i + 1, severity));
    }
  }
}

export function evaluateWorkflowComments(files, mode = DEFAULT_RATCHETS.zeroWorkflowComments) {
  if (mode === "off") return [];
  const severity = resolveSeverity(mode);
  return scanWorkflowsAndActions(files, (normalized, lines, findings) =>
    scanFileComments(normalized, lines, severity, findings),
  );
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
