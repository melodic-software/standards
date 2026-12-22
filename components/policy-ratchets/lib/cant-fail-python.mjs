const PY_DEFINITION_RE = /^\s*(?:async\s+def|def|class)\s/u;

function escapeRegexLiteral(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function isPythonFormattedString(line, col) {
  const prefix = /(?:^|\W)([A-Za-z]{1,2})$/u.exec(line.slice(Math.max(0, col - 3), col));
  return /^(?:f|t|rf|fr|rt|tr)$/iu.test(prefix?.[1] ?? "");
}

function blankTextRanges(line, text, end) {
  if (text.length === 0) return line.slice(0, end);
  let out = "";
  let at = 0;
  for (let k = 0; k < text.length && at < end; k += 2) {
    const from = Math.min(text[k] ?? 0, end);
    const to = Math.min(text[k + 1] ?? 0, end);
    out += line.slice(at, from) + " ".repeat(Math.max(0, to - from));
    at = Math.max(at, to);
  }
  return out + line.slice(at, end);
}

function stepPythonStringChar(line, col, state) {
  const ch = line[col] ?? "";
  if (state.formatted && ch === "{") {
    if (line[col + 1] === "{" && !state.fields.at(-1)?.spec) return col + 1;
    state.fields.push({ quote: state.quote, depth: state.depth, spec: false });
    state.quote = "";
    state.text.push(state.textFrom, col + 1);
    return col;
  }
  if (ch === "}" && state.fields.at(-1)?.spec) {
    state.fields.pop();
    return col;
  }
  if (!line.startsWith(state.quote, col)) return col;
  const endCol = col + state.quote.length - 1;
  state.quote = "";
  state.text.push(state.textFrom, endCol + 1);
  return endCol;
}

function stepPythonFieldDelimiter(ch, col, state) {
  const field = state.fields.at(-1);
  if (field?.depth !== state.depth) return false;
  if (ch === ":") {
    field.spec = true;
    state.quote = field.quote;
    state.formatted = true;
    state.textFrom = col;
    return true;
  }
  if (ch === "}") {
    state.quote = state.fields.pop()?.quote ?? "";
    state.formatted = true;
    state.textFrom = col;
    return true;
  }
  return false;
}

function stepPythonCodeChar(line, col, state) {
  const ch = line[col] ?? "";
  if (ch === "#") {
    state.codeEnd = col;
    return line.length;
  }
  if (ch === "'" || ch === '"') {
    state.quote = line.startsWith(ch.repeat(3), col) ? ch.repeat(3) : ch;
    state.formatted = isPythonFormattedString(line, col);
    state.textFrom = col;
    return col + state.quote.length - 1;
  }
  if (stepPythonFieldDelimiter(ch, col, state)) return col;
  if (ch === "(" || ch === "[" || ch === "{") state.depth += 1;
  else if (ch === ")" || ch === "]" || ch === "}") state.depth -= 1;
  return col;
}

function stepPythonLine(line, state) {
  let joinsNextLine = false;
  state.codeEnd = line.length;
  state.text = [];
  state.textFrom = state.quote === "" ? -1 : 0;
  for (let col = 0; col < line.length; col += 1) {
    const ch = line[col] ?? "";
    const next = line[col + 1];
    const beforeBrace = state.formatted && (next === "{" || next === "}");
    if (ch === "\\" && !(state.quote !== "" && beforeBrace)) {
      joinsNextLine = col === line.length - 1;
      col += 1;
    } else if (state.quote === "") {
      col = stepPythonCodeChar(line, col, state);
    } else {
      col = stepPythonStringChar(line, col, state);
    }
  }
  if (state.quote !== "") state.text.push(state.textFrom, line.length);
  return joinsNextLine;
}

export function readPythonLayout(lines) {
  const unbalanced = { lines, continued: [], code: [], comment: [] };
  const continued = [];
  const code = [];
  const comment = [];
  const state = {
    fields: [],
    depth: 0,
    quote: "",
    formatted: false,
    text: [],
    textFrom: -1,
    codeEnd: 0,
  };
  for (const line of lines) {
    const isContinued = state.quote !== "" || state.depth > 0 || state.fields.length > 0;
    if (isContinued && state.quote === "" && PY_DEFINITION_RE.test(line)) return unbalanced;
    continued.push(isContinued);
    const joinsNextLine = stepPythonLine(line, state);
    if (state.quote.length === 1 && !joinsNextLine) return unbalanced;
    code.push(blankTextRanges(line, state.text, state.codeEnd));
    comment.push(line.slice(state.codeEnd));
  }
  return state.quote === "" && state.depth === 0 && state.fields.length === 0
    ? { lines, continued, code, comment }
    : unbalanced;
}

function isDedentedPythonStatement(line, defIndent) {
  const trimmed = line.trim();
  if (trimmed === "" || trimmed.startsWith("#")) return false;
  return line.length - line.trimStart().length <= defIndent;
}

function isCarriedRow(layout, embedded, row) {
  return !embedded && (layout.continued[row] ?? false);
}

function appendPythonBlockRow(layout, row, asCode, acc) {
  acc.bodyLines.push(asCode ? (layout.code[row] ?? "") : (layout.lines[row] ?? ""));
  if (asCode) acc.comments.push(layout.comment[row] ?? "");
}

export function extractIndentedPythonBlock(layout, startIndex, defIndent) {
  const embedded = layout.continued[startIndex] ?? false;
  let bodyIndex = startIndex + 1;
  while (isCarriedRow(layout, embedded, bodyIndex)) bodyIndex += 1;
  const acc = { bodyLines: [], carried: [], comments: [] };
  let pastDedent = false;
  for (let row = bodyIndex; row < layout.lines.length; row += 1) {
    const isCarried = isCarriedRow(layout, embedded, row);
    if (isDedentedPythonStatement(layout.lines[row] ?? "", defIndent)) {
      if (!isCarried) break;
      pastDedent = true;
    }
    acc.carried.push(isCarried);
    appendPythonBlockRow(layout, row, pastDedent && isCarried, acc);
  }
  return {
    lines: acc.bodyLines,
    carried: acc.carried,
    comments: acc.comments,
    bodyIndex,
    endIndex: Math.max(startIndex, bodyIndex + acc.bodyLines.length - 1),
  };
}

function firstAtMost(values) {
  let size = 1;
  while (size < values.length) size *= 2;
  const tree = new Float64Array(2 * size).fill(Number.POSITIVE_INFINITY);
  values.forEach((value, row) => {
    tree[size + row] = value;
  });
  for (let node = size - 1; node > 0; node -= 1) {
    tree[node] = Math.min(tree[2 * node] ?? 0, tree[2 * node + 1] ?? 0);
  }
  const find = (node, lo, hi, query) => {
    if (hi <= query.from || (tree[node] ?? 0) > query.limit) return values.length;
    if (hi - lo === 1) return lo;
    const mid = (lo + hi) / 2;
    const left = find(2 * node, lo, mid, query);
    return left < values.length ? left : find(2 * node + 1, mid, hi, query);
  };
  return (from, limit) => find(1, 0, size, { from, limit });
}

export function blockAssertionReader(layout, assertionRe) {
  const rows = layout.lines.length;
  const continued = [];
  const statementIndents = [];
  const codeAsserts = new Int32Array(rows + 1);
  for (let row = 0; row < rows; row += 1) {
    const line = layout.lines[row] ?? "";
    const trimmed = line.trim();
    const isContinued = layout.continued[row] ?? false;
    const indent =
      trimmed !== "" && !trimmed.startsWith("#")
        ? line.length - line.trimStart().length
        : Number.POSITIVE_INFINITY;
    const codeLine = layout.code[row] ?? line;
    continued.push(isContinued);
    statementIndents.push(isContinued ? Number.POSITIVE_INFINITY : indent);
    codeAsserts[row + 1] = (codeAsserts[row] ?? 0) + (assertionRe.test(codeLine) ? 1 : 0);
  }
  const statementRow = firstAtMost(statementIndents);
  const anyIn = (counts, from, to) => to > from && (counts[to] ?? 0) > (counts[from] ?? 0);
  return (startIndex, defIndent) => {
    let bodyIndex = startIndex + 1;
    while (continued[bodyIndex]) bodyIndex += 1;
    const end = statementRow(bodyIndex, defIndent);
    return anyIn(codeAsserts, bodyIndex, end);
  };
}

export function collectPythonHelperNames(layout, assertionRe) {
  const names = [];
  const blockAsserts = blockAssertionReader(layout, assertionRe);
  for (let i = 0; i < layout.lines.length; i += 1) {
    if (layout.continued[i]) continue;
    const codeLine = layout.code[i] ?? layout.lines[i] ?? "";
    const m = /^(\s*)(?:async\s+)?def\s+(?!test_)([A-Za-z_][A-Za-z0-9_]*)\s*\(/u.exec(codeLine);
    if (!m) continue;
    if (blockAsserts(i, (m[1] ?? "").length)) {
      names.push(escapeRegexLiteral(m[2] ?? ""));
    }
  }
  return names.length > 0 ? new RegExp(`\\b(?:${names.join("|")})\\s*\\(`, "u") : null;
}

export { collectPythonHelperNames as collectPythonHelperPattern };
