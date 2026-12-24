const REGEX_PRECEDER_RE = /(?:^|[([,=:!?&|;{}~+-]|\b(?:return|throw|case))\s*$/u;

const JS_FN_HEADER_RE =
  /(?:\bfunction\b[^{;]*|=>\s*|(?:^|[;{},\s])(?!(?:if|for|while|switch|catch|else|try|finally|return|throw|new)\b)(?:async\s+)?[A-Za-z_$][A-Za-z0-9_$]*\s*\([^)]*\)\s*(?::\s*[^{;]+)?)$/u;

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

function stepTemplateExprChar(line, col, state) {
  const ch = line[col] ?? "";
  if (state.innerQuote === "") {
    if (ch === "'" || ch === '"' || ch === "`") state.innerQuote = ch;
    else if (ch === "{") state.exprDepth += 1;
    else if (ch === "}") state.exprDepth -= 1;
    return col;
  }
  if (ch === "\\" && col + 1 < line.length) return col + 1;
  if (ch === state.innerQuote) state.innerQuote = "";
  return col;
}

function stepTemplateBodyChar(line, col, state) {
  const ch = line[col] ?? "";
  if (ch === "\\" && col + 1 < line.length) {
    state.buf += ch + (line[col + 1] ?? "");
    return { col: col + 1, closed: false };
  }
  if (ch === "$" && line[col + 1] === "{") {
    state.hasInterpolation = true;
    state.exprDepth = 1;
    return { col: col + 1, closed: false };
  }
  if (ch === "`") return { col, closed: true };
  state.buf += ch;
  return { col, closed: false };
}

function readTemplateLiteral(line, openIndex, tagged) {
  const state = { buf: "", hasInterpolation: false, exprDepth: 0, innerQuote: "" };
  for (let col = openIndex + 1; col < line.length; col += 1) {
    if (state.exprDepth > 0) {
      col = stepTemplateExprChar(line, col, state);
      continue;
    }
    const step = stepTemplateBodyChar(line, col, state);
    col = step.col;
    if (step.closed) {
      const placeholder =
        tagged || state.hasInterpolation
          ? ` __tpl_${openIndex}__`
          : `__str_${hashText(state.buf)}__`;
      return { placeholder, endIndex: col };
    }
  }
  return { placeholder: "", endIndex: line.length - 1 };
}

export function maskJsLiterals(line) {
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

export function skipJsRegexLiteral(line, startCol) {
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

export function isRegexStart(line, slashCol) {
  return REGEX_PRECEDER_RE.test(line.slice(0, slashCol));
}

function popExitedFnScopes(fnDepths, braceDepth) {
  while (fnDepths.length > 0) {
    const topDepth = fnDepths[fnDepths.length - 1] ?? 0;
    if (braceDepth >= topDepth) break;
    fnDepths.pop();
  }
}

function stepFnScopeOpenBrace(masked, col, isHeaderLine, language, next) {
  next.braceDepth += 1;
  const prefix = masked.slice(Math.max(0, col - 120), col);
  const jsHeader = language === "js-ts" && JS_FN_HEADER_RE.test(prefix);
  if (!isHeaderLine && (next.sawFnKeyword || jsHeader)) {
    next.fnDepths.push(next.braceDepth);
  }
  next.sawFnKeyword = false;
}

export function advanceFnScope(masked, isHeaderLine, state, language) {
  const keyword = language === "go" ? /\bfunc\s*\(/u : /\bfunction\b/u;
  const next = {
    braceDepth: state.braceDepth,
    fnDepths: [...state.fnDepths],
    sawFnKeyword: state.sawFnKeyword || (!isHeaderLine && keyword.test(masked)),
  };
  for (let col = 0; col < masked.length; col += 1) {
    const ch = masked[col] ?? "";
    if (language === "js-ts" && ch === "/" && isRegexStart(masked, col)) {
      col = skipJsRegexLiteral(masked, col);
      continue;
    }
    if (ch === "{") stepFnScopeOpenBrace(masked, col, isHeaderLine, language, next);
    else if (ch === "}") {
      next.braceDepth = Math.max(0, next.braceDepth - 1);
      popExitedFnScopes(next.fnDepths, next.braceDepth);
    } else if (ch === ";") {
      next.sawFnKeyword = false;
    }
  }
  return next;
}

const JS_WORD_RE = /[\p{ID_Continue}$]+/uy;
const LABELED_JUMP_RE = /(?:break|continue)[ \t]+[\p{ID_Start}$_]/uy;
const LOOP_WORDS = new Set(["do", "for", "while"]);
const HEADER_WORDS = new Set(["catch", "for", "if", "switch", "while", "with"]);
const BLOCK_WORDS = new Set([...HEADER_WORDS, "do", "else", "finally", "try"]);
const CONDITIONAL_WORDS = new Set(["catch", "else", "finally", "if"]);
const FUNCTION_BODY = "function body";
const PLAIN_NAME = "name";
const JOINED_TOKENS = new Set(["=>", "process."]);

function newLevel(bracket, opener) {
  return {
    bracket,
    opener,
    jumpTarget: "",
    awaitsFunctionBody: false,
    storesArrow: false,
    declaresReturnType: false,
  };
}

function newUnbracedIf() {
  return {
    phase: "inside",
    openLiteral: "",
    previous: "",
    openDoLoops: 0,
    levels: [newLevel("", "")],
  };
}

function matchesAt(re, line, col) {
  re.lastIndex = col;
  return re.exec(line)?.[0] ?? "";
}

function skipOpenLiteral(line, startCol, state) {
  if (state.openLiteral === "/*") {
    const end = line.indexOf("*/", startCol);
    if (end === -1) return line.length;
    state.openLiteral = "";
    return end + 1;
  }
  for (let col = startCol; col < line.length; col += 1) {
    if (line[col] === "\\") col += 1;
    else if (line[col] === "`") {
      state.openLiteral = "";
      state.previous = PLAIN_NAME;
      return col;
    } else if (line.startsWith("${", col)) {
      state.openLiteral = "";
      state.previous = "{";
      state.levels.push(newLevel("${", ""));
      return col + 1;
    }
  }
  return line.length;
}

function startsRegex(line, col, previous) {
  if (line[col] !== "/") return false;
  return previous === "=>" || BLOCK_WORDS.has(previous) || isRegexStart(line, col);
}

function skipLiteralStart(line, col, state) {
  const ch = line[col] ?? "";
  if (line.startsWith("//", col)) return line.length;
  if (line.startsWith("/*", col)) {
    state.openLiteral = "/*";
    return col + 1;
  }
  if (ch === "`") {
    state.openLiteral = ch;
    return col;
  }
  if (ch === "'" || ch === '"') {
    state.previous = PLAIN_NAME;
    return readQuotedLiteral(line, col, ch).endIndex;
  }
  if (startsRegex(line, col, state.previous)) {
    const end = skipJsRegexLiteral(line, col);
    if (end === col) return null;
    state.previous = PLAIN_NAME;
    return end;
  }
  return null;
}

function leavesEnclosingBlock(word, line, col, { levels, previous }) {
  if (levels.some(({ opener }) => opener === FUNCTION_BODY)) return false;
  if (previous.endsWith(".")) return word === "exit" && previous === "process.";
  if (word === "return") return true;
  if (word !== "break" && word !== "continue") return false;
  const staysInside = levels.some(
    ({ jumpTarget }) => LOOP_WORDS.has(jumpTarget) || (word === "break" && jumpTarget === "switch"),
  );
  return !staysInside || matchesAt(LABELED_JUMP_RE, line, col) !== "";
}

function phaseAfterEnd(word, state) {
  if (word === "while" && state.openDoLoops > 0) {
    state.openDoLoops -= 1;
    return "inside";
  }
  return CONDITIONAL_WORDS.has(word) ? "inside" : "outside";
}

function stepIfWord(word, line, col, state) {
  if (state.phase === "ended") state.phase = phaseAfterEnd(word, state);
  if (state.phase === "outside") return;
  if (leavesEnclosingBlock(word, line, col, state)) state.phase = "block left";
  if (state.previous.endsWith(".")) {
    state.previous = PLAIN_NAME;
    return;
  }
  const level = state.levels.at(-1);
  if (word === "do" && state.levels.length === 1) state.openDoLoops += 1;
  if (LOOP_WORDS.has(word) || (word === "switch" && level.jumpTarget === "")) {
    level.jumpTarget = word;
  }
  level.awaitsFunctionBody ||= word === "function";
  if (word !== "await" || state.previous !== "for") state.previous = word;
}

function endStatement(state) {
  state.levels.at(-1).jumpTarget = "";
  if (state.levels.length === 1 && state.phase === "inside") state.phase = "ended";
}

function openBracket(bracket, state) {
  const level = state.levels.at(-1);
  const opensFunction =
    bracket === "{" && (level.awaitsFunctionBody || ["=>", ")"].includes(state.previous));
  if (opensFunction) level.awaitsFunctionBody = false;
  state.levels.push(newLevel(bracket, opensFunction ? FUNCTION_BODY : state.previous));
}

function closeBracket(bracket, state) {
  if (state.levels.length === 1) {
    state.phase = state.phase === "block left" ? "ended" : "outside";
    return;
  }
  const { bracket: opened, opener } = state.levels.pop();
  if (opened === "${") state.openLiteral = "`";
  state.previous = bracket === ")" && HEADER_WORDS.has(opener) ? opener : bracket;
  if (bracket === "}" && BLOCK_WORDS.has(opener)) endStatement(state);
}

function stepIfPunctuation(ch, state) {
  if (")]}".includes(ch)) {
    closeBracket(ch, state);
    return;
  }
  if (state.phase === "ended") state.phase = "outside";
  if ("([{".includes(ch)) openBracket(ch, state);
  if (ch === ";") endStatement(state);
  const joined = state.previous + ch;
  state.previous = JOINED_TOKENS.has(joined) ? joined : ch;
}

function stepIfToken(line, col, state) {
  if (state.openLiteral !== "") return skipOpenLiteral(line, col, state);
  if (/\s/u.test(line[col] ?? "")) return col;
  const word = matchesAt(JS_WORD_RE, line, col);
  if (word !== "") {
    stepIfWord(word, line, col, state);
    return col + word.length - 1;
  }
  const literalEnd = skipLiteralStart(line, col, state);
  if (literalEnd !== null) return literalEnd;
  stepIfPunctuation(line[col] ?? "", state);
  return col;
}

function resultAtLineEnd(state, insideConditional) {
  if (state.phase === "block left") {
    const openBlocks = state.levels.filter(({ bracket }) => bracket === "{").length;
    return { insideConditional: true, depth: 1 + openBlocks, unbracedIf: null };
  }
  const isInside = insideConditional || state.phase === "inside";
  return { insideConditional: isInside, depth: 0, unbracedIf: state };
}

export function advanceUnbracedIf(line, previous) {
  const state = previous ?? newUnbracedIf();
  let insideConditional = false;
  for (let col = 0; col < line.length; col += 1) {
    col = stepIfToken(line, col, state);
    if (state.phase === "outside") return { insideConditional, depth: 0, unbracedIf: null };
    insideConditional ||= state.phase !== "ended";
  }
  return resultAtLineEnd(state, insideConditional);
}

function isStoredFunction({ opener, storesArrow }, index, levels) {
  if (storesArrow) return true;
  return index > 1 && opener === FUNCTION_BODY && levels[index - 1].bracket !== "(";
}

function trackStoredFunction(ch, { levels, previous }) {
  const level = levels.at(-1);
  if (ch === ";" || ch === ",") {
    level.storesArrow = false;
    level.declaresReturnType = false;
  }
  if (previous === "=>" && level.bracket !== "(" && !/[\s{]/u.test(ch)) level.storesArrow = true;
  if (previous === ")" && ch === ":") level.declaresReturnType = true;
}

function openTypedFunctionBody(typeEnd, declaringLevel, { levels }) {
  if (!declaringLevel.declaresReturnType || typeEnd === ":") return;
  declaringLevel.declaresReturnType = false;
  levels.at(-1).opener = FUNCTION_BODY;
}

function stepCodeToken(line, start, state) {
  const ch = line[start] ?? "";
  const { previous } = state;
  const level = state.levels.at(-1);
  trackStoredFunction(ch, state);
  const end = stepIfToken(line, start, state);
  if (ch === "{") openTypedFunctionBody(previous, level, state);
  const runsOnCall = !state.levels.some(isStoredFunction);
  return { end, code: runsOnCall ? line.slice(start, end + 1) : "" };
}

export function readCodeRunByCall(functionLines) {
  const state = newUnbracedIf();
  let codeRun = "";
  for (const line of functionLines) {
    for (let col = 0; col < line.length; col += 1) {
      if (state.openLiteral !== "" || /["'`/]/u.test(line[col] ?? "")) {
        col = stepIfToken(line, col, state);
      } else {
        const { end, code } = stepCodeToken(line, col, state);
        codeRun += code;
        col = end;
      }
    }
    codeRun += "\n";
  }
  return codeRun;
}
