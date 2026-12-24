import { isRegexStart, maskJsLiterals, skipJsRegexLiteral } from "./cant-fail-js-scope.mjs";

function escapeRegexLiteral(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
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

function stepInsideBlockComment(ch, next, col, state) {
  if (state.mode === "powershell") {
    if (ch === "#" && next === ">") {
      state.inBlockComment = false;
      return col + 1;
    }
    return col;
  }
  if (ch === "*" && next === "/") {
    state.inBlockComment = false;
    return col + 1;
  }
  return col;
}

function stepPowerShellQuote(line, col, state) {
  const ch = line[col] ?? "";
  if (state.quote === '"' && ch === "`" && col + 1 < line.length) return col + 1;
  if (state.quote === "'" && ch === "'" && line[col + 1] === "'") return col + 1;
  if (ch === state.quote) state.quote = "";
  return col;
}

function stepBacktickQuote(line, col, state) {
  const ch = line[col] ?? "";
  const isJsMode = state.mode === "js-callback" || state.mode === "js-function";
  if (isJsMode && ch === "\\" && col + 1 < line.length) return col + 1;
  if (isJsMode && ch === "$" && line[col + 1] === "{") {
    state.templateExprDepths.push(0);
    state.quote = "";
    return col + 1;
  }
  if (ch === "`") state.quote = "";
  return col;
}

function stepInsideQuote(line, col, state) {
  if (state.mode === "powershell") return stepPowerShellQuote(line, col, state);
  if (state.quote === "`") return stepBacktickQuote(line, col, state);
  const ch = line[col] ?? "";
  if (ch === "\\" && col + 1 < line.length) return col + 1;
  if (ch === state.quote) state.quote = "";
  return col;
}

function stepInsideQuoteComment(line, col, state) {
  if (state.inBlockComment) {
    return stepInsideBlockComment(line[col] ?? "", line[col + 1] ?? "", col, state);
  }
  if (state.quote !== "") return stepInsideQuote(line, col, state);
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

function isPowerShellTokenStart(line, col) {
  if (col === 0) return true;
  return /[\s;(){}|,=]/u.test(line[col - 1] ?? "");
}

function stepPowerShellCodeChar(line, col, state) {
  const ch = line[col] ?? "";
  const next = line[col + 1] ?? "";
  if (ch === "<" && next === "#" && isPowerShellTokenStart(line, col)) {
    state.inBlockComment = true;
    return col + 1;
  }
  if (ch === "#" && isPowerShellTokenStart(line, col)) return line.length;
  if (ch === "`") {
    if (line.slice(col + 1).trim().length === 0) return line.length;
    return col + 1;
  }
  if (ch === "'" || ch === '"') {
    state.quote = ch;
    return col;
  }
  if (ch === "{") {
    state.depth += 1;
    state.foundOpen = true;
  } else if (ch === "}" && state.foundOpen) {
    state.depth -= 1;
  }
  return col;
}

function clearPreBodyTokenFlags(state) {
  if (!state.foundOpen && state.templateExprDepths.length === 0) {
    state.atArgStart = false;
    state.justClosedParen = false;
  }
}

function maybeMarkArrowExpression(ch, state) {
  const waitingForArrowBody =
    !state.foundOpen &&
    state.templateExprDepths.length === 0 &&
    state.mode === "js-callback" &&
    state.sawArrow;
  if (waitingForArrowBody && ch !== "{" && !/\s/u.test(ch)) {
    state.sawArrow = false;
    state.sawArrowExpression = true;
  }
}

function stepLiteralOrRegexStart(line, col, isJsMode, state) {
  const ch = line[col] ?? "";
  if (ch === "'" || ch === '"' || ch === "`") {
    clearPreBodyTokenFlags(state);
    state.quote = ch;
    return col;
  }
  if (isJsMode && ch === "/" && isRegexStart(line, col)) {
    clearPreBodyTokenFlags(state);
    return skipJsRegexLiteral(line, col);
  }
  return null;
}

function stepCodeChar(line, col, state) {
  if (state.mode === "powershell") return stepPowerShellCodeChar(line, col, state);
  const ch = line[col] ?? "";
  const next = line[col + 1] ?? "";
  const isJsMode = state.mode === "js-callback" || state.mode === "js-function";
  if (ch === "/" && next === "/") return line.length;
  if (ch === "/" && next === "*") {
    state.inBlockComment = true;
    return col + 1;
  }
  maybeMarkArrowExpression(ch, state);
  const literalCol = stepLiteralOrRegexStart(line, col, isJsMode, state);
  if (literalCol !== null) return literalCol;
  if (state.templateExprDepths.length > 0) {
    stepTemplateExprBrace(ch, state);
    return col;
  }
  if (!state.foundOpen && isJsMode) return stepJsPreBodyChar(line, col, state);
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

export function extractBraceBlock(lines, startIndex, maxLines = 240, mode = "default") {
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

function readMaskedCode(lines) {
  return lines.map(maskJsLiterals).join("\n");
}

export function collectJsHelperNames(lines, assertionRe, readCode = readMaskedCode) {
  const names = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m =
      /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<|\()/u.exec(
        lines[i] ?? "",
      );
    if (!m) continue;
    const block = extractBraceBlock(lines, i, 120, "js-function");
    if (block && assertionRe.test(readCode(block.lines))) {
      names.push(m[1] ?? "");
    }
  }
  return names;
}

export function jsCallPattern(names) {
  if (names.length === 0) return null;
  return new RegExp(
    `(?<![\\w$]|(?<!\\.)\\.)(?:${names.map(escapeRegexLiteral).join("|")})\\s*\\(`,
    "u",
  );
}
