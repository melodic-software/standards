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

function collectJsHelperNames(lines, assertionRe) {
  const names = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\s*(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/u.exec(lines[i] ?? "");
    if (!m) continue;
    const end = Math.min(lines.length, i + 60);
    if (assertionRe.test(lines.slice(i, end).join("\n"))) names.push(m[1]);
  }
  return names.length > 0 ? new RegExp(`\\b(?:${names.join("|")})\\s*\\(`, "u") : null;
}

function maskQuotesForBraces(line) {
  return line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/gu, (m) =>
    " ".repeat(m.length),
  );
}

function matchesWordAt(text, col, word) {
  if (!text.startsWith(word, col)) return false;
  const prev = col > 0 ? (text[col - 1] ?? "") : "";
  const next = text[col + word.length] ?? "";
  return !/[A-Za-z0-9_$]/u.test(prev) && !/[A-Za-z0-9_$]/u.test(next);
}

function resetCallbackArgState(state) {
  state.sawArrow = false;
  state.sawFunction = false;
  state.fnParenDepth = 0;
  state.sawFnParen = false;
  state.sawFunctionParamsClose = false;
}

function stepJsFnParamParen(ch, state) {
  if (!state.sawFunction || state.preBodyBraceDepth !== 0) return;
  if (ch === "(") {
    state.fnParenDepth += 1;
    state.sawFnParen = true;
  } else if (ch === ")" && state.fnParenDepth > 0) {
    state.fnParenDepth -= 1;
    if (state.fnParenDepth === 0 && state.sawFnParen) state.sawFunctionParamsClose = true;
  }
}

function stepJsPreBodyBrace(ch, state) {
  if (ch === "{") {
    const isBody =
      state.preBodyBraceDepth === 0 && (state.sawArrow || state.sawFunctionParamsClose);
    if (isBody) {
      state.opened = true;
      state.depth = 1;
    } else {
      state.preBodyBraceDepth += 1;
    }
  } else if (ch === "}" && state.preBodyBraceDepth > 0) {
    state.preBodyBraceDepth -= 1;
  }
}

function stepJsPreBodyChar(masked, col, state) {
  const ch = masked[col] ?? "";
  if (state.preBodyBraceDepth === 0) {
    if (ch === ",") {
      resetCallbackArgState(state);
      return col;
    }
    if (ch === "=" && masked[col + 1] === ">") {
      state.sawArrow = true;
      return col + 1;
    }
    if (matchesWordAt(masked, col, "function")) {
      resetCallbackArgState(state);
      state.sawFunction = true;
      return col + "function".length - 1;
    }
  }
  stepJsFnParamParen(ch, state);
  stepJsPreBodyBrace(ch, state);
  return col;
}

function stepBraceLine(masked, state, jsCallback) {
  for (let col = 0; col < masked.length; col += 1) {
    if (!state.opened && jsCallback) {
      col = stepJsPreBodyChar(masked, col, state);
      continue;
    }
    const ch = masked[col] ?? "";
    if (ch === "{") {
      state.depth += 1;
      state.opened = true;
    } else if (ch === "}" && state.opened) {
      state.depth -= 1;
      if (state.depth === 0) return true;
    }
  }
  return false;
}

function extractSimpleBraceBlock(lines, startIndex, jsCallback = false) {
  const state = {
    depth: 0,
    opened: false,
    preBodyBraceDepth: 0,
    sawArrow: false,
    sawFunction: false,
    fnParenDepth: 0,
    sawFnParen: false,
    sawFunctionParamsClose: false,
  };
  const collected = [];
  const limit = Math.min(lines.length, startIndex + 240);
  for (let i = startIndex; i < limit; i += 1) {
    const line = lines[i] ?? "";
    collected.push(line);
    const masked = maskQuotesForBraces(line).replace(/\/\/.*$/u, "");
    if (stepBraceLine(masked, state, jsCallback)) return { lines: collected, endIndex: i };
  }
  return null;
}

function extractSimplePythonBlock(lines, startIndex, baseIndent) {
  let bodyStart = startIndex + 1;
  if (!/:\s*(?:#.*)?$/u.test(lines[startIndex] ?? "")) {
    while (bodyStart < lines.length && !/:\s*(?:#.*)?$/u.test(lines[bodyStart] ?? "")) {
      bodyStart += 1;
    }
    bodyStart += 1;
  }
  const collected = [];
  let i = bodyStart;
  for (; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      collected.push(line);
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent <= baseIndent) break;
    collected.push(line);
  }
  return { lines: collected, endIndex: Math.max(startIndex, i - 1) };
}

function isInertAssertionLine(raw, profile) {
  return (
    SHARED_SELF_COMPARE_RES.some((re) => re.test(raw)) ||
    profile.trivialRes.some((re) => re.test(raw))
  );
}

function evaluateTestBlock({
  file,
  severity,
  language,
  profile,
  helperRe,
  lineNo,
  name,
  bodyLines,
}) {
  const joined = bodyLines.join("\n");
  if (EXEMPTION_RE.test(joined)) return [];
  const findings = [];
  let totalAssertions = 0;
  let mockAssertions = 0;
  for (let idx = 0; idx < bodyLines.length; idx += 1) {
    const raw = bodyLines[idx] ?? "";
    const text = language === "js-ts" ? maskQuotesForBraces(raw) : raw;
    if (profile.mockOnlyRe.test(text)) {
      mockAssertions += 1;
      totalAssertions += 1;
    } else if (profile.assertionRe.test(text) || helperRe?.test(text)) {
      totalAssertions += 1;
    }
    if (isInertAssertionLine(raw, profile)) {
      findings.push({
        rule: "cant-fail-test",
        severity,
        file,
        line: lineNo + idx,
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
      /\b(?:it|test|describe)\.only\s*\(|\bf(?:it|describe)\s*\(/u.test(line)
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
    const block = extractSimpleBraceBlock(lines, i, true);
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
  for (let i = 0; i < lines.length; i += 1) {
    const m = profile.headerRe.exec(lines[i] ?? "");
    if (!m) continue;
    const block = extractSimplePythonBlock(lines, i, (m[1] ?? "").length);
    findings.push(
      ...evaluateTestBlock({
        file: normalized,
        severity,
        language: "python",
        profile,
        helperRe: null,
        lineNo: i + 1,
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
    const block = extractSimpleBraceBlock(lines, i);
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
