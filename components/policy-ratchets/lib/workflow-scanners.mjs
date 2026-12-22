const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/u;
const ACTION_FILE_RE = /^\.github\/actions\/.+\/action\.ya?ml$/u;
const LEGACY_GITHUB_JS_RE = /^\.github\/.+\.(?:[cm]?js)$/u;
const RUN_BLOCK_RE = /^(\s*)(?:-\s+)?run:\s*[|>][+-]?\s*(?:#.*)?$/u;
const SCRIPT_BLOCK_RE = /^(\s*)(?:-\s+)?script:\s*[|>][+-]?\s*(?:#.*)?$/u;
const ENV_KEY_BLOCK_RE = /^([ \t]+)([A-Z0-9_]+)[ \t]*:[ \t]*([|>][-+]?)[ \t]*(?:#.*)?$/u;
const IF_LINE_RE = /^([ \t]*(?:-[ \t]+)?)if[ \t]*:([^\r\n]*)$/u;
const KEY_VALUE_LINE_RE = /^([ \t]*(?:-[ \t]+)?)([A-Za-z0-9_.-]+)[ \t]*:([^\r\n]*)$/u;
const USES_LINE_RE = /^(\s*)(?:-\s+)?uses\s*:\s*['"]?([^'"\s#]+)['"]?/u;
const HEX_40_RE = /^[0-9a-f]{40}$/u;
const DOCKER_DIGEST_RE = /@sha256:[0-9a-f]{64}$/iu;
const BLOCK_SCALAR_INDICATOR_RE = /^[|>](?:[1-9][-+]?|[-+]?[1-9]?)?(?:\s*(?:#.*)?)?$/u;
const VERSION_TAG_RE = /^v\d+(?:\.\d+)*$/u;
const SHA_PIN_COMMENT_RE = /@[0-9a-f]{40}[ \t]+#[ \t]*v?[0-9][A-Za-z0-9._-]*[ \t]*$/u;
const RUN_OR_SCRIPT_BLOCK_RE =
  /^(?:-\s+)?(?:run|script)\s*:\s*[|>](?:[1-9][-+]?|[-+]?[1-9]?)?(?:\s*(?:#.*)?)?$/u;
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
  ".github/workflows/pr-check-managed-files.yml",
  ".github/workflows/pr-check-managed-files-hosted.yml",
  ".github/workflows/pr-automerge-dependabot.yml",
  ".github/workflows/pr-automerge-dependabot-hosted.yml",
]);
const SYNC_MANAGED_MARKER = "# SYNC-MANAGED FILE: DO NOT EDIT IN THE CONSUMING REPOSITORY.";
const FIRST_PARTY_ORG_PREFIX = "melodic-software/";
const FIRST_PARTY_MAIN_PREFIX = "melodic-software/ci-workflows/.github/";
const PLATFORM_ACTION_OWNERS = new Set([
  "actions",
  "github",
  "anthropics",
  "dependabot",
  "microsoft",
  "azure",
  "openai",
  "google",
  "google-github-actions",
]);

function normalizePath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function isWorkflowFile(filePath) {
  return WORKFLOW_FILE_RE.test(filePath);
}

function isWorkflowOrAction(filePath) {
  return WORKFLOW_FILE_RE.test(filePath) || ACTION_FILE_RE.test(filePath);
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

function resolveSeverity(mode) {
  return mode === "warn" ? "warning" : "error";
}

function measureYamlLiteralBlock(lines, startIndex, keyIndent) {
  let blockIndent = -1;
  let nonEmptyLines = 0;
  let j = startIndex + 1;
  for (; j < lines.length; j += 1) {
    const body = lines[j] ?? "";
    if (body.trim() === "") continue;
    const indent = indentOf(body);
    if (indent <= keyIndent) break;
    if (blockIndent === -1) blockIndent = indent;
    if (indent < blockIndent) break;
    nonEmptyLines += 1;
  }
  return { nonEmptyLines, endIndex: j - 1 };
}

function scanWorkflowLiteralBlocks({ files, keyPattern, limit, onExceed }) {
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowOrAction(normalized)) continue;
    const lines = file.content.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
      const match = keyPattern.exec(lines[i] ?? "");
      if (!match) continue;
      const measured = measureYamlLiteralBlock(lines, i, (match[1] ?? "").length);
      if (measured.nonEmptyLines > limit) {
        onExceed({ file: normalized, line: i + 1, actual: measured.nonEmptyLines, limit });
      }
      i = measured.endIndex;
    }
  }
}

export function evaluateInlineRunLines(files, maxInlineRunLines = 25) {
  if (maxInlineRunLines <= 0) return [];
  const findings = [];
  scanWorkflowLiteralBlocks({
    files,
    keyPattern: RUN_BLOCK_RE,
    limit: maxInlineRunLines,
    onExceed: (m) => {
      findings.push({
        rule: "max-inline-run-lines",
        file: m.file,
        line: m.line,
        actual: m.actual,
        limit: m.limit,
        message: `inline run block has ${String(m.actual)} non-empty lines (max ${String(m.limit)})`,
      });
    },
  });
  return findings;
}

export function evaluateInlineScriptLines(files, maxInlineScriptLines = 15) {
  if (maxInlineScriptLines <= 0) return [];
  const findings = [];
  scanWorkflowLiteralBlocks({
    files,
    keyPattern: SCRIPT_BLOCK_RE,
    limit: maxInlineScriptLines,
    onExceed: (m) => {
      findings.push({
        rule: "max-inline-script-lines",
        file: m.file,
        line: m.line,
        actual: m.actual,
        limit: m.limit,
        message: `inline script block has ${String(m.actual)} non-empty lines (max ${String(m.limit)})`,
      });
    },
  });
  return findings;
}

function collectBlockScalar(lines, startIndex, parentIndent) {
  const blockLines = [];
  let index = startIndex;
  while (index < lines.length) {
    const raw = lines[index] ?? "";
    if (raw.trim().length === 0) {
      blockLines.push("");
      index += 1;
      continue;
    }
    if (indentOf(raw) <= parentIndent) break;
    blockLines.push(raw.trim());
    index += 1;
  }
  return { blockLines, nextIndex: index };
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
    message: `env.${envKey} embeds an executable script (${String(nonEmptyCount)} lines); extract it to a tested action or script file.`,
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
    if (/^(?:-\s+)?env\s*:\s*(?:#.*)?$/u.test(trimmed)) {
      inEnvIndent = indent;
      continue;
    }
    const match = inEnvIndent >= 0 ? ENV_KEY_BLOCK_RE.exec(line) : null;
    if (!match) continue;
    const { blockLines, nextIndex } = collectBlockScalar(lines, i + 1, match[1]?.length ?? 0);
    recordEnvBlockFinding({
      normalized,
      lineNo: i + 1,
      envKey: match[2] ?? "ENV",
      blockLines,
      severity,
      findings,
    });
    i = nextIndex - 1;
  }
}

export function evaluateEnvScripts(files, mode = "error") {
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
      name: keyLabel,
      message: `${keyLabel}: expression has ${String(opCount)} logical operators (max ${String(maxIfOperators)}); move complex routing into a typed gate job.`,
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
      message: `${keyLabel}: expression uses fromJSON(...); move list matching or structured parsing into a typed gate job or flat outputs.`,
    });
  }
}

