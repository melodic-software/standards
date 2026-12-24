import { SKIPPED_PATH_RE } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { EXEMPTION_RE, scanRunnerConfigFile } from "./cant-fail-configs.mjs";
import { readCsharpFlow } from "./cant-fail-csharp.mjs";
import { maskCsharpLines } from "./cant-fail-csharp-mask.mjs";
import { collectJsHelperNames, extractBraceBlock, jsCallPattern } from "./cant-fail-extractors.mjs";
import { createImportedHelperReader } from "./cant-fail-js-imports.mjs";
import { advanceFnScope, maskJsLiterals } from "./cant-fail-js-scope.mjs";
import {
  getLanguageProfile,
  isInlineConditionalAssertion,
  trackConditionalState,
} from "./cant-fail-profiles.mjs";
import {
  collectPythonHelperNames,
  extractIndentedPythonBlock,
  readPythonLayout,
} from "./cant-fail-python.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { lexLines } from "./suppression-lexer.mjs";
import { TEST_FILE_PATTERNS } from "./test-files.mjs";

export { maskJsLiterals };

const JS_TEST_HEADER_RE =
  /^\s*(?:test|it)(?:\.(?:skip|only|concurrent))?\s*\(\s*(['"`])(.+?)\1\s*,/u;

function normalizePath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function makeTestFinding({ severity, file, line, name, kind, language, message }) {
  return Object.freeze({
    rule: "cant-fail-test",
    severity,
    file,
    line,
    actual: 1,
    name,
    kind,
    language,
    message,
  });
}

function countNonMockAssertions(bodyLines, profile, helperRe) {
  const lines = profile.language === "csharp" ? maskCsharpLines(bodyLines) : bodyLines;
  let totalAssertions = 0;
  let mockOnlyAssertions = 0;
  for (const raw of lines) {
    const text = profile.language === "js-ts" ? maskJsLiterals(raw) : raw;
    if (profile.mockOnlyRe.test(text)) {
      mockOnlyAssertions += 1;
      totalAssertions += 1;
      continue;
    }
    if (profile.assertionSignalRe.test(text) || helperRe?.test(text)) {
      totalAssertions += 1;
    }
  }
  return { totalAssertions, mockOnlyAssertions };
}

function isAssertionLine(text, profile, helperRe) {
  return (
    profile.assertionSignalRe.test(text) ||
    profile.mockOnlyRe.test(text) ||
    Boolean(helperRe?.test(text))
  );
}

function scanSingleBodyLine({ raw, lineNo, blockName, file, severity, profile, findings }) {
  if (profile.recomputedRe.some((re) => re.test(raw))) {
    findings.push(
      makeTestFinding({
        severity,
        file,
        line: lineNo,
        name: blockName,
        kind: "recomputed-expectation",
        language: profile.language,
        message: `test "${blockName}" compares output against an identically recomputed expression. Fix: compare with a literal expected value. Not a fix: computing the same value in another place.`,
      }),
    );
  }
  if (
    profile.selfCompareRe.some((re) => re.test(raw)) ||
    profile.trivialAssertRe.some((re) => re.test(raw))
  ) {
    findings.push(
      makeTestFinding({
        severity,
        file,
        line: lineNo,
        name: blockName,
        kind: "inert-assertion",
        language: profile.language,
        message: `test "${blockName}" uses an inert constant or self-comparison assertion. Fix: compare the real result with a literal expected value. Not a fix: another check that is always true.`,
      }),
    );
  }
}

function appendConditionalSummary({
  file,
  severity,
  block,
  profile: { language, skipExample = "" },
  assertionSeenCount,
  earlyReturnLine,
  allAssertionsConditional,
  findings,
}) {
  if (assertionSeenCount === 0) return;
  if (earlyReturnLine !== null) {
    findings.push(
      makeTestFinding({
        severity,
        file,
        line: earlyReturnLine,
        name: block.name,
        kind: "conditional-assertion",
        language,
        message: `test "${block.name}" can return early before reaching its first assertion. Fix: replace the early return with an assertion on its condition, or, if the test cannot run on this platform, with the test runner's conditional skip${skipExample}. Not a fix: an unconditional skip, or an exemption comment.`,
      }),
    );
  } else if (allAssertionsConditional) {
    const platformSkip =
      skipExample &&
      `, or, if the test cannot run on this platform, use the test runner's conditional skip${skipExample}`;
    findings.push(
      makeTestFinding({
        severity,
        file,
        line: block.line,
        name: block.name,
        kind: "conditional-assertion",
        language,
        message: `test "${block.name}" only executes assertions inside conditional branches. Fix: assert the condition, then assert the result outside the branch${platformSkip}. Not a fix: an always-true assertion, or an exemption comment.`,
      }),
    );
  }
}

function isGoFailureGuard(line, next) {
  if (!/^\s*if\s/u.test(line)) return false;
  const guard = /^\s*if\s+([^\s{}][^{}]*)\{\s*((?:\S.*)?)$/u.exec(line);
  if (!guard) return false;
  const condition = (guard[1] ?? "").split(";").at(-1) ?? "";
  const predicate = condition.split("||", 1)[0]?.trim() ?? "";
  if (
    !/(?:!=|==|[<>]|^!\s*[a-zA-Z_])/u.test(predicate) ||
    predicate.includes("&&") ||
    /^([\w.]+)\s*(?:!=|==|[<>]=?)\s*\1$/u.test(predicate) ||
    !/\b(?!(?:true|false|nil|__str_\w+__)\b)[A-Za-z_]\w*/u.test(predicate)
  ) {
    return false;
  }
  const firstStatement = guard[2] || next;
  return /^\s*t\.(?:Errorf?|Fatalf?|Fail(?:Now)?)\s*\(/u.test(firstStatement);
}

function pythonIndentOf(line) {
  const lead = line.slice(0, line.length - line.trimStart().length);
  return lead.length - lead.lastIndexOf("\f") - 1;
}

function nextNestedDefIndent(line, current) {
  if (line.trim() === "" || line.trimStart().startsWith("#")) return current;
  const indent = pythonIndentOf(line);
  const inside = current !== null && indent > current ? current : null;
  if (inside === null && /^\s*(?:async\s+)?def\s/u.test(line)) return indent;
  return inside;
}

function returnsAfterVisibleSkip(idx, text, { lines }, profile, { condState }) {
  if (!profile.trailingSkipRe || !condState.insideConditional) return false;
  if (!profile.earlyReturnRe.test(text)) return false;
  return profile.trailingSkipRe.test(lines.slice(0, idx).map(maskJsLiterals).join("\n"));
}

function stepNonCsharpFlowLine({
  idx,
  raw,
  text,
  masked,
  lineNo,
  block,
  profile,
  helperRe,
  state,
}) {
  const insideCallback = state.fnScope.fnDepths.length > 0 || state.insideNestedDef;
  const lineAsserts = isAssertionLine(text, profile, helperRe);
  if (
    !insideCallback &&
    !lineAsserts &&
    state.assertionSeenCount === 0 &&
    state.earlyReturnLine === null &&
    profile.earlyReturnRe.test(text)
  ) {
    state.earlyReturnLine = lineNo;
  }
  if (
    profile.language === "go" &&
    !state.condState.insideConditional &&
    isGoFailureGuard(masked, block.lines[idx + 1] ?? "")
  ) {
    state.allAssertionsConditional = false;
  }
  if (!block.carried?.[idx]) {
    state.condState = trackConditionalState({
      raw,
      masked: text,
      language: profile.language,
      startRe: profile.conditionalStartRe,
      currentDepth: state.condState.depth,
      startIndent: state.condState.startIndent,
      unbracedIf: state.condState.unbracedIf,
    });
  }
  if (lineAsserts) {
    state.assertionSeenCount += 1;
    const gated =
      state.condState.insideConditional || isInlineConditionalAssertion(text, profile, helperRe);
    if (!gated) state.allAssertionsConditional = false;
  }
}

function stepFlowLine({
  idx,
  file,
  severity,
  block,
  profile,
  helperRe,
  exemptPattern,
  state,
  findings,
}) {
  const raw = block.lines[idx] ?? "";
  const lineNo = (block.bodyLine ?? block.line) + idx;
  const text =
    profile.language === "js-ts" ? maskJsLiterals(raw) : (state.csharpCodeLines?.[idx] ?? raw);
  if (profile.language === "python" && !block.carried?.[idx]) {
    state.nestedDefIndent = nextNestedDefIndent(raw, state.nestedDefIndent);
  }
  state.insideNestedDef =
    state.nestedDefIndent !== null && pythonIndentOf(raw) > state.nestedDefIndent;
  const masked = profile.language === "go" ? maskJsLiterals(raw) : text;
  if (profile.language === "js-ts" || profile.language === "go") {
    state.fnScope = advanceFnScope(masked, idx === 0, state.fnScope, profile.language);
  }
  if (exemptPattern.test(raw)) return;
  scanSingleBodyLine({
    raw: text,
    lineNo,
    blockName: block.name,
    file,
    severity,
    profile,
    findings,
  });
  if (profile.language === "csharp") return;
  const flow = { idx, raw, text, masked, lineNo, block, profile, helperRe, state };
  if (returnsAfterVisibleSkip(idx, text, block, profile, state)) {
    flow.raw = raw.replace(profile.earlyReturnRe, "");
    flow.text = text.replace(profile.earlyReturnRe, "");
  }
  stepNonCsharpFlowLine(flow);
}

function inspectBodyFlow({ file, severity, block, profile, helperRe, exemptPattern }) {
  const findings = [];
  const state = {
    earlyReturnLine: null,
    condState: { insideConditional: false, depth: 0, startIndent: -1 },
    fnScope: { braceDepth: 0, fnDepths: [], sawFnKeyword: false },
    allAssertionsConditional: true,
    assertionSeenCount: 0,
    nestedDefIndent: null,
    insideNestedDef: false,
    csharpCodeLines: profile.language === "csharp" ? maskCsharpLines(block.lines) : null,
  };

  for (let idx = 0; idx < block.lines.length; idx += 1) {
    stepFlowLine({ idx, file, severity, block, profile, helperRe, exemptPattern, state, findings });
  }

  if (profile.language === "csharp") {
    const flow = readCsharpFlow(block.lines, [profile.assertionSignalRe, profile.mockOnlyRe]);
    state.assertionSeenCount = flow.assertions;
    state.allAssertionsConditional = !flow.alwaysAsserts;
    if (flow.returnLine !== null) {
      state.earlyReturnLine = block.line + flow.returnLine;
    }
  }

  appendConditionalSummary({
    file,
    severity,
    block,
    profile,
    assertionSeenCount: state.assertionSeenCount,
    earlyReturnLine: state.earlyReturnLine,
    allAssertionsConditional: state.allAssertionsConditional,
    findings,
  });
  return Object.freeze(findings);
}

function evaluateExtractedTestBlock({ file, severity, block, profile, helperRe, exemptPattern }) {
  if (exemptPattern.test(block.lines.join("\n"))) return Object.freeze([]);
  const counts = countNonMockAssertions(block.lines, profile, helperRe);
  if (counts.totalAssertions === 0) {
    return Object.freeze([
      makeTestFinding({
        severity,
        file,
        line: block.line,
        name: block.name,
        kind: "zero-assertion",
        language: profile.language,
        message: `test "${block.name}" contains zero assertions. Fix: compare the result with a literal expected value. Not a fix: an always-true assertion, deleting the test, or an exemption comment.`,
      }),
    ]);
  }
  const findings = [
    ...inspectBodyFlow({ file, severity, block, profile, helperRe, exemptPattern }),
  ];
  if (counts.mockOnlyAssertions > 0 && counts.mockOnlyAssertions === counts.totalAssertions) {
    findings.push(
      makeTestFinding({
        severity,
        file,
        line: block.line,
        name: block.name,
        kind: "mock-only-oracle",
        language: profile.language,
        message: `test "${block.name}" asserts only mock interactions with no state or output oracle. Fix: also assert the returned value or the changed state. Not a fix: another assertion on the mock.`,
      }),
    );
  }
  return Object.freeze(findings);
}

function scanFocusedJsTests(file, lines, severity) {
  const findings = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (EXEMPTION_RE.test(line)) continue;
    const masked = maskJsLiterals(line);
    if (/\b(?:it|test|describe)\.only\s*\(|\bf(?:it|describe)\s*\(/u.test(masked)) {
      findings.push(
        makeTestFinding({
          severity,
          file,
          line: i + 1,
          name: "focused-test",
          kind: "only-not-forbidden",
          language: "js-ts",
          message:
            "focused test modifier (`.only` / `fit` / `fdescribe`) committed in suite. Fix: remove the modifier. Not a fix: skipping the other tests.",
        }),
      );
    }
  }
  return Object.freeze(findings);
}

const TRAILING_BACKTICK_RE = /(?<!`)(?:``)*`$/u;
const STARTS_WITH_PIPE_RE = /^\s*\|(?!\|)/u;

function readPowerShellLineEnd({ code, uncommented }) {
  const isCodeEnd = /\s$/u.test(code);
  const endsInBacktick = isCodeEnd && TRAILING_BACKTICK_RE.test(uncommented);
  const endsStatement = /[;{]\s+$/u.test(code);
  return {
    text: (endsInBacktick ? uncommented.slice(0, -1) : uncommented).trim(),
    endsInPipe: code.trimEnd().endsWith("|"),
    continuesCommand: endsInBacktick && !endsStatement,
  };
}

function continuesPipeline(pipeline, { code }) {
  return pipeline.endsInPipe || pipeline.continuesCommand || STARTS_WITH_PIPE_RE.test(code);
}

function joinPowerShellPipelines(lines) {
  const joined = [...lines];
  let pipeline = null;
  for (const [index, line] of lexLines(lines.join("\n"), "powershell").entries()) {
    if (line.uncommented.trim() === "") {
      if (pipeline?.endsInPipe) continue;
      const isComment = line.comments.length > 0;
      pipeline = pipeline && isComment ? { ...pipeline, continuesCommand: false } : null;
      continue;
    }
    const { text, endsInPipe, continuesCommand } = readPowerShellLineEnd(line);
    const isContinued = pipeline !== null && continuesPipeline(pipeline, line);
    if (!isContinued) pipeline = { start: index, code: "", comments: [] };
    pipeline.code += ` ${text}`;
    pipeline.comments.push(...line.comments);
    Object.assign(pipeline, { endsInPipe, continuesCommand });
    if (isContinued) {
      joined[index] = "";
      joined[pipeline.start] = [pipeline.code, ...pipeline.comments].join(" #");
    }
  }
  return joined;
}

function scanBraceLanguageBlocks({ file, lines, severity, language, headerMatcher, helperRe }) {
  const profile = getLanguageProfile(language);
  const blockMode =
    language === "js-ts" ? "js-callback" : language === "powershell" ? "powershell" : "default";
  const findings = [];
  for (let i = 0; i < lines.length; i += 1) {
    const testName = headerMatcher(lines, i);
    if (testName === null) continue;
    const block = extractBraceBlock(lines, i, 240, blockMode);
    if (!block) continue;
    const bodyLines =
      language === "powershell" ? joinPowerShellPipelines(block.lines) : block.lines;
    findings.push(
      ...evaluateExtractedTestBlock({
        file,
        severity,
        block: { line: i + 1, name: testName, lines: bodyLines },
        profile,
        helperRe,
        exemptPattern: EXEMPTION_RE,
      }),
    );
  }
  return Object.freeze(findings);
}

function matchJsTestHeader(lines, idx) {
  const sameLine = JS_TEST_HEADER_RE.exec(lines[idx] ?? "");
  if (sameLine) return sameLine[2] ?? "anonymous";
  if (/^\s*(?:test|it)(?:\.(?:skip|only|concurrent))?\s*\(\s*$/u.test(lines[idx] ?? "")) {
    const nextLine = /^\s*(['"`])(.+?)\1\s*,/u.exec(lines[idx + 1] ?? "");
    if (nextLine) return nextLine[2] ?? "anonymous";
  }
  return null;
}

function matchCsharpTestHeader(lines, idx) {
  const prev = idx > 0 ? (lines[idx - 1] ?? "") : "";
  const line = lines[idx] ?? "";
  const hasAttr =
    /\[(?:Fact|Theory|Test|TestMethod)\b/u.test(prev) ||
    /\[(?:Fact|Theory|Test|TestMethod)\b/u.test(line);
  if (!hasAttr) return null;
  const m =
    /\b(?:public|private|internal)?\s*(?:async\s+)?(?:Task|void)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/u.exec(
      line,
    );
  return m ? (m[1] ?? "TestMethod") : null;
}

function matchGoTestHeader(lines, idx) {
  const m = /^\s*func\s+(Test(?!Main\b)[A-Za-z0-9_]*)\s*\(/u.exec(lines[idx] ?? "");
  return m ? (m[1] ?? "Test") : null;
}

function matchBashTestHeader(lines, idx) {
  const line = lines[idx] ?? "";
  const bats = /^\s*@test\s+["'](.+?)["']\s*\{/u.exec(line);
  if (bats) return bats[1] ?? "bats-test";
  const fn = /^\s*(?:function\s+)?((?:test|it)_[A-Za-z0-9_]+)\s*(?:\(\s*\))?\s*\{/u.exec(line);
  return fn ? (fn[1] ?? "bash-test") : null;
}

function matchPowerShellTestHeader(lines, idx) {
  const m = /^\s*It\s+["'](.+?)["']\s*\{/iu.exec(lines[idx] ?? "");
  return m ? (m[1] ?? "PesterTest") : null;
}

function scanPythonFile(file, lines, severity) {
  const profile = getLanguageProfile("python");
  const layout = readPythonLayout(lines);
  const helperRe = collectPythonHelperNames(layout, profile.assertionSignalRe);
  const findings = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(\s*)(?:async\s+)?def\s+(test_[A-Za-z0-9_]*)\s*\(/u.exec(lines[i] ?? "");
    if (!match) continue;
    const indent = (match[1] ?? "").length;
    const block = extractIndentedPythonBlock(layout, i, indent);
    const parameterLines = lines.slice(i + 1, block.bodyIndex);
    if (EXEMPTION_RE.test([...parameterLines, ...block.comments].join("\n"))) {
      i = block.endIndex;
      continue;
    }
    findings.push(
      ...evaluateExtractedTestBlock({
        file,
        severity,
        block: {
          line: i + 1,
          bodyLine: block.bodyIndex + 1,
          name: match[2] ?? "test",
          lines: block.lines,
          carried: block.carried,
        },
        profile,
        helperRe,
        exemptPattern: EXEMPTION_RE,
      }),
    );
    i = block.endIndex;
  }
  return Object.freeze(findings);
}

const BRACE_LANGUAGE_SCANNERS = [
  [TEST_FILE_PATTERNS.csharp, "csharp", matchCsharpTestHeader],
  [TEST_FILE_PATTERNS.go, "go", matchGoTestHeader],
  [TEST_FILE_PATTERNS.bash, "bash", matchBashTestHeader],
  [TEST_FILE_PATTERNS.powershell, "powershell", matchPowerShellTestHeader],
];

function scanFileByLanguage(file, content, severity, importedHelpers) {
  const configFindings = scanRunnerConfigFile(file, content, severity);
  if (configFindings.length > 0) return configFindings;

  const lines = content.split(/\r?\n/u);
  if (TEST_FILE_PATTERNS.js.test(file)) {
    const profile = getLanguageProfile("js-ts");
    const helperRe = jsCallPattern([
      ...collectJsHelperNames(lines, profile.assertionSignalRe),
      ...importedHelpers(file, content),
    ]);
    const blockFindings = scanBraceLanguageBlocks({
      file,
      lines,
      severity,
      language: "js-ts",
      headerMatcher: matchJsTestHeader,
      helperRe,
    });
    return Object.freeze([...blockFindings, ...scanFocusedJsTests(file, lines, severity)]);
  }
  if (TEST_FILE_PATTERNS.python.test(file)) return scanPythonFile(file, lines, severity);
  const braceMatch = BRACE_LANGUAGE_SCANNERS.find(([re]) => re.test(file));
  if (braceMatch) {
    const [, language, headerMatcher] = braceMatch;
    return scanBraceLanguageBlocks({
      file,
      lines,
      severity,
      language,
      headerMatcher,
      helperRe: null,
    });
  }
  return Object.freeze([]);
}

export function evaluateCantFailTests(
  files,
  mode = DEFAULT_RATCHETS.cantFailTests,
  repositoryFiles = files,
) {
  if (mode === "off") return Object.freeze([]);
  const severity = mode === "warn" ? "warning" : "error";
  const importedHelpers = createImportedHelperReader(
    repositoryFiles,
    getLanguageProfile("js-ts").importedAssertionRe,
  );
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (SKIPPED_PATH_RE.test(normalized)) continue;
    findings.push(...scanFileByLanguage(normalized, file.content, severity, importedHelpers));
  }
  return Object.freeze(findings);
}
