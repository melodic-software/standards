import { normalizePath, SKIPPED_PATH_RE } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { appendAll } from "./append-all.mjs";
import { EXEMPTION_RE, makeTestFinding, scanRunnerConfigFile } from "./cant-fail-configs.mjs";
import { readCsharpFlow } from "./cant-fail-csharp.mjs";
import { collectJsHelperNames, extractBraceBlock, jsCallPattern } from "./cant-fail-extractors.mjs";
import { createImportedHelperReader } from "./cant-fail-js-imports.mjs";
import { advanceFnScope, maskJsLiterals } from "./cant-fail-js-scope.mjs";
import {
  getLanguageProfile,
  isAssertionLine,
  isInlineConditionalAssertion,
  RECOMPUTED_RES,
  SELF_COMPARE_RES,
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
import { resolveSeverity } from "./workflow-yaml.mjs";

const JS_TEST_HEADER_RE =
  /^\s*(?:test|it)(?:\.(?:skip|only|concurrent))?\s*\(\s*(['"`])(.+?)\1\s*,/u;

const MAX_TEST_LINES = 1000;

function countNonMockAssertions(codeLines, profile, helperRe) {
  let totalAssertions = 0;
  let mockOnlyAssertions = 0;
  for (const text of codeLines) {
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

function scanSingleBodyLine({ text, lineNo, blockName, file, severity, profile, findings }) {
  if (RECOMPUTED_RES.some((re) => re.test(text))) {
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
    SELF_COMPARE_RES.some((re) => re.test(text)) ||
    profile.trivialAssertRe.some((re) => re.test(text))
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

function returnsAfterVisibleSkip(idx, codeLines, profile, { condState }) {
  if (!profile.trailingSkipRe || !condState.insideConditional) return false;
  if (!profile.earlyReturnRe.test(codeLines[idx] ?? "")) return false;
  return profile.trailingSkipRe.test(codeLines.slice(0, idx).join("\n"));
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
  if (profile.conditionalStartRe && !block.carried?.[idx]) {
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
    const unconditional = state.unconditionalLines?.[idx] ?? text;
    const gated =
      state.condState.insideConditional ||
      !isAssertionLine(unconditional, profile, helperRe) ||
      isInlineConditionalAssertion(unconditional, profile, helperRe);
    if (!gated) state.allAssertionsConditional = false;
  }
}

function stepFlowLine({
  idx,
  file,
  severity,
  block,
  codeLines,
  profile,
  helperRe,
  state,
  findings,
}) {
  const raw = block.lines[idx] ?? "";
  const lineNo = (block.bodyLine ?? block.line) + idx;
  const text = codeLines[idx] ?? "";
  if (profile.language === "python" && !block.carried?.[idx]) {
    state.nestedDefIndent = nextNestedDefIndent(raw, state.nestedDefIndent);
  }
  state.insideNestedDef =
    state.nestedDefIndent !== null && pythonIndentOf(raw) > state.nestedDefIndent;
  const masked = profile.language === "go" ? maskJsLiterals(raw) : text;
  if (profile.language === "js-ts" || profile.language === "go") {
    state.fnScope = advanceFnScope(masked, idx === 0, state.fnScope, profile.language);
  }
  scanSingleBodyLine({ text, lineNo, blockName: block.name, file, severity, profile, findings });
  if (profile.language === "csharp") return;
  const flow = { idx, raw, text, masked, lineNo, block, profile, helperRe, state };
  if (returnsAfterVisibleSkip(idx, codeLines, profile, state)) {
    flow.raw = raw.replace(profile.earlyReturnRe, "");
    flow.text = text.replace(profile.earlyReturnRe, "");
  }
  stepNonCsharpFlowLine(flow);
}

function inspectBodyFlow({ file, severity, block, codeLines, profile, helperRe }) {
  const findings = [];
  const state = {
    earlyReturnLine: null,
    condState: { insideConditional: false, depth: 0, startIndent: -1 },
    unconditionalLines: profile.blankConditionals?.(block.lines),
    fnScope: { braceDepth: 0, fnDepths: [], sawFnKeyword: false },
    allAssertionsConditional: true,
    assertionSeenCount: 0,
    nestedDefIndent: null,
    insideNestedDef: false,
  };

  for (let idx = 0; idx < block.lines.length; idx += 1) {
    stepFlowLine({ idx, file, severity, block, codeLines, profile, helperRe, state, findings });
  }

  if (profile.language === "csharp") {
    const flow = readCsharpFlow(codeLines, [profile.assertionSignalRe, profile.mockOnlyRe]);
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

function evaluateExtractedTestBlock({ file, severity, block, profile, helperRe }) {
  if (EXEMPTION_RE.test(block.lines.join("\n"))) return Object.freeze([]);
  const codeLines = profile.maskLines?.(block.lines) ?? block.lines;
  const counts = countNonMockAssertions(codeLines, profile, helperRe);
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
  const findings = [...inspectBodyFlow({ file, severity, block, codeLines, profile, helperRe })];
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

const JS_UNCONDITIONAL_SKIP_SAME_LINE_RE =
  /\b(?:(?:test|it|describe)\.skip|x(?:it|test|describe))\s*\(\s*__str_[a-z0-9]+__\s*,/u;
const JS_UNCONDITIONAL_SKIP_OPEN_RE =
  /\b(?:(?:test|it|describe)\.skip|x(?:it|test|describe))\s*\(\s*$/u;
const JS_UNCONDITIONAL_SKIP_NEXT_RE = /^\s*__str_[a-z0-9]+__\s*,/u;
const JS_UNCONDITIONAL_SKIP_OPTION_RE =
  /\b(?:test|it|describe)\s*\(\s*__str_[a-z0-9]+__\s*,\s*\{[^}]*\bskip\s*:\s*true\b/u;
const JS_SKIP_START_RE = /\b(?:(?:test|it|describe)(?:\.skip)?|x(?:it|test|describe))\s*\(/u;
const PY_UNCONDITIONAL_SKIP_RE = /^\s*@\s*(?:pytest\.mark\.skip|unittest\.skip)\b/u;
const CS_TEST_ATTR_START_RE = /\[(?:Fact|Theory)\s*\(/u;

function hasMultilineJsSkipOption(lexed, lines, startIndex) {
  let maskedSpan = "";
  let rawSpan = "";
  const limit = Math.min(lexed.length, startIndex + 8);
  for (let j = startIndex; j < limit; j += 1) {
    const rawLine = lines[j] ?? "";
    const maskedLine = maskJsLiterals(lexed[j]?.uncommented ?? rawLine);
    maskedSpan += `${j > startIndex ? "\n" : ""}${maskedLine}`;
    rawSpan += `${j > startIndex ? "\n" : ""}${rawLine}`;
    if (JS_UNCONDITIONAL_SKIP_OPTION_RE.test(maskedSpan)) {
      return !EXEMPTION_RE.test(rawSpan);
    }
    if (maskedLine.includes("=>") || /\bfunction\b/u.test(maskedLine)) {
      return false;
    }
  }
  return false;
}

function isUnconditionalJsSkipAt(lexed, lines, idx) {
  const line = lines[idx] ?? "";
  if (EXEMPTION_RE.test(line)) return false;
  const code = lexed[idx]?.code ?? "";
  if (!JS_SKIP_START_RE.test(code)) return false;
  const masked = maskJsLiterals(lexed[idx]?.uncommented ?? line);
  if (JS_UNCONDITIONAL_SKIP_SAME_LINE_RE.test(masked)) return true;
  if (
    JS_UNCONDITIONAL_SKIP_OPEN_RE.test(masked) &&
    JS_UNCONDITIONAL_SKIP_NEXT_RE.test(maskJsLiterals(lexed[idx + 1]?.uncommented ?? ""))
  ) {
    return true;
  }
  return hasMultilineJsSkipOption(lexed, lines, idx);
}

function scanUnconditionalJsSkips(file, content, lines, severity) {
  const lexed = lexLines(content, "js");
  const findings = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!isUnconditionalJsSkipAt(lexed, lines, i)) continue;
    findings.push(
      makeTestFinding({
        severity,
        file,
        line: i + 1,
        name: "unconditional-skip",
        kind: "unconditional-skip",
        language: "js-ts",
        message:
          "unconditional test skip committed in suite. Fix: fix the test, delete it if obsolete, or replace with a conditional skip tied to a platform or environment guard. Not a fix: leaving the test skipped unconditionally or adding an exemption comment.",
      }),
    );
  }
  return Object.freeze(findings);
}

function scanUnconditionalPythonSkips(file, layout, severity) {
  const findings = [];
  for (let i = 0; i < layout.lines.length; i += 1) {
    const raw = layout.lines[i] ?? "";
    if (EXEMPTION_RE.test(raw)) continue;
    const code = layout.code[i] ?? "";
    if (PY_UNCONDITIONAL_SKIP_RE.test(code)) {
      findings.push(
        makeTestFinding({
          severity,
          file,
          line: i + 1,
          name: "unconditional-skip",
          kind: "unconditional-skip",
          language: "python",
          message:
            "unconditional test skip decorator (`@pytest.mark.skip` / `@unittest.skip`) committed in suite. Fix: fix the test, delete it if obsolete, or replace with `@pytest.mark.skipif(...)` / `@unittest.skipIf(...)` tied to a real condition. Not a fix: leaving the test skipped unconditionally or adding an exemption comment.",
        }),
      );
    }
  }
  return Object.freeze(findings);
}

function readCsharpAttributeSpan(lexed, lines, startIndex, startOffset) {
  let combinedCode = (lexed[startIndex]?.code ?? "").slice(startOffset);
  let combinedRaw = lines[startIndex] ?? "";
  let end = startIndex;
  while (!combinedCode.includes("]") && end + 1 < lexed.length && end - startIndex < 10) {
    end += 1;
    combinedCode += `\n${lexed[end]?.code ?? ""}`;
    combinedRaw += `\n${lines[end] ?? ""}`;
  }
  const closeIdx = combinedCode.indexOf("]");
  const attrSlice = closeIdx >= 0 ? combinedCode.slice(0, closeIdx + 1) : combinedCode;
  return { attrSlice, combinedRaw };
}

function isUnconditionalCsharpSkip(attrSlice, combinedRaw) {
  return (
    !EXEMPTION_RE.test(combinedRaw) &&
    /\bSkip\s*=/u.test(attrSlice) &&
    !/\bSkip(?:Unless|When)\s*=/u.test(attrSlice)
  );
}

function scanUnconditionalCsharpSkips(file, content, lines, severity) {
  const lexed = lexLines(content, "csharp");
  const findings = [];
  for (let i = 0; i < lexed.length; i += 1) {
    const startMatch = CS_TEST_ATTR_START_RE.exec(lexed[i]?.code ?? "");
    if (!startMatch) continue;
    const { attrSlice, combinedRaw } = readCsharpAttributeSpan(lexed, lines, i, startMatch.index);
    if (!isUnconditionalCsharpSkip(attrSlice, combinedRaw)) continue;
    findings.push(
      makeTestFinding({
        severity,
        file,
        line: i + 1,
        name: "unconditional-skip",
        kind: "unconditional-skip",
        language: "csharp",
        message:
          "unconditional xUnit `Skip = ...` attribute committed in suite. Fix: fix the test, delete it if obsolete, or guard it with `SkipUnless = ...` / `SkipWhen = ...`. Not a fix: leaving `Skip = ...` unconditional or adding an exemption comment.",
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
    appendAll(pipeline.comments, line.comments);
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
    const block = extractBraceBlock(lines, i, MAX_TEST_LINES, blockMode);
    if (!block) continue;
    const bodyLines =
      language === "powershell" ? joinPowerShellPipelines(block.lines) : block.lines;
    findings.push(
      evaluateExtractedTestBlock({
        file,
        severity,
        block: { line: i + 1, name: testName, lines: bodyLines },
        profile,
        helperRe,
      }),
    );
  }
  return Object.freeze(findings.flat());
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
      evaluateExtractedTestBlock({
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
      }),
    );
    i = block.endIndex;
  }
  return Object.freeze([
    ...findings.flat(),
    ...scanUnconditionalPythonSkips(file, layout, severity),
  ]);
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
    return Object.freeze([
      ...blockFindings,
      ...scanFocusedJsTests(file, lines, severity),
      ...scanUnconditionalJsSkips(file, content, lines, severity),
    ]);
  }
  if (TEST_FILE_PATTERNS.python.test(file)) return scanPythonFile(file, lines, severity);
  const braceMatch = BRACE_LANGUAGE_SCANNERS.find(([re]) => re.test(file));
  if (braceMatch) {
    const [, language, headerMatcher] = braceMatch;
    const blockFindings = scanBraceLanguageBlocks({
      file,
      lines,
      severity,
      language,
      headerMatcher,
      helperRe: null,
    });
    if (language === "csharp") {
      return Object.freeze([
        ...blockFindings,
        ...scanUnconditionalCsharpSkips(file, content, lines, severity),
      ]);
    }
    return blockFindings;
  }
  return Object.freeze([]);
}

export function evaluateCantFailTests(
  files,
  mode = DEFAULT_RATCHETS.cantFailTests,
  repositoryFiles = files,
) {
  if (mode === "off") return Object.freeze([]);
  const severity = resolveSeverity(mode);
  const importedHelpers = createImportedHelperReader(
    repositoryFiles,
    getLanguageProfile("js-ts").importedAssertionRe,
  );
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (SKIPPED_PATH_RE.test(normalized)) continue;
    findings.push(scanFileByLanguage(normalized, file.content, severity, importedHelpers));
  }
  return Object.freeze(findings.flat());
}