function collectExpressionValue(lines, index, keyIndent, tail) {
  const isBlockScalar = /^[|>][-+]?(?:\s+#.*)?$/u.test(tail);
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
  const keyName = kvMatch[2] ?? "";
  const tail = (kvMatch[3] ?? "").trim();
  const isBlockScalar = /^[|>][-+]?(?:\s+#.*)?$/u.test(tail);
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
    (ifMatch[2] ?? "").trim(),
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
    if (kvMatch[2] === "matrix") {
      matrixIndent = indent;
    } else if (matrixIndent < 0) {
      i = scanKvExpressionLine({ normalized, lines, index: i, kvMatch, maxIfOperators, findings });
    }
  }
}

export function evaluateWorkflowIfComplexity(files, maxIfOperators = 0) {
  if (maxIfOperators <= 0) return [];
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowOrAction(normalized)) continue;
    scanWorkflowIfLines(normalized, file.content.split(/\r?\n/u), maxIfOperators, findings);
  }
  return findings;
}

function isWrappedSingleQuoted(text) {
  if (text.length < 2 || !text.startsWith("'") || !text.endsWith("'")) return false;
  for (let i = 1; i < text.length - 1; i += 1) {
    if (text[i] !== "'") continue;
    if (text[i + 1] !== "'") return false;
    i += 1;
  }
  return true;
}

function isWrappedDoubleQuoted(text) {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return false;
  for (let i = 1; i < text.length - 1; i += 1) {
    if (text[i] === "\\") {
      i += 1;
      continue;
    }
    if (text[i] === '"') return false;
  }
  return true;
}

