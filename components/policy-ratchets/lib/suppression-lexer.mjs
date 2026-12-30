import { appendAll } from "./append-all.mjs";
import { isRegexStart, skipJsRegexLiteral } from "./cant-fail-js-scope.mjs";

const quote = (open, options = {}) => ({
  open,
  close: open,
  escapeMark: "\\",
  isMultiline: false,
  codeStart: "",
  ...options,
});
const DOUBLE = quote('"');
const SINGLE = quote("'");
const RAW_SINGLE = quote("'", { escapeMark: "" });
const TRIPLE_QUOTES = ['"""', "'''"].map((mark) => quote(mark, { isMultiline: true }));
const TEMPLATE = quote("`", { isMultiline: true, codeStart: "${", codeEnd: "}" });
const SHELL_QUOTES = [
  quote("$'", { close: "'", isMultiline: true }),
  quote('"', { isMultiline: true, codeStart: "$(", codeEnd: ")", quotedStart: "'$('" }),
  quote("'", { escapeMark: "", isMultiline: true }),
];
const fixedMarks = (open, close) => (line, at) =>
  line.startsWith(open, at) ? { open, close } : null;
const C_BLOCK_COMMENT = fixedMarks("/*", "*/");
const MARKUP_COMMENT = fixedMarks("<!--", "-->");
const LUA_BLOCK_OPEN = /--\[(=*)\[/uy;
const SLASH = { mark: "//", separator: /(?<=\S)\s+\/\//u };
const HASH = { mark: "#", separator: /#+/u };
const SPACED_HASH = { ...HASH, precededBy: /\s/u };
const LEADING_SEMICOLON = { mark: ";", separator: /;+/u, opensLine: true };

function luaBlockMarks(line, at) {
  LUA_BLOCK_OPEN.lastIndex = at;
  const [open, level] = LUA_BLOCK_OPEN.exec(line) ?? [];
  return open ? { open, close: `]${level}]` } : null;
}

const LANGUAGES = {
  js: {
    quotes: [TEMPLATE, DOUBLE, SINGLE],
    comments: [SLASH],
    block: C_BLOCK_COMMENT,
    hasRegexLiterals: true,
  },
  css: { quotes: [DOUBLE, SINGLE], comments: [], block: C_BLOCK_COMMENT },
  python: { quotes: [...TRIPLE_QUOTES, DOUBLE, SINGLE], comments: [HASH] },
  shell: {
    quotes: SHELL_QUOTES,
    comments: [{ ...HASH, precededBy: /[\s;|&(]/u }],
    codeEscape: "\\",
    hasHeredocs: true,
  },
  csharp: { quotes: [DOUBLE, SINGLE], comments: [SLASH], block: C_BLOCK_COMMENT },
  java: { quotes: [DOUBLE, SINGLE], comments: [SLASH], block: C_BLOCK_COMMENT },
  go: {
    quotes: [quote("`", { escapeMark: "", isMultiline: true }), DOUBLE, SINGLE],
    comments: [SLASH],
    block: C_BLOCK_COMMENT,
  },
  powershell: {
    quotes: [
      quote('@"', { close: '"@', escapeMark: "", isMultiline: true }),
      quote("@'", { close: "'@", escapeMark: "", isMultiline: true }),
      quote('"', { escapeMark: "`", isMultiline: true }),
      quote("'", { escapeMark: "", isMultiline: true }),
    ],
    comments: [HASH],
    block: fixedMarks("<#", "#>"),
    codeEscape: "`",
  },
  ruby: {
    quotes: [quote('"', { isMultiline: true }), quote("'", { isMultiline: true })],
    comments: [HASH],
    codeEscape: "\\",
  },
  lua: {
    quotes: [DOUBLE, SINGLE],
    comments: [{ mark: "--", separator: /(?<=\S)\s+--/u }],
    block: luaBlockMarks,
  },
  gdscript: { quotes: [...TRIPLE_QUOTES, DOUBLE, SINGLE], comments: [HASH] },
  sql: {
    quotes: [
      quote("'", { escapeMark: "", isMultiline: true }),
      quote('"', { escapeMark: "", isMultiline: true }),
    ],
    comments: [{ mark: "--", separator: /(?<=\S)\s+--/u }],
    block: C_BLOCK_COMMENT,
  },
  wgsl: { quotes: [], comments: [SLASH], block: C_BLOCK_COMMENT },
  yaml: { quotes: [DOUBLE, RAW_SINGLE], comments: [SPACED_HASH], quotesStartScalars: true },
  toml: { quotes: [...TRIPLE_QUOTES, DOUBLE, RAW_SINGLE], comments: [HASH] },
  hcl: { quotes: [DOUBLE], comments: [HASH, SLASH], block: C_BLOCK_COMMENT },
  dockerfile: { quotes: [DOUBLE, SINGLE], comments: [SPACED_HASH], quotesStartScalars: true },
  list: { quotes: [], comments: [SPACED_HASH] },
  analyzerConfig: { quotes: [], comments: [SPACED_HASH, LEADING_SEMICOLON] },
  xml: { quotes: [], comments: [], block: MARKUP_COMMENT },
  plainText: { quotes: [], comments: [] },
};

const SCALAR_STARTERS = new Set(["", ":", "-", "[", "{", ","]);
const REGEX_CONTEXT_LENGTH = 32;
const HEREDOC_RE = /(?<!<)<<(-?)[ \t]*(["'\\]?)([A-Za-z_]\w*)/gu;
const FENCE_RE = /^\s*(`{3,}|~{3,})/u;
const TAG_REST = String.raw`(?:=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$))|[^>])*(?:>|$)`;
const KIND_BY_TAG = { script: "js", style: "css", textarea: "plainText", title: "plainText" };
const SELF_CLOSED = String.raw`(?<=(?<!=\s*[^\s"'>]*)/\s*>)`;
const PAGE_PART_RE = new RegExp(
  String.raw`(?<comment><!--[^]*?(?:-->|$))|<(?<name>${Object.keys(KIND_BY_TAG).join("|")})(?![\w-])${TAG_REST}(?:${SELF_CLOSED}|(?<content>[^]*?)(?=</\k<name>|$))|</?[a-z]${TAG_REST}`,
  "giu",
);

function startsCode(line, at, { codeStart, quotedStart }) {
  if (!codeStart || !line.startsWith(codeStart, at)) return false;
  return !quotedStart || !line.startsWith(quotedStart, at - 1);
}

function findClose(line, from, openQuote) {
  const { close, escapeMark } = openQuote;
  for (let at = from; at < line.length; at += 1) {
    if (line.startsWith(close, at) || startsCode(line, at, openQuote)) return at;
    if (escapeMark && line[at] === escapeMark) at += 1;
  }
  return -1;
}

function readString(cursor, openQuote, from) {
  const end = findClose(cursor.line, from, openQuote);
  if (end >= 0) {
    const isClosed = cursor.line.startsWith(openQuote.close, end);
    const mark = isClosed ? openQuote.close : openQuote.codeStart;
    if (!isClosed) cursor.state.nestedCode.push({ openQuote, depth: 0 });
    cursor.code += " ".repeat(end - from) + mark;
    cursor.at = end + mark.length;
    return;
  }
  cursor.at = cursor.line.length;
  if (openQuote.isMultiline) cursor.state.openString = openQuote;
}

function leaveOut(cursor, end) {
  cursor.uncommented += `${cursor.line.slice(cursor.codeFrom, cursor.at)} `;
  if (end < cursor.line.length) cursor.code += " ".repeat(end - cursor.at);
  cursor.at = end;
  cursor.codeFrom = end;
}

function readBlockComment(cursor, close, from) {
  const end = cursor.line.indexOf(close, from);
  cursor.comments.push(cursor.line.slice(from, end < 0 ? undefined : end));
  leaveOut(cursor, end < 0 ? cursor.line.length : end + close.length);
  cursor.state.openBlock = end < 0 ? close : "";
}

function resumeOpenToken(cursor) {
  const { openString, openBlock } = cursor.state;
  if (openBlock) {
    readBlockComment(cursor, openBlock, 0);
  } else if (openString) {
    cursor.state.openString = null;
    readString(cursor, openString, 0);
  }
}

function startBlockComment(cursor, block) {
  const marks = block?.(cursor.line, cursor.at);
  if (!marks) return false;
  readBlockComment(cursor, marks.close, cursor.at + marks.open.length);
  return true;
}

function startLineComment(cursor, { comments }) {
  const { line, at } = cursor;
  const comment = comments.find(
    ({ mark, precededBy, opensLine }) =>
      line.startsWith(mark, at) &&
      (!precededBy || at === 0 || precededBy.test(line[at - 1])) &&
      (!opensLine || line.slice(0, at).trim() === ""),
  );
  if (!comment) return false;
  const parts = line.slice(at + comment.mark.length).split(comment.separator);
  for (const part of parts) cursor.comments.push(part);
  leaveOut(cursor, line.length);
  return true;
}

function startString(cursor, { quotes, quotesStartScalars }) {
  const { line, at } = cursor;
  const openQuote = quotes.find(({ open }) => line.startsWith(open, at));
  if (!openQuote) return false;
  const before = line.slice(0, at).trimEnd().slice(-1);
  if (quotesStartScalars && !SCALAR_STARTERS.has(before)) return false;
  cursor.code += openQuote.open;
  readString(cursor, openQuote, at + openQuote.open.length);
  return true;
}

function skipRegexLiteral(cursor, { hasRegexLiterals }) {
  const { line, at } = cursor;
  if (!hasRegexLiterals || line[at] !== "/") return false;
  const before = line.slice(Math.max(at - REGEX_CONTEXT_LENGTH, 0), at);
  if (!isRegexStart(before, before.length)) return false;
  const end = skipJsRegexLiteral(line, at);
  cursor.code += " ".repeat(end - at + 1);
  cursor.at = end + 1;
  return true;
}

function skipEscape(cursor, { codeEscape }) {
  if (!codeEscape || cursor.line[cursor.at] !== codeEscape) return false;
  cursor.code += "  ";
  cursor.at += 2;
  return true;
}

function leaveNestedCode(cursor) {
  const nested = cursor.state.nestedCode.at(-1);
  if (!nested) return false;
  const { codeStart, codeEnd } = nested.openQuote;
  const character = cursor.line[cursor.at];
  if (character !== codeStart.at(-1) && character !== codeEnd) return false;
  cursor.code += character;
  cursor.at += 1;
  nested.depth += character === codeEnd ? -1 : 1;
  if (nested.depth >= 0) return true;
  cursor.state.nestedCode.pop();
  readString(cursor, nested.openQuote, cursor.at);
  return true;
}

function readToken(cursor, language) {
  const isRead =
    leaveNestedCode(cursor) ||
    skipEscape(cursor, language) ||
    startBlockComment(cursor, language.block) ||
    startLineComment(cursor, language) ||
    startString(cursor, language) ||
    skipRegexLiteral(cursor, language);
  if (isRead) return;
  cursor.code += cursor.line[cursor.at];
  cursor.at += 1;
}

function startLine(line, state) {
  const cursor = { line, state, at: 0, code: "", comments: [], codeFrom: 0, uncommented: "" };
  resumeOpenToken(cursor);
  return cursor;
}

function finishLine({ line, code, comments, codeFrom, uncommented }) {
  return { code, comments, uncommented: uncommented + line.slice(codeFrom) };
}

function readCodeLine(line, language, state) {
  const cursor = startLine(line, state);
  while (cursor.at < line.length) readToken(cursor, language);
  return finishLine(cursor);
}

function findHeredocs(line, code) {
  return [...line.matchAll(HEREDOC_RE)]
    .filter(({ index }) => code.startsWith("<<", index))
    .map(
      ([, dash, , word]) =>
        (text) =>
          (dash ? text.replace(/^\t+/u, "") : text) === word,
    );
}

function skipHeredocs(rawLines, index, code) {
  let last = index;
  for (const isEnd of findHeredocs(rawLines[index], code)) {
    const end = rawLines.findIndex((text, at) => at > last && isEnd(text));
    if (end > last) last = end;
  }
  return last;
}

function skipCodeSpan(cursor) {
  const run = /^`+/u.exec(cursor.line.slice(cursor.at))?.[0];
  if (!run) return false;
  const close = cursor.line.indexOf(run, cursor.at + run.length);
  cursor.at = close < 0 ? cursor.at + run.length : close + run.length;
  cursor.code += run;
  return true;
}

function readMarkdownLine(line, state) {
  const [, fence] = FENCE_RE.exec(line) ?? [];
  if (state.fence) {
    if (fence?.startsWith(state.fence)) state.fence = "";
    return { code: "", comments: [], uncommented: line };
  }
  if (fence && !state.openBlock) {
    state.fence = fence;
    return { code: "", comments: [], uncommented: line };
  }
  const cursor = startLine(line, state);
  while (cursor.at < line.length) {
    if (skipCodeSpan(cursor) || startBlockComment(cursor, MARKUP_COMMENT)) continue;
    cursor.code += line[cursor.at];
    cursor.at += 1;
  }
  return finishLine(cursor);
}

function splitPage(text) {
  const parts = [];
  let from = 0;
  for (const { 0: match, index, groups } of text.matchAll(PAGE_PART_RE)) {
    const { comment, name, content } = groups;
    const part = comment ?? content;
    if (!part) continue;
    const end = index + match.length;
    const start = end - part.length;
    parts.push(
      [text.slice(from, start), "plainText"],
      [part, comment ? "xml" : KIND_BY_TAG[name.toLowerCase()]],
    );
    from = end;
  }
  return [...parts, [text.slice(from), "plainText"]];
}

function lexPage(page) {
  const lines = [{ code: "", comments: [], uncommented: "" }];
  for (const [text, kind] of splitPage(page)) {
    const [rest, ...next] = lexLines(text, kind);
    const last = lines.at(-1);
    last.code += rest.code;
    appendAll(last.comments, rest.comments);
    last.uncommented += rest.uncommented;
    for (const line of next) lines.push(line);
  }
  return lines;
}

export function lexLines(text, kind) {
  if (kind === "html") return lexPage(text);
  const rawLines = text.split(/\r?\n/u);
  const state = { openString: null, openBlock: "", fence: "", nestedCode: [] };
  if (kind === "markdown") return rawLines.map((line) => readMarkdownLine(line, state));
  const language = LANGUAGES[kind];
  const lines = [];
  while (lines.length < rawLines.length) {
    const index = lines.length;
    const line = readCodeLine(rawLines[index], language, state);
    lines.push(line);
    if (!language.hasHeredocs) continue;
    const last = skipHeredocs(rawLines, index, line.code);
    while (lines.length <= last) {
      const rawLine = rawLines[lines.length];
      lines.push({ code: rawLine, comments: [], uncommented: rawLine });
    }
  }
  return lines;
}

export function commentRunAbove(lines, index, isBoundary = () => false) {
  const run = [];
  for (let at = index - 1; at >= 0; at -= 1) {
    const { code, comments } = lines[at];
    if (code.trim() !== "" || comments.length === 0 || isBoundary(at)) break;
    run.unshift(comments.join(" "));
  }
  return run.join(" ");
}
