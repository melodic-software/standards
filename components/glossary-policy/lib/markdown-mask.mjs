const MAX_INDENT_SPACES = 3;
const TAB_WIDTH = 4;
const HTML_COMMENT_OPEN = "<!--";
const HTML_COMMENT_CLOSE = "-->";
const HTML_COMMENT_CLOSE_SEARCH_OFFSET = 2;
const BLOCK_INDENT_SUPPRESS = "    ";
export const INLINE_COMMENT_BOUNDARY = "\uE002";

export const LINE_KIND = Object.freeze({
  IGNORED: "ignored",
  BLANK: "blank",
  ATX: "atx",
  CONTENT: "content",
});

const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/u;
const BLOCK_COMMENT_OPEN_RE = /^[ ]{0,3}<!--/u;
const FRONTMATTER_OPEN_RE = /^\uFEFF?---[ \t]*$/u;
const FRONTMATTER_CLOSE_RE = /^(?:---|\.\.\.)[ \t]*$/u;
const FRONTMATTER_KEY_RE = /^[A-Za-z0-9_.-]+[ \t]*:/u;
const FRONTMATTER_LINE_RE = /^(?:[A-Za-z0-9_.-]+[ \t]*:|[ \t]+|-[ \t]+|#(?![#])|$)/u;
const ASCII_PUNCTUATION_RE = /^[!"#$%&'()*+,-./:;<=>?@[\\\]^_`{|}~]$/u;
const BLANK_LINE_RE = /^[ \t]*$/u;
export const HEADING_RE = /^[ ]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/u;
const EMPTY_ATX_HEADING_RE = /^[ ]{0,3}#{1,6}[ \t]*$/u;
export const SETEXT_UNDERLINE_RE = /^[ ]{0,3}(=+|-+)[ \t]*$/u;
export const THEMATIC_BREAK_RE = /^[ ]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/u;
export const BLOCK_QUOTE_RE = /^[ ]{0,3}>/u;
export const UNORDERED_LIST_ITEM_RE = /^[ ]{0,3}[-+*](?:[ \t]+|$)/u;
const UNORDERED_LIST_INTERRUPT_RE = /^[ ]{0,3}[-+*][ \t]+\S/u;
export const ORDERED_LIST_ITEM_RE = /^[ ]{0,3}\d{1,9}[.)](?:[ \t]+|$)/u;
const ORDERED_LIST_INTERRUPT_RE = /^[ ]{0,3}1[.)][ \t]+\S/u;
const LIST_ITEM_PREFIX_RE = /^([ ]{0,3}(?:[-+*]|\d{1,9}[.)]))([ \t]+|$)/u;
export const INDENTED_CODE_RE = /^(?:[ ]{4}|\t)/u;
export const HTML_BLOCK_START_RE =
  /^[ ]{0,3}(?:<!DOCTYPE\b|<!\[CDATA\[|<\?|<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$))/iu;
const TYPE1_HTML_BLOCK_START_RE = /^[ ]{0,3}<(?:pre|script|style|textarea)(?:[ \t>]|$)/iu;
const TYPE1_HTML_BLOCK_CLOSE_RE = /<\/(?:pre|script|style|textarea)>/iu;

export function isParagraphInterruptingBlock(line) {
  return (
    BLOCK_QUOTE_RE.test(line) ||
    UNORDERED_LIST_INTERRUPT_RE.test(line) ||
    ORDERED_LIST_INTERRUPT_RE.test(line) ||
    HTML_BLOCK_START_RE.test(line)
  );
}

function findFrontmatterEndLine(lines) {
  if (lines.length < 2 || !FRONTMATTER_OPEN_RE.test(lines[0])) {
    return -1;
  }
  let hasYamlKey = false;
  for (let idx = 1; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (FRONTMATTER_CLOSE_RE.test(line)) {
      return idx === 1 || hasYamlKey ? idx : -1;
    }
    if (!FRONTMATTER_LINE_RE.test(line)) {
      return -1;
    }
    if (FRONTMATTER_KEY_RE.test(line)) {
      hasYamlKey = true;
    }
  }
  return -1;
}

function matchFenceOpen(line) {
  const openMatch = FENCE_OPEN_RE.exec(line);
  if (!openMatch) {
    return null;
  }
  const fenceChar = openMatch[1][0];
  if (fenceChar === "`" && line.slice(openMatch[0].length).includes("`")) {
    return null;
  }
  return { fenceChar, fenceLength: openMatch[1].length };
}

function isFenceClose(line, fenceChar, fenceLength) {
  let pos = 0;
  while (pos < line.length && pos < MAX_INDENT_SPACES && line[pos] === " ") {
    pos += 1;
  }
  let count = 0;
  while (pos + count < line.length && line[pos + count] === fenceChar) {
    count += 1;
  }
  return count >= fenceLength && BLANK_LINE_RE.test(line.slice(pos + count));
}

function countRun(line, start, char) {
  let count = 0;
  while (line[start + count] === char) {
    count += 1;
  }
  return count;
}

function findClosingBackticks(line, searchStart, tickCount) {
  let pos = searchStart;
  while (pos < line.length) {
    if (line[pos] !== "`") {
      pos += 1;
      continue;
    }
    const run = countRun(line, pos, "`");
    if (run === tickCount) {
      return pos + run;
    }
    pos += run;
  }
  return -1;
}

function countChar(text, start, end, target) {
  let count = 0;
  for (let idx = start; idx < end; idx += 1) {
    if (text[idx] === target) {
      count += 1;
    }
  }
  return count;
}

function hasContentBeforeLineEnd(text, start) {
  let pos = start;
  while (pos < text.length && text[pos] !== "\n") {
    if (text[pos] !== " " && text[pos] !== "\t") {
      return true;
    }
    pos += 1;
  }
  return false;
}

function consumeInlineComment(text, pos, preserveCommentBoundary = false) {
  const closeIdx = text.indexOf(HTML_COMMENT_CLOSE, pos + HTML_COMMENT_CLOSE_SEARCH_OFFSET);
  if (closeIdx === -1) {
    return { replacement: HTML_COMMENT_OPEN, nextPos: pos + HTML_COMMENT_OPEN.length };
  }
  const commentEnd = closeIdx + HTML_COMMENT_CLOSE.length;
  const spannedNewlines = countChar(text, pos, commentEnd, "\n");
  if (spannedNewlines === 0) {
    return {
      replacement: preserveCommentBoundary ? INLINE_COMMENT_BOUNDARY : "",
      nextPos: commentEnd,
    };
  }
  const prefix = hasContentBeforeLineEnd(text, commentEnd) ? BLOCK_INDENT_SUPPRESS : "";
  return { replacement: `${"\n".repeat(spannedNewlines)}${prefix}`, nextPos: commentEnd };
}

export function maskInlineInText(text, { preserveCommentBoundary = false } = {}) {
  if (!text.includes(HTML_COMMENT_OPEN)) {
    return text;
  }
  let out = "";
  let pos = 0;

  while (pos < text.length) {
    const ch = text[pos];
    if (ch === "\\" && pos + 1 < text.length && ASCII_PUNCTUATION_RE.test(text[pos + 1])) {
      out += text.slice(pos, pos + 2);
      pos += 2;
      continue;
    }
    if (ch === "`") {
      const tickCount = countRun(text, pos, "`");
      const end = findClosingBackticks(text, pos + tickCount, tickCount);
      const nextPos = end === -1 ? pos + tickCount : end;
      out += text.slice(pos, nextPos);
      pos = nextPos;
      continue;
    }
    if (text.startsWith(HTML_COMMENT_OPEN, pos)) {
      const consumed = consumeInlineComment(text, pos, preserveCommentBoundary);
      out += consumed.replacement;
      pos = consumed.nextPos;
      continue;
    }
    out += ch;
    pos += 1;
  }

  return out;
}

function blockCommentStaysOpen(line, searchFrom) {
  const firstClose = line.indexOf(HTML_COMMENT_CLOSE, searchFrom);
  if (firstClose === -1) {
    return true;
  }
  const lastClose = line.lastIndexOf(HTML_COMMENT_CLOSE);
  return line.indexOf(HTML_COMMENT_OPEN, lastClose + HTML_COMMENT_CLOSE.length) !== -1;
}

function leadingIndent(line) {
  let width = 0;
  for (let idx = 0; idx < line.length; idx += 1) {
    const ch = line[idx];
    if (ch === " ") {
      width += 1;
    } else if (ch === "\t") {
      width += TAB_WIDTH - (width % TAB_WIDTH);
    } else {
      break;
    }
  }
  return width;
}

function matchListItemContentIndent(line) {
  const match = LIST_ITEM_PREFIX_RE.exec(line);
  if (!match) {
    return null;
  }
  const markerEnd = match[1].length;
  const spacer = match[2].length;
  return spacer > 0 ? leadingIndent(`${" ".repeat(markerEnd)}${match[2]}`) : markerEnd + 1;
}

function maybeExitListScope(line, state) {
  if (state.listContentIndent === null) {
    return;
  }
  if (leadingIndent(line) < state.listContentIndent) {
    state.listContentIndent = null;
  }
}

function flushParagraphBuffer(state) {
  if (state.paragraphBuffer.length === 0) {
    return;
  }
  const maskedText = maskInlineInText(state.paragraphBuffer.join("\n"), {
    preserveCommentBoundary: state.preserveCommentBoundary,
  });
  const maskedChunk = maskedText.split("\n");
  for (const maskedLine of maskedChunk) {
    state.masked.push(maskedLine);
    state.kinds.push(LINE_KIND.CONTENT);
  }
  state.paragraphBuffer = [];
}

function appendParagraphLine(line, state) {
  if (state.paragraphBuffer.length > 0 && isParagraphInterruptingBlock(line)) {
    flushParagraphBuffer(state);
  }
  const itemIndent = matchListItemContentIndent(line);
  if (itemIndent !== null) {
    state.listContentIndent =
      state.listContentIndent === null ? itemIndent : Math.min(state.listContentIndent, itemIndent);
  } else if (state.paragraphBuffer.length === 0) {
    maybeExitListScope(line, state);
  }
  state.paragraphBuffer.push(line);
}

function processNonIgnoredLine(line, state) {
  if (BLANK_LINE_RE.test(line)) {
    flushParagraphBuffer(state);
    state.inBlankTerminatedHtmlBlock = false;
    state.masked.push("");
    state.kinds.push(LINE_KIND.BLANK);
    return;
  }
  if (
    state.paragraphBuffer.length === 0 &&
    state.listContentIndent === null &&
    INDENTED_CODE_RE.test(line)
  ) {
    state.masked.push("");
    state.kinds.push(LINE_KIND.IGNORED);
    return;
  }
  const fence = matchFenceOpen(line);
  if (fence) {
    flushParagraphBuffer(state);
    maybeExitListScope(line, state);
    state.inBlankTerminatedHtmlBlock = false;
    state.fenceChar = fence.fenceChar;
    state.fenceLength = fence.fenceLength;
    state.masked.push("");
    state.kinds.push(LINE_KIND.IGNORED);
    return;
  }
  if (BLOCK_COMMENT_OPEN_RE.test(line)) {
    flushParagraphBuffer(state);
    maybeExitListScope(line, state);
    state.inBlankTerminatedHtmlBlock = false;
    const openIdx = line.indexOf(HTML_COMMENT_OPEN);
    state.inBlockComment = blockCommentStaysOpen(line, openIdx + HTML_COMMENT_CLOSE_SEARCH_OFFSET);
    state.masked.push("");
    state.kinds.push(LINE_KIND.IGNORED);
    return;
  }
  if (!state.inBlankTerminatedHtmlBlock && TYPE1_HTML_BLOCK_START_RE.test(line)) {
    flushParagraphBuffer(state);
    maybeExitListScope(line, state);
    state.inType1HtmlBlock = !TYPE1_HTML_BLOCK_CLOSE_RE.test(line);
    state.masked.push("");
    state.kinds.push(LINE_KIND.IGNORED);
    return;
  }
  if (HEADING_RE.test(line) || EMPTY_ATX_HEADING_RE.test(line)) {
    flushParagraphBuffer(state);
    maybeExitListScope(line, state);
    state.inBlankTerminatedHtmlBlock = false;
    state.masked.push(
      maskInlineInText(line, { preserveCommentBoundary: state.preserveCommentBoundary }),
    );
    state.kinds.push(LINE_KIND.ATX);
    return;
  }
  if (
    THEMATIC_BREAK_RE.test(line) &&
    (state.paragraphBuffer.length === 0 || !SETEXT_UNDERLINE_RE.test(line))
  ) {
    flushParagraphBuffer(state);
    maybeExitListScope(line, state);
    state.inBlankTerminatedHtmlBlock = false;
    state.masked.push(line);
    state.kinds.push(LINE_KIND.CONTENT);
    return;
  }
  if (HTML_BLOCK_START_RE.test(line)) {
    state.inBlankTerminatedHtmlBlock = true;
  }
  appendParagraphLine(line, state);
}

function consumeActiveBlockLine(line, idx, state, fencedLines) {
  if (state.fenceChar !== "") {
    fencedLines.add(idx);
    if (isFenceClose(line, state.fenceChar, state.fenceLength)) {
      state.fenceChar = "";
      state.fenceLength = 0;
    }
    state.masked.push("");
    state.kinds.push(LINE_KIND.IGNORED);
    return true;
  }
  if (state.inBlockComment) {
    state.inBlockComment = blockCommentStaysOpen(line, 0);
    state.masked.push("");
    state.kinds.push(LINE_KIND.IGNORED);
    return true;
  }
  if (state.inType1HtmlBlock) {
    if (TYPE1_HTML_BLOCK_CLOSE_RE.test(line)) {
      state.inType1HtmlBlock = false;
    }
    state.masked.push("");
    state.kinds.push(LINE_KIND.IGNORED);
    return true;
  }
  return false;
}

export function analyzeMarkdownLines(text, { preserveCommentBoundary = false } = {}) {
  const fencedLines = new Set();
  const rawLines = text.split(/\r?\n/u);
  const frontmatterEnd = findFrontmatterEndLine(rawLines);
  const state = {
    masked: [],
    kinds: [],
    paragraphBuffer: [],
    fenceChar: "",
    fenceLength: 0,
    inBlockComment: false,
    inType1HtmlBlock: false,
    inBlankTerminatedHtmlBlock: false,
    listContentIndent: null,
    preserveCommentBoundary,
  };

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    if (idx <= frontmatterEnd) {
      state.masked.push("");
      state.kinds.push(LINE_KIND.IGNORED);
      continue;
    }
    const line = rawLines[idx];
    if (consumeActiveBlockLine(line, idx, state, fencedLines)) {
      continue;
    }
    processNonIgnoredLine(line, state);
    if (state.fenceChar !== "") fencedLines.add(idx);
  }

  flushParagraphBuffer(state);
  return { rawLines, maskedLines: state.masked, kinds: state.kinds, fencedLines };
}

export function maskIgnoredMarkdown(text) {
  return analyzeMarkdownLines(text).maskedLines;
}