function unwrapYamlScalarQuotes(raw) {
  const trimmed = raw.trim();
  if (isWrappedSingleQuoted(trimmed)) return trimmed.slice(1, -1).replaceAll("''", "'");
  if (isWrappedDoubleQuoted(trimmed)) return trimmed.slice(1, -1).replace(/\\(.)/gu, "$1");
  return trimmed;
}

function readGhaStringLiteral(expr, startIndex) {
  let content = "";
  let i = startIndex + 1;
  while (i < expr.length) {
    if (expr[i] === "'") {
      if (expr[i + 1] === "'") {
        content += "'";
        i += 2;
        continue;
      }
      return { content, nextIndex: i + 1 };
    }
    content += expr[i];
    i += 1;
  }
  return { content, nextIndex: expr.length };
}

function countFormatPlaceholders(formatTemplate) {
  const indices = new Set();
  for (let i = 0; i < formatTemplate.length; i += 1) {
    const ch = formatTemplate[i];
    if (ch === "{" && formatTemplate[i + 1] === "{") {
      i += 1;
      continue;
    }
    if (ch === "}" && formatTemplate[i + 1] === "}") {
      i += 1;
      continue;
    }
    if (ch !== "{") continue;
    let end = i + 1;
    while (
      end < formatTemplate.length &&
      formatTemplate[end] >= "0" &&
      formatTemplate[end] <= "9"
    ) {
      end += 1;
    }
    if (end > i + 1 && formatTemplate[end] === "}") {
      indices.add(Number(formatTemplate.slice(i + 1, end)));
      i = end;
    }
  }
  return indices.size;
}

function skipWhitespace(text, index) {
  let cursor = index;
  while (cursor < text.length && /\s/u.test(text[cursor] ?? "")) cursor += 1;
  return cursor;
}

function inspectFormatCallAt(expr, startIndex) {
  const prev = startIndex > 0 ? expr[startIndex - 1] : "";
  let end = startIndex + 1;
  while (end < expr.length && /[A-Za-z0-9_-]/u.test(expr[end] ?? "")) end += 1;
  const ident = expr.slice(startIndex, end);
  if (ident.toLowerCase() !== "format" || /[A-Za-z0-9_.-]/u.test(prev ?? "")) {
    return { nextIndex: end, packed: 0 };
  }
  const openParen = skipWhitespace(expr, end);
  if (expr[openParen] !== "(") return { nextIndex: end, packed: 0 };
  const firstArg = skipWhitespace(expr, openParen + 1);
  if (expr[firstArg] !== "'") return { nextIndex: openParen + 1, packed: 0 };
  const parsed = readGhaStringLiteral(expr, firstArg);
  const count = countFormatPlaceholders(parsed.content);
  return { nextIndex: parsed.nextIndex, packed: count >= 2 ? count : 0 };
}

function countPackedFormatPlaceholders(rawExpression) {
  const expr = unwrapYamlScalarQuotes(rawExpression);
  let packedPlaceholders = 0;
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === "'") {
      i = readGhaStringLiteral(expr, i).nextIndex;
    } else if (/[A-Za-z_]/u.test(ch ?? "")) {
      const step = inspectFormatCallAt(expr, i);
      packedPlaceholders += step.packed;
      i = step.nextIndex;
    } else {
      i += 1;
    }
  }
  return packedPlaceholders;
}

