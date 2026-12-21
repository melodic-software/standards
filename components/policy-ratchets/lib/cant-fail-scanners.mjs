import {
  collectPythonHelperNames,
  extractIndentedPythonBlock,
  readPythonLayout,
} from "./cant-fail-python.mjs";

const SKIP_SCAN_PATH_RE = /(?:^|\/)(?:node_modules|vendor|fixtures|testdata|__snapshots__)\//u;
const EXEMPTION_RE = /(?:cant-fail-ok|audit-ignore)\s*:/u;
const PLAYWRIGHT_CFG_RE = /(?:^|\/)playwright\.config\.[cm]?[jt]s$/u;
const VITEST_CFG_RE = /(?:^|\/)vitest\.config\.[cm]?[jt]s$/u;
const JEST_CFG_RE = /(?:^|\/)jest\.(?:config|setup)\.[cm]?[jt]s$/u;
const PYTEST_CFG_RE = /(?:^|\/)(?:pytest\.ini|pyproject\.toml|tox\.ini|setup\.cfg)$/u;

const CANT_FAIL_PROFILES = {
  "js-ts": {
    fileRe: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/u,
    headerRe: /^\s*(?:test|it)(?:\.(?:skip|only|concurrent))?\s*\(\s*(['"`])(.+?)\1\s*,/u,
    assertionRe:
      /\b(?:assert[A-Za-z0-9_.]*|expect[A-Za-z0-9_.]*|should|verify[A-Za-z0-9_]*|t\.assert|t\.test|fail)\b|\bthrow\s+new\s+/u,
    mockOnlyRe:
      /\bexpect\([^)]+\)\s*(?:\.\s*not\s*)?\.\s*toHaveBeenCalled(?:Times|With|LastCalledWith|NthCalledWith)?\s*\(/u,
    trivialRes: [
      /\bassert\s*\.\s*ok\s*\(\s*true\s*(?:,|\))/u,
      /\bassert\s*\.\s*equal\s*\(\s*true\s*,\s*true\s*\)/u,
      /\bexpect\s*\(\s*(?:true|1)\s*\)\s*\.\s*to(?:Be|Equal|StrictEqual)\s*\(\s*(?:true|1)\s*\)/u,
      /\bexpect\s*\(\s*true\s*\)\s*\.\s*toBeTruthy\s*\(\s*\)/u,
    ],
  },
  python: {
    fileRe: /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/u,
    headerRe: /^(\s*)(?:async\s+)?def\s+(test_[A-Za-z0-9_]*)\s*\(/u,
    assertionRe: /\b(?:assert|pytest\.raises|pytest\.fail|self\.assert[A-Za-z0-9_]*|self\.fail)\b/u,
    mockOnlyRe:
      /\.\s*assert_(?:called|called_once|called_with|called_once_with|any_call|has_calls|not_called)\s*\(/u,
    trivialRes: [
      /^\s*assert\s+(?:True|1)\s*(?:#.*)?$/u,
      /\bself\s*\.\s*assertTrue\s*\(\s*True\s*\)/u,
    ],
  },
  go: {
    fileRe: /(?:^|\/)[^/]+_test\.go$/u,
    headerRe: /^\s*func\s+(Test(?!Main\b)[A-Za-z0-9_]*)\s*\(/u,
    assertionRe:
      /\b(?:t\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)|assert\.[A-Za-z0-9_]+|require\.[A-Za-z0-9_]+)\b/u,
    mockOnlyRe: /\.\s*AssertExpectations\s*\(/u,
    trivialRes: [
      /\bassert\s*\.\s*True\s*\(\s*t\s*,\s*true\s*\)/u,
      /\brequire\s*\.\s*True\s*\(\s*t\s*,\s*true\s*\)/u,
    ],
  },
};

const SHARED_SELF_COMPARE_RES = [
  /\bassert\s*\.\s*(?:deepStrictEqual|strictEqual|deepEqual|equal)\s*\(\s*([A-Za-z_$][A-Za-z0-9_$.]*)\s*,\s*\1\s*(?:,|\))/u,
  /\bexpect\s*\(\s*([A-Za-z_$][A-Za-z0-9_$.]*)\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(\s*\1\s*\)/u,
  /^\s*assert\s+([A-Za-z_][A-Za-z0-9_.]*)\s*==\s*\1\s*(?:#.*)?$/u,
];

function normalizePath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function hasExemption(lines, lineIdx) {
  return (
    EXEMPTION_RE.test(lines[lineIdx] ?? "") ||
    (lineIdx > 0 && EXEMPTION_RE.test(lines[lineIdx - 1] ?? ""))
  );
}

function makeConfigFinding({ severity, file, line, name, kind, message }) {
  return {
    rule: "cant-fail-test",
    severity,
    file,
    line,
    actual: 1,
    name,
    kind,
    language: "config",
    message,
  };
}

function inspectPlaywrightConfigLine({ file, severity, trimmed, lineNo, exempt, findings }) {
  const retry = /\bretries\s*:\s*(\d+)/u.exec(trimmed);
  if (retry && Number(retry[1]) > 0 && !exempt) {
    findings.push(
      makeConfigFinding({
        severity,
        file,
        line: lineNo,
        name: "playwright.retries",
        kind: "flaky-passes-suite",
        message: `Playwright config enables retries (${retry[1]}), allowing flaky tests to pass silently`,
      }),
    );
  }
  const forbid = /\bforbidOnly\s*:\s*([^,\n}]+)/u.exec(trimmed);
  if (forbid && /^false\b/u.test(forbid[1].trim()) && !exempt) {
    findings.push(
      makeConfigFinding({
        severity,
        file,
        line: lineNo,
        name: "playwright.forbidOnly",
        kind: "only-not-forbidden",
        message: "Playwright config disables forbidOnly (`false`)",
      }),
    );
  }
  const flaky = /\bfailOnFlakyTests\s*:\s*([^,\n}]+)/u.exec(trimmed);
  if (flaky && /^false\b/u.test(flaky[1].trim()) && !exempt) {
    findings.push(
      makeConfigFinding({
        severity,
        file,
        line: lineNo,
        name: "playwright.failOnFlakyTests",
        kind: "flaky-passes-suite",
        message: "Playwright config sets failOnFlakyTests to false",
      }),
    );
  }
  return { sawForbidOnly: Boolean(forbid), sawFailOnFlaky: Boolean(flaky) };
}

function scanPlaywrightConfig(file, content, lines, severity) {
  const findings = [];
  let hasForbidOnly = false;
  let hasFailOnFlaky = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("/*")) continue;
    const seen = inspectPlaywrightConfigLine({
      file,
      severity,
      trimmed,
      lineNo: i + 1,
      exempt: hasExemption(lines, i),
      findings,
    });
    if (seen.sawForbidOnly) hasForbidOnly = true;
    if (seen.sawFailOnFlaky) hasFailOnFlaky = true;
  }
  if (!hasForbidOnly && !EXEMPTION_RE.test(content)) {
    findings.push(
      makeConfigFinding({
        severity,
        file,
        line: 1,
        name: "playwright.forbidOnly",
        kind: "only-not-forbidden",
        message: "Playwright config omits `forbidOnly: true` / CI guard",
      }),
    );
  }
  if (!hasFailOnFlaky && !EXEMPTION_RE.test(content)) {
    findings.push(
      makeConfigFinding({
        severity,
        file,
        line: 1,
        name: "playwright.failOnFlakyTests",
        kind: "flaky-passes-suite",
        message: "Playwright config omits `failOnFlakyTests: true`",
      }),
    );
  }
  return findings;
}

const RETRY_CONFIG_SPECS = [
  [
    VITEST_CFG_RE,
    /\bretry\s*:\s*(\d+)/u,
    "vitest.retry",
    "Vitest config enables `retry` retries, masking flaky failures",
  ],
  [
    JEST_CFG_RE,
    /\bretryTimes\s*\(\s*(\d+)/u,
    "jest.retryTimes",
    "Jest config enables `jest.retryTimes()`, masking flaky failures",
  ],
  [
    PYTEST_CFG_RE,
    /--reruns(?:=|\s+)(\d+)/u,
    "pytest.reruns",
    "Pytest configuration enables `--reruns`, masking flaky failures",
  ],
];

function scanRunnerConfig(file, content, severity) {
  const lines = content.split(/\r?\n/u);
  if (PLAYWRIGHT_CFG_RE.test(file)) return scanPlaywrightConfig(file, content, lines, severity);
  const spec = RETRY_CONFIG_SPECS.find(([re]) => re.test(file));
  if (!spec) return [];
  const [, pat, name, message] = spec;
  const findings = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = pat.exec(lines[i] ?? "");
    if (m && Number(m[1]) > 0 && !hasExemption(lines, i)) {
      findings.push(
        makeConfigFinding({
          severity,
          file,
          line: i + 1,
          name,
          kind: "flaky-passes-suite",
          message,
        }),
      );
    }
  }
  return findings;
}

const REGEX_PRECEDER_RE = /(?:^|[([,=:!?&|;{}~+-]|\b(?:return|throw|case))\s*$/u;
const NON_TAG_KEYWORDS = new Set([
  "await",
  "case",
  "default",
  "delete",
  "do",
  "else",
  "export",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

function escapeRegexLiteral(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function hashText(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function readQuotedLiteral(line, openIndex, quote) {
  let buf = "";
  for (let col = openIndex + 1; col < line.length; col += 1) {
    const ch = line[col] ?? "";
    if (ch === "\\" && col + 1 < line.length) {
      col += 1;
      buf += ch + (line[col] ?? "");
    } else if (ch === quote) {
      return { placeholder: `__str_${hashText(buf)}__`, endIndex: col };
    } else {
      buf += ch;
    }
  }
  return { placeholder: "", endIndex: line.length - 1 };
}

function isTaggedTemplate(line, openIndex) {
  const before = line.slice(0, openIndex).trimEnd();
  if (before.endsWith(")") || before.endsWith("]")) return true;
  const id = /([A-Za-z_$][A-Za-z0-9_$]*)$/u.exec(before);
  return id !== null && !NON_TAG_KEYWORDS.has(id[1] ?? "");
}

function readTemplateLiteral(line, openIndex, tagged) {
  let buf = "";
  let hasInterpolation = false;
  let exprDepth = 0;
  let innerQuote = "";
  for (let col = openIndex + 1; col < line.length; col += 1) {
    const ch = line[col] ?? "";
    if (exprDepth > 0) {
      if (innerQuote === "") {
        if (ch === "'" || ch === '"' || ch === "`") innerQuote = ch;
        else if (ch === "{") exprDepth += 1;
        else if (ch === "}") exprDepth -= 1;
      } else if (ch === "\\" && col + 1 < line.length) {
        col += 1;
      } else if (ch === innerQuote) {
        innerQuote = "";
      }
      continue;
    }
    if (ch === "\\" && col + 1 < line.length) {
      col += 1;
      buf += ch + (line[col] ?? "");
    } else if (ch === "$" && line[col + 1] === "{") {
      hasInterpolation = true;
      exprDepth = 1;
      col += 1;
    } else if (ch === "`") {
      const placeholder =
        tagged || hasInterpolation ? ` __tpl_${openIndex}__` : `__str_${hashText(buf)}__`;
      return { placeholder, endIndex: col };
    } else {
      buf += ch;
    }
  }
  return { placeholder: "", endIndex: line.length - 1 };
}

function maskJsLiterals(line) {
  let out = "";
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? "";
    const next = line[i + 1] ?? "";
    if (ch === "/" && next === "/") break;
    if (ch === "`") {
      const lit = readTemplateLiteral(line, i, isTaggedTemplate(line, i));
      out += lit.placeholder;
      i = lit.endIndex;
    } else if (ch === "'" || ch === '"') {
      const lit = readQuotedLiteral(line, i, ch);
      out += lit.placeholder;
      i = lit.endIndex;
    } else {
      out += ch;
    }
  }
  return out;
}

function skipJsRegexLiteral(line, startCol) {
  let inClass = false;
  for (let col = startCol + 1; col < line.length; col += 1) {
    const ch = line[col] ?? "";
    if (ch === "\\" && col + 1 < line.length) {
      col += 1;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) return col;
  }
  return startCol;
}

function isRegexStart(line, slashCol) {
  return REGEX_PRECEDER_RE.test(line.slice(0, slashCol));
}

function matchesWordAt(text, col, word) {
  if (!text.startsWith(word, col)) return false;
  const prev = col > 0 ? (text[col - 1] ?? "") : "";
  const next = text[col + word.length] ?? "";
  return !/[A-Za-z0-9_$]/u.test(prev) && !/[A-Za-z0-9_$]/u.test(next);
}

function resetCallbackArgState(state) {
  state.sawArrow = false;
  state.sawArrowExpression = false;
  state.sawFunction = false;
  state.fnParenDepth = 0;
  state.sawFnParen = false;
  state.sawFunctionParamsClose = false;
  state.atArgStart = true;
  state.justClosedParen = false;
}

function isAtCallbackLevel(state) {
  return (
    state.mode === "js-callback" &&
    state.sawCallParen &&
    state.callParenDepth >= 1 &&
    state.preBodyBraceDepth === 0 &&
    state.nonGroupParenCount === 0
  );
}

function demoteTopGroupParen(state) {
  const topIdx = state.parenStack.length - 1;
  if (topIdx >= 0 && state.parenStack[topIdx] === "group") {
    state.parenStack[topIdx] = "other";
    state.nonGroupParenCount += 1;
  }
}

function stepInsideQuoteComment(line, col, state) {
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
    const isJsMode = state.mode === "js-callback" || state.mode === "js-function";
    if (state.quote === "`") {
      if (isJsMode) {
        if (ch === "\\" && col + 1 < line.length) return col + 1;
        if (ch === "$" && next === "{") {
          state.templateExprDepths.push(0);
          state.quote = "";
          return col + 1;
        }
      }
      if (ch === "`") state.quote = "";
      return col;
    }
    if (ch === "\\" && col + 1 < line.length) return col + 1;
    if (ch === state.quote) state.quote = "";
    return col;
  }
  return null;
}

function stepJsPreBodyOpenParen(state) {
  if (state.mode === "js-callback" && state.callParenDepth >= 1) {
    const isGroup = state.preBodyBraceDepth === 0 && state.atArgStart;
    state.parenStack.push(isGroup ? "group" : "other");
    if (!isGroup) state.nonGroupParenCount += 1;
  } else if (state.mode === "js-callback") {
    state.atArgStart = true;
  }
  state.callParenDepth += 1;
  state.sawCallParen = true;
  state.justClosedParen = false;
  if (state.sawFunction && state.preBodyBraceDepth === 0) {
    state.fnParenDepth += 1;
    state.sawFnParen = true;
  }
}

function stepJsPreBodyCloseParen(state) {
  if (state.callParenDepth > 0) state.callParenDepth -= 1;
  if (state.mode === "js-callback" && state.parenStack.length > 0) {
    if (state.parenStack.pop() === "other") state.nonGroupParenCount -= 1;
  }
  state.atArgStart = false;
  state.justClosedParen = true;
  if (state.sawFunction && state.preBodyBraceDepth === 0) {
    if (state.fnParenDepth > 0) state.fnParenDepth -= 1;
    if (state.fnParenDepth === 0 && state.sawFnParen) state.sawFunctionParamsClose = true;
  }
  if (state.mode === "js-callback" && state.sawCallParen && state.callParenDepth === 0) {
    state.callClosedWithoutBody = true;
  }
}

function stepJsPreBodyParen(ch, state) {
  if (ch === "(") {
    stepJsPreBodyOpenParen(state);
    return true;
  }
  if (ch === ")") {
    stepJsPreBodyCloseParen(state);
    return true;
  }
  return false;
}

function stepJsFunctionGeneric(line, col, state) {
  if (state.mode !== "js-function" || state.sawCallParen) return false;
  const ch = line[col] ?? "";
  if (ch === "<") {
    state.genericDepth += 1;
    return true;
  }
  if (ch === ">" && state.genericDepth > 0 && line[col - 1] !== "=") {
    state.genericDepth -= 1;
    return true;
  }
  return state.genericDepth > 0;
}

function stepJsPreBodyBrace(ch, state) {
  if (ch === "{") {
    const readyForCallbackBody =
      isAtCallbackLevel(state) && (state.sawArrow || state.sawFunctionParamsClose);
    const readyForFunctionBody =
      state.mode === "js-function" &&
      state.sawCallParen &&
      state.callParenDepth === 0 &&
      state.preBodyBraceDepth === 0;
    if (readyForCallbackBody || readyForFunctionBody) {
      state.depth = 1;
      state.foundOpen = true;
    } else {
      state.preBodyBraceDepth += 1;
    }
  } else if (ch === "}" && state.preBodyBraceDepth > 0) {
    state.preBodyBraceDepth -= 1;
  }
}

function stepJsCallbackArgToken(line, col, state) {
  const ch = line[col] ?? "";
  if (ch === "," && state.callParenDepth === 1) {
    resetCallbackArgState(state);
    return col;
  }
  if (
    ch === "=" &&
    line[col + 1] === ">" &&
    isAtCallbackLevel(state) &&
    !state.sawArrowExpression
  ) {
    state.sawArrow = true;
    state.atArgStart = false;
    state.justClosedParen = false;
    return col + 1;
  }
  if (
    ch === "," ||
    (ch === "=" && line[col + 1] !== ">") ||
    (ch === ":" && !state.justClosedParen)
  ) {
    demoteTopGroupParen(state);
  }
  if (
    matchesWordAt(line, col, "function") &&
    isAtCallbackLevel(state) &&
    !state.sawArrowExpression
  ) {
    resetCallbackArgState(state);
    state.sawFunction = true;
    state.atArgStart = false;
    return col + "function".length - 1;
  }
  return null;
}

function stepJsPreBodyChar(line, col, state) {
  if (stepJsFunctionGeneric(line, col, state)) return col;
  const ch = line[col] ?? "";
  if (stepJsPreBodyParen(ch, state)) return col;
  if (/\s/u.test(ch)) return col;
  if (state.mode === "js-callback" && state.preBodyBraceDepth === 0) {
    const stepped = stepJsCallbackArgToken(line, col, state);
    if (stepped !== null) return stepped;
  }
  state.atArgStart = false;
  state.justClosedParen = false;
  stepJsPreBodyBrace(ch, state);
  return col;
}

function stepTemplateExprBrace(ch, state) {
  const topIdx = state.templateExprDepths.length - 1;
  if (ch === "{") {
    state.templateExprDepths[topIdx] += 1;
  } else if (ch === "}") {
    if (state.templateExprDepths[topIdx] === 0) {
      state.templateExprDepths.pop();
      state.quote = "`";
    } else {
      state.templateExprDepths[topIdx] -= 1;
    }
  }
}

function stepCodeChar(line, col, state) {
  const ch = line[col] ?? "";
  const next = line[col + 1] ?? "";
  const isJsMode = state.mode === "js-callback" || state.mode === "js-function";
  if (ch === "/" && next === "/") return line.length;
  if (ch === "/" && next === "*") {
    state.inBlockComment = true;
    return col + 1;
  }
  if (
    !state.foundOpen &&
    state.templateExprDepths.length === 0 &&
    state.mode === "js-callback" &&
    state.sawArrow &&
    ch !== "{" &&
    !/\s/u.test(ch)
  ) {
    state.sawArrow = false;
    state.sawArrowExpression = true;
  }
  if (ch === "'" || ch === '"' || ch === "`") {
    if (!state.foundOpen && state.templateExprDepths.length === 0) {
      state.atArgStart = false;
      state.justClosedParen = false;
    }
    state.quote = ch;
    return col;
  }
  if (isJsMode && ch === "/" && isRegexStart(line, col)) {
    if (!state.foundOpen && state.templateExprDepths.length === 0) {
      state.atArgStart = false;
      state.justClosedParen = false;
    }
    return skipJsRegexLiteral(line, col);
  }
  if (state.templateExprDepths.length > 0) {
    stepTemplateExprBrace(ch, state);
    return col;
  }
  if (!state.foundOpen && isJsMode) {
    return stepJsPreBodyChar(line, col, state);
  }
  if (ch === "{") {
    state.depth += 1;
    state.foundOpen = true;
  } else if (ch === "}" && state.foundOpen) {
    state.depth -= 1;
  }
  return col;
}

function advanceBlockState(line, state) {
  for (let col = 0; col < line.length; col += 1) {
    const stepped = stepInsideQuoteComment(line, col, state);
    if (stepped !== null) {
      col = stepped;
      continue;
    }
    col = stepCodeChar(line, col, state);
    if (state.callClosedWithoutBody) return "closed";
    if (state.foundOpen && state.depth <= 0) return "done";
  }
  return "continue";
}

function extractBraceBlock(lines, startIndex, maxLines = 240, mode = "default") {
  const state = {
    quote: "",
    inBlockComment: false,
    templateExprDepths: [],
    depth: 0,
    foundOpen: false,
    mode,
    genericDepth: 0,
    preBodyBraceDepth: 0,
    callParenDepth: 0,
    parenStack: [],
    nonGroupParenCount: 0,
    atArgStart: false,
    justClosedParen: false,
    sawCallParen: false,
    sawArrow: false,
    sawArrowExpression: false,
    sawFunction: false,
    fnParenDepth: 0,
    sawFnParen: false,
    sawFunctionParamsClose: false,
    callClosedWithoutBody: false,
  };
  const bodyLines = [];
  const lastIndex = Math.min(lines.length - 1, startIndex + maxLines);
  for (let row = startIndex; row <= lastIndex; row += 1) {
    const line = lines[row] ?? "";
    bodyLines.push(line);
    const status = advanceBlockState(line, state);
    if (status === "closed") return null;
    if (status === "done") return { lines: bodyLines, endIndex: row };
  }
  return null;
}

function collectJsHelperNames(lines, assertionRe) {
  const names = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m =
      /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<|\()/u.exec(
        lines[i] ?? "",
      );
    if (!m) continue;
    const block = extractBraceBlock(lines, i, 120, "js-function");
    if (block && assertionRe.test(block.lines.map(maskJsLiterals).join("\n"))) {
      names.push(escapeRegexLiteral(m[1] ?? ""));
    }
  }
  return names.length > 0 ? new RegExp(`\\b(?:${names.join("|")})\\s*\\(`, "u") : null;
}

function isInertAssertionLine(text, profile) {
  return (
    SHARED_SELF_COMPARE_RES.some((re) => re.test(text)) ||
    profile.trivialRes.some((re) => re.test(text))
  );
}

function evaluateTestBlock({
  file,
  severity,
  language,
  profile,
  helperRe,
  lineNo,
  bodyLine,
  name,
  bodyLines,
}) {
  const joined = bodyLines.join("\n");
  if (EXEMPTION_RE.test(joined)) return [];
  const findings = [];
  let totalAssertions = 0;
  let mockAssertions = 0;
  const bodyStartLine = bodyLine ?? lineNo;
  for (let idx = 0; idx < bodyLines.length; idx += 1) {
    const raw = bodyLines[idx] ?? "";
    const text = language === "js-ts" ? maskJsLiterals(raw) : raw;
    if (profile.mockOnlyRe.test(text)) {
      mockAssertions += 1;
      totalAssertions += 1;
    } else if (profile.assertionRe.test(text) || helperRe?.test(text)) {
      totalAssertions += 1;
    }
    if (!EXEMPTION_RE.test(raw) && isInertAssertionLine(text, profile)) {
      findings.push({
        rule: "cant-fail-test",
        severity,
        file,
        line: bodyStartLine + idx,
        actual: 1,
        name,
        kind: "inert-assertion",
        language,
        message: `test "${name}" uses an inert constant or self-comparison assertion`,
      });
    }
  }
  if (totalAssertions === 0) {
    findings.push({
      rule: "cant-fail-test",
      severity,
      file,
      line: lineNo,
      actual: 1,
      name,
      kind: "zero-assertion",
      language,
      message: `test "${name}" contains zero assertions`,
    });
  } else if (mockAssertions > 0 && mockAssertions === totalAssertions) {
    findings.push({
      rule: "cant-fail-test",
      severity,
      file,
      line: lineNo,
      actual: 1,
      name,
      kind: "mock-only-oracle",
      language,
      message: `test "${name}" asserts only mock call expectations without verifying behavior`,
    });
  }
  return findings;
}

function matchJsTestHeader(lines, i, headerRe) {
  const sameLine = headerRe.exec(lines[i] ?? "");
  if (sameLine) return sameLine[2] ?? "anonymous";
  if (/^\s*(?:test|it)(?:\.(?:skip|only|concurrent))?\s*\(\s*$/u.test(lines[i] ?? "")) {
    const nextLine = /^\s*(['"`])(.+?)\1\s*,/u.exec(lines[i + 1] ?? "");
    if (nextLine) return nextLine[2] ?? "anonymous";
  }
  return null;
}

function scanJsCantFailFile(normalized, lines, severity, findings) {
  const profile = CANT_FAIL_PROFILES["js-ts"];
  const helperRe = collectJsHelperNames(lines, profile.assertionRe);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (
      !EXEMPTION_RE.test(line) &&
      /\b(?:it|test|describe)\.only\s*\(|\bf(?:it|describe)\s*\(/u.test(maskJsLiterals(line))
    ) {
      findings.push({
        rule: "cant-fail-test",
        severity,
        file: normalized,
        line: i + 1,
        actual: 1,
        name: "focused-test",
        kind: "only-not-forbidden",
        language: "js-ts",
        message: "focused test modifier (`.only` / `fit` / `fdescribe`) committed in suite",
      });
    }
    const testName = matchJsTestHeader(lines, i, profile.headerRe);
    if (testName === null) continue;
    const block = extractBraceBlock(lines, i, 240, "js-callback");
    if (!block) continue;
    findings.push(
      ...evaluateTestBlock({
        file: normalized,
        severity,
        language: "js-ts",
        profile,
        helperRe,
        lineNo: i + 1,
        name: testName,
        bodyLines: block.lines,
      }),
    );
  }
}

function scanPythonCantFailFile(normalized, lines, severity, findings) {
  const profile = CANT_FAIL_PROFILES.python;
  const layout = readPythonLayout(lines);
  const helperRe = collectPythonHelperNames(layout, profile.assertionRe);
  for (let i = 0; i < lines.length; i += 1) {
    const m = profile.headerRe.exec(lines[i] ?? "");
    if (!m) continue;
    const block = extractIndentedPythonBlock(layout, i, (m[1] ?? "").length);
    const parameterLines = lines.slice(i + 1, block.bodyIndex);
    if (EXEMPTION_RE.test([...parameterLines, ...block.comments].join("\n"))) {
      i = block.endIndex;
      continue;
    }
    findings.push(
      ...evaluateTestBlock({
        file: normalized,
        severity,
        language: "python",
        profile,
        helperRe,
        lineNo: i + 1,
        bodyLine: block.bodyIndex + 1,
        name: m[2] ?? "test",
        bodyLines: block.lines,
      }),
    );
    i = block.endIndex;
  }
}

function scanGoCantFailFile(normalized, lines, severity, findings) {
  const profile = CANT_FAIL_PROFILES.go;
  for (let i = 0; i < lines.length; i += 1) {
    const m = profile.headerRe.exec(lines[i] ?? "");
    if (!m) continue;
    const block = extractBraceBlock(lines, i, 240, "default");
    if (!block) continue;
    findings.push(
      ...evaluateTestBlock({
        file: normalized,
        severity,
        language: "go",
        profile,
        helperRe: null,
        lineNo: i + 1,
        name: m[1] ?? "Test",
        bodyLines: block.lines,
      }),
    );
  }
}

export function evaluateCantFailTests(files, mode = "error") {
  if (mode === "off") return [];
  const severity = mode === "warn" ? "warning" : "error";
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (SKIP_SCAN_PATH_RE.test(normalized)) continue;
    const cfgHits = scanRunnerConfig(normalized, file.content, severity);
    if (cfgHits.length > 0) {
      findings.push(...cfgHits);
      continue;
    }
    const lines = file.content.split(/\r?\n/u);
    if (CANT_FAIL_PROFILES["js-ts"].fileRe.test(normalized)) {
      scanJsCantFailFile(normalized, lines, severity, findings);
    } else if (CANT_FAIL_PROFILES.python.fileRe.test(normalized)) {
      scanPythonCantFailFile(normalized, lines, severity, findings);
    } else if (CANT_FAIL_PROFILES.go.fileRe.test(normalized)) {
      scanGoCantFailFile(normalized, lines, severity, findings);
    }
  }
  return findings;
}
