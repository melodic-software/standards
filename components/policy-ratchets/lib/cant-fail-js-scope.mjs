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