function scanIfFormatPackingDirective({ normalized, lines, index, ifMatch, severity, findings }) {
  const { value, nextIndex } = collectExpressionValue(
    lines,
    index,
    ifMatch[1]?.length ?? 0,
    (ifMatch[2] ?? "").trim(),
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
        "if: expression packs multiple conditions into format(...); evaluate compound routing in a typed gate job or step output.",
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

export function evaluateIfFormatPacking(files, mode = "off") {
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
    if (indent === childIndent && /^[A-Za-z0-9_-]+\s*:/u.test(trimmed)) count += 1;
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
    message: `workflow_call declares ${String(count)} inputs (max ${String(limit)}); consolidate static config in automation.json or options-json.`,
  };
}

function isNonCommentLine(trimmed) {
  return trimmed.length > 0 && !trimmed.startsWith("#");
}

function isWorkflowCallKey(indent, trimmed) {
  return indent > 0 && /^workflow_call\s*:\s*(?:#.*)?$/u.test(trimmed);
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
    } else if (inCallIndent >= 0 && /^inputs\s*:\s*(?:#.*)?$/u.test(trimmed)) {
      const count = countChildKeysAtIndent(lines, i + 1, indent);
      return count > limit ? makeWorkflowInputFinding(file, i + 1, count, limit) : null;
    }
  }
  return null;
}

function scanActionInputs(file, lines, limit) {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (indentOf(line) !== 0 || !/^inputs\s*:\s*(?:#.*)?$/u.test(line.trim())) continue;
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
      message: `Composite action declares ${String(count)} inputs (max ${String(limit)}); consolidate via automation.json or payload-file.`,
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
  maxWorkflowInputs = 0,
  maxActionInputs = 0,
  maxWorkflowInputsByFile = {},
) {
  const hasPerFile = Object.keys(maxWorkflowInputsByFile).length > 0;
  if (maxWorkflowInputs <= 0 && maxActionInputs <= 0 && !hasPerFile) return [];
  const findings = [];
  const limits = { maxWorkflowInputs, maxActionInputs, maxWorkflowInputsByFile };
  for (const file of files) scanFileInputs(file, limits, findings);
  return findings;
}

function blockScalarIndent(line) {
  const indent = indentOf(line);
  let keyIndent = indent;
  let rest = line.slice(indent);
  if (rest.length === 0 || rest.startsWith("#")) return null;
  let hadSequenceItem = false;
  while (true) {
    const seqMatch = /^-\s+/u.exec(rest);
    if (!seqMatch) break;
    hadSequenceItem = true;
    keyIndent += seqMatch[0].length;
    rest = rest.slice(seqMatch[0].length);
  }
  if (hadSequenceItem && BLOCK_SCALAR_INDICATOR_RE.test(rest.trim())) return indent;
  const colonIndex = rest.indexOf(":");
  if (colonIndex <= 0) return null;
  const afterColon = rest.slice(colonIndex + 1).trim();
  return BLOCK_SCALAR_INDICATOR_RE.test(afterColon) ? keyIndent : null;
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
      "Workflow/action YAML must contain zero comments or inline suppressions (excluding third-party 40-hex SHA version tags).",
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

export function evaluateWorkflowComments(files, mode = "off") {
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

export function evaluateWorkflowLineCount(files, maxWorkflowLines = 0) {
  if (maxWorkflowLines <= 0) return [];
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowFile(normalized)) continue;
    const lineCount = file.content.split(/\r?\n/u).length;
    if (lineCount > maxWorkflowLines) {
      findings.push({
        rule: "max-workflow-lines",
        severity: "error",
        file: normalized,
        line: 1,
        actual: lineCount,
        limit: maxWorkflowLines,
        name: normalized,
        message: `Workflow has ${String(lineCount)} lines (max ${String(maxWorkflowLines)}); decompose into modular workflows or composite actions.`,
      });
    }
  }
  return findings;
}

function findBlockEnd(lines, startIndex, parentIndent) {
  let index = startIndex;
  while (index < lines.length) {
    const raw = lines[index] ?? "";
    if (raw.trim().length > 0 && indentOf(raw) <= parentIndent) break;
    index += 1;
  }
  return index;
}

function advanceNestedBlock(subLine, subIndent, nestedBlockIndent) {
  if (nestedBlockIndent >= 0) {
    return subIndent > nestedBlockIndent
      ? { skip: true, nestedBlockIndent }
      : { skip: false, nestedBlockIndent: -1 };
  }
  const nextBlock = blockScalarIndent(subLine);
  return { skip: false, nestedBlockIndent: nextBlock === null ? -1 : nextBlock };
}

function inspectJobProps(lines, startIndex, endIndex, jobIndent) {
  let hasUses = false;
  let hasTimeout = false;
  let propIndent = -1;
  let nestedBlockIndent = -1;
  for (let j = startIndex; j < endIndex; j += 1) {
    const subLine = lines[j] ?? "";
    const subTrimmed = subLine.trim();
    if (!isNonCommentLine(subTrimmed)) continue;
    const subIndent = indentOf(subLine);
    const blockState = advanceNestedBlock(subLine, subIndent, nestedBlockIndent);
    nestedBlockIndent = blockState.nestedBlockIndent;
    if (blockState.skip) continue;
    if (propIndent < 0 && subIndent > jobIndent) propIndent = subIndent;
    if (subIndent !== propIndent) continue;
    hasUses ||= /^uses\s*:/u.test(subTrimmed);
    hasTimeout ||= /^timeout-minutes\s*:/u.test(subTrimmed);
  }
  return { hasUses, hasTimeout };
}

function collectJobsInWorkflow(content) {
  const lines = content.split(/\r?\n/u);
  const jobs = [];
  let inJobs = false;
  let jobIndent = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!isNonCommentLine(trimmed)) continue;
    const indent = indentOf(line);
    if (indent === 0) {
      inJobs = /^jobs\s*:\s*(?:#.*)?$/u.test(trimmed);
      jobIndent = -1;
      continue;
    }
    if (!inJobs) continue;
    if (jobIndent < 0) jobIndent = indent;
    const jobMatch =
      indent === jobIndent ? /^([A-Za-z0-9_-]+)\s*:\s*(?:#.*)?$/u.exec(trimmed) : null;
    if (!jobMatch) continue;
    const endIndex = findBlockEnd(lines, i + 1, indent);
    jobs.push({
      name: jobMatch[1] ?? "job",
      line: i + 1,
      ...inspectJobProps(lines, i + 1, endIndex, indent),
    });
    i = endIndex - 1;
  }
  return jobs;
}

export function evaluateJobTimeouts(files, mode = "off") {
  if (mode === "off") return [];
  const severity = resolveSeverity(mode);
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowFile(normalized)) continue;
    for (const job of collectJobsInWorkflow(file.content)) {
      if (job.hasUses || job.hasTimeout) continue;
      findings.push({
        rule: "require-job-timeout",
        severity,
        file: normalized,
        line: job.line,
        actual: 1,
        limit: 0,
        name: job.name,
        message: `Job '${job.name}' is missing timeout-minutes; declare an explicit wall-clock timeout.`,
      });
    }
  }
  return findings;
}

function isExemptUsesRef(usesTarget, strict) {
  if (usesTarget.startsWith("./") || usesTarget.startsWith("$/")) return true;
  if (usesTarget.startsWith("docker://")) return DOCKER_DIGEST_RE.test(usesTarget);
  const atIndex = usesTarget.lastIndexOf("@");
  if (atIndex <= 0) return false;
  const repoPath = usesTarget.slice(0, atIndex);
  const ref = usesTarget.slice(atIndex + 1);
  if (HEX_40_RE.test(ref)) return true;
  if (repoPath.startsWith(FIRST_PARTY_MAIN_PREFIX) && ref === "main") return true;
  if (strict) return false;
  if (repoPath.startsWith(FIRST_PARTY_ORG_PREFIX) && ref === "main") return true;
  const slashIndex = repoPath.indexOf("/");
  if (slashIndex > 0) {
    const owner = repoPath.slice(0, slashIndex).toLowerCase();
    if (PLATFORM_ACTION_OWNERS.has(owner) && VERSION_TAG_RE.test(ref)) return true;
  }
  return false;
}

function scanFileShaPins(normalized, lines, strict, severity, findings) {
  let blockIndent = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const blockState = advanceNestedBlock(line, indentOf(line), blockIndent);
    blockIndent = blockState.nestedBlockIndent;
    if (blockState.skip || blockIndent >= 0) continue;
    const match = USES_LINE_RE.exec(line);
    if (!match) continue;
    const usesTarget = match[2] ?? "";
    if (isExemptUsesRef(usesTarget, strict)) continue;
    findings.push({
      rule: "require-sha-pins",
      severity,
      file: normalized,
      line: i + 1,
      actual: 1,
      limit: 0,
      name: usesTarget,
      message: `Action reference '${usesTarget}' must be pinned to a full 40-character commit SHA.`,
    });
  }
}

export function evaluateActionShaPins(files, mode = "off", options = {}) {
  if (mode === "off") return [];
  const strict = Boolean(options.strict);
  const severity = resolveSeverity(mode);
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isWorkflowOrAction(normalized)) continue;
    scanFileShaPins(normalized, file.content.split(/\r?\n/u), strict, severity, findings);
  }
  return findings;
}

export function evaluateLegacyGithubJs(files, mode = "off") {
  if (mode === "off") return [];
  const severity = resolveSeverity(mode);
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!LEGACY_GITHUB_JS_RE.test(normalized)) continue;
    findings.push({
      rule: "ban-legacy-github-js",
      severity,
      file: normalized,
      line: 1,
      actual: 1,
      limit: 0,
      name: normalized,
      message: `New .github/ scripts must be authored in strict TypeScript (.ts) rather than '${normalized}'.`,
    });
  }
  return findings;
}
