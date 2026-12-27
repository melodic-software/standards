const MAX_INDENT_SPACES = 3;
const TAB_WIDTH = 4;
const HTML_COMMENT_OPEN = "<!--";
const HTML_COMMENT_CLOSE = "-->";
const HTML_COMMENT_CLOSE_SEARCH_OFFSET = 2;
const BLOCK_INDENT_SUPPRESS = "    ";
const INLINE_COMMENT_BOUNDARY = "\uE002";

const LINE_KIND = Object.freeze({
  IGNORED: "ignored",
  BLANK: "blank",
  ATX: "atx",
  CONTENT: "content",
});

export const HEADING_STYLE = Object.freeze({
  ATX: "atx",
  SETEXT: "setext",
});

const SETEXT_LEVEL = Object.freeze({
  "=": 1,
  "-": 2,
});

const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/u;
const BLOCK_COMMENT_OPEN_RE = /^[ ]{0,3}<!--/u;
const FRONTMATTER_OPEN_RE = /^\uFEFF?---[ \t]*$/u;
const FRONTMATTER_CLOSE_RE = /^(?:---|\.\.\.)[ \t]*$/u;
const FRONTMATTER_KEY_RE = /^[A-Za-z0-9_.-]+[ \t]*:/u;
const FRONTMATTER_LINE_RE = /^(?:[A-Za-z0-9_.-]+[ \t]*:|[ \t]+|-[ \t]+|#(?![#])|$)/u;
const ASCII_PUNCTUATION_RE = /^[!"#$%&'()*+,-./:;<=>?@[\\\]^_`{|}~]$/u;
const BLANK_LINE_RE = /^[ \t]*$/u;
const HEADING_RE = /^[ ]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/u;
const EMPTY_ATX_HEADING_RE = /^[ ]{0,3}#{1,6}[ \t]*$/u;
const SETEXT_UNDERLINE_RE = /^[ ]{0,3}(=+|-+)[ \t]*$/u;
const THEMATIC_BREAK_RE = /^[ ]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/u;
const BLOCK_QUOTE_RE = /^[ ]{0,3}>/u;
const UNORDERED_LIST_ITEM_RE = /^[ ]{0,3}[-+*](?:[ \t]+|$)/u;
const UNORDERED_LIST_INTERRUPT_RE = /^[ ]{0,3}[-+*][ \t]+\S/u;
const ORDERED_LIST_ITEM_RE = /^[ ]{0,3}\d{1,9}[.)](?:[ \t]+|$)/u;
const ORDERED_LIST_INTERRUPT_RE = /^[ ]{0,3}1[.)][ \t]+\S/u;
const LIST_ITEM_PREFIX_RE = /^([ ]{0,3}(?:[-+*]|\d{1,9}[.)]))([ \t]+|$)/u;
const INDENTED_CODE_RE = /^(?:[ ]{4}|\t)/u;
const GFM_TABLE_SEPARATOR_RE =
  /^[ ]{0,3}(?:\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?|\|\s*:?-+:?\s*\|)[ \t]*$/u;
const HTML_BLOCK_START_RE =
  /^[ ]{0,3}(?:<!DOCTYPE\b|<!\[CDATA\[|<\?|<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$))/iu;
const TYPE1_HTML_BLOCK_START_RE = /^[ ]{0,3}<(?:pre|script|style|textarea)(?:[ \t>]|$)/iu;
const TYPE1_HTML_BLOCK_CLOSE_RE = /<\/(?:pre|script|style|textarea)>/iu;
const LINK_REF_DEF_RE =
  /^[ ]{0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]+)>|(\S+))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/u;
const FULL_OR_COLLAPSED_REF_RE = /(!?)\[([^\]\n]+)\]\[([^\]\n]*)\]/gu;
const SHORTCUT_REF_RE = /(!?)\[([^\]\n]+)\](?![\s]*[(:[])/gu;
const INLINE_CODE_RE = /`+[^`\n]*`+/gu;
const EXTERNAL_SCHEME_RE = /^(?:https?:|mailto:|tel:|data:|javascript:)/iu;

const STRONG_STAR_RE = /\*\*(\S(?:[^*]*?\S)?)\*\*/gu;
const EM_STAR_RE = /\*(\S(?:[^*]*?\S)?)\*/gu;
const STRIKE_RE = /~~(\S(?:[^~]*?\S)?)~~/gu;
const STRONG_UNDER_RE = /(^|[^\p{L}\p{N}_])__(\S(?:[\s\S]*?\S)?)__(?=$|[^\p{L}\p{N}_])/gu;
const EM_UNDER_RE = /(^|[^\p{L}\p{N}_])_(\S(?:[\s\S]*?\S)?)_(?=$|[^\p{L}\p{N}_])/gu;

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

function maskInlineInText(text, { preserveCommentBoundary = false } = {}) {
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

function analyzeMarkdownLines(text, { preserveCommentBoundary = false } = {}) {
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
    if (state.fenceChar !== "") {
      if (isFenceClose(line, state.fenceChar, state.fenceLength)) {
        state.fenceChar = "";
        state.fenceLength = 0;
      }
      state.masked.push("");
      state.kinds.push(LINE_KIND.IGNORED);
      continue;
    }
    if (state.inBlockComment) {
      state.inBlockComment = blockCommentStaysOpen(line, 0);
      state.masked.push("");
      state.kinds.push(LINE_KIND.IGNORED);
      continue;
    }
    if (state.inType1HtmlBlock) {
      if (TYPE1_HTML_BLOCK_CLOSE_RE.test(line)) {
        state.inType1HtmlBlock = false;
      }
      state.masked.push("");
      state.kinds.push(LINE_KIND.IGNORED);
      continue;
    }
    processNonIgnoredLine(line, state);
  }

  flushParagraphBuffer(state);
  return { rawLines, maskedLines: state.masked, kinds: state.kinds };
}

export function maskIgnoredMarkdown(text) {
  return analyzeMarkdownLines(text).maskedLines;
}

function skipHorizontalSpace(line, start) {
  let pos = start;
  while (pos < line.length && (line[pos] === " " || line[pos] === "\t")) {
    pos += 1;
  }
  return pos;
}

function scanBareDestination(line, start) {
  let pos = start;
  let depth = 0;
  while (pos < line.length) {
    const ch = line[pos];
    if (ch === " " || ch === "\t" || (ch === ")" && depth === 0)) {
      break;
    }
    if (ch === "\\" && pos + 1 < line.length) {
      pos += 2;
      continue;
    }
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
    }
    pos += 1;
  }
  return depth === 0 && pos > start ? { rawTarget: line.slice(start, pos), nextPos: pos } : null;
}

function skipOptionalTitle(line, start) {
  const quote = line[start];
  if (quote !== '"' && quote !== "'" && quote !== "(") {
    return start;
  }
  const closing = quote === "(" ? ")" : quote;
  let pos = start + 1;
  while (pos < line.length) {
    if (line[pos] === "\\" && pos + 1 < line.length) {
      pos += 2;
      continue;
    }
    if (line[pos] === closing) {
      return pos + 1;
    }
    pos += 1;
  }
  return -1;
}

function parseInlineDestination(line, openParenIndex) {
  let pos = skipHorizontalSpace(line, openParenIndex + 1);
  let rawTarget = "";

  if (line[pos] === "<") {
    const closeAngle = line.indexOf(">", pos + 1);
    if (closeAngle === -1) {
      return null;
    }
    rawTarget = line.slice(pos + 1, closeAngle).trim();
    pos = closeAngle + 1;
  } else {
    const scanned = scanBareDestination(line, pos);
    if (scanned === null) {
      return null;
    }
    rawTarget = scanned.rawTarget;
    pos = scanned.nextPos;
  }

  const afterSpace = skipHorizontalSpace(line, pos);
  if (afterSpace > pos) {
    const afterTitle = skipOptionalTitle(line, afterSpace);
    if (afterTitle === -1) {
      return null;
    }
    pos = skipHorizontalSpace(line, afterTitle);
  }
  if (line[pos] !== ")") {
    return null;
  }
  return { rawTarget, endIndex: pos + 1 };
}

function replaceInlineLinks(line, onMatch) {
  let out = "";
  let pos = 0;

  while (pos < line.length) {
    const openBracket = line.indexOf("[", pos);
    if (openBracket === -1) {
      out += line.slice(pos);
      break;
    }
    const isImage = openBracket > pos && line[openBracket - 1] === "!";
    const matchStart = isImage ? openBracket - 1 : openBracket;
    const closeBracket = line.indexOf("]", openBracket + 1);
    if (closeBracket === -1 || line[closeBracket + 1] !== "(") {
      out += line.slice(pos, openBracket + 1);
      pos = openBracket + 1;
      continue;
    }
    const parsed = parseInlineDestination(line, closeBracket + 1);
    if (parsed === null) {
      out += line.slice(pos, openBracket + 1);
      pos = openBracket + 1;
      continue;
    }
    const label = line.slice(openBracket + 1, closeBracket);
    out += line.slice(pos, matchStart);
    out += onMatch({
      isImage,
      label,
      rawTarget: parsed.rawTarget,
      length: parsed.endIndex - matchStart,
    });
    pos = parsed.endIndex;
  }
  return out;
}

function stripEmphasisDelimiters(text) {
  let result = text;
  let previous = "";
  while (result !== previous) {
    previous = result;
    result = result
      .replace(STRONG_STAR_RE, "$1")
      .replace(EM_STAR_RE, "$1")
      .replace(STRIKE_RE, "$1")
      .replace(STRONG_UNDER_RE, "$1$2")
      .replace(EM_UNDER_RE, "$1$2");
  }
  return result;
}

export function stripInlineMarkdown(text) {
  const withoutComments = maskInlineInText(text);
  const codeSpans = [];
  const protectedCode = withoutComments.replace(/`([^`]+)`/gu, (_, inner) => {
    const token = `\uE000CODE${codeSpans.length}\uE001`;
    codeSpans.push(inner);
    return token;
  });

  const withoutInlineLinks = replaceInlineLinks(protectedCode, ({ label }) => label);
  const withoutLinksAndHtml = withoutInlineLinks
    .replace(/!\[([^\]]*)\]\[[^\]]*\]/gu, "$1")
    .replace(/\[([^\]]*)\]\[[^\]]*\]/gu, "$1")
    .replace(/<\/?[A-Za-z][^>]*>/gu, "");

  const withoutEmphasis = stripEmphasisDelimiters(withoutLinksAndHtml);
  const restored = withoutEmphasis.replace(
    /\uE000CODE(\d+)\uE001/gu,
    (_, index) => codeSpans[Number(index)] ?? "",
  );
  return restored.trim();
}

export function githubHeadingSlug(headingText) {
  const plain = stripInlineMarkdown(headingText).toLowerCase();
  const stripped = plain.replace(/[^\p{L}\p{N}\s_-]/gu, "");
  return stripped.replace(/ /gu, "-");
}

function createSlugger() {
  const counts = new Map();
  return function slug(headingText) {
    const base = githubHeadingSlug(headingText);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen}`;
  };
}

function isParagraphInterruptingBlock(line) {
  return (
    BLOCK_QUOTE_RE.test(line) ||
    UNORDERED_LIST_INTERRUPT_RE.test(line) ||
    ORDERED_LIST_INTERRUPT_RE.test(line) ||
    HTML_BLOCK_START_RE.test(line)
  );
}

function isNonParagraphBlockStart(line) {
  return (
    BLOCK_QUOTE_RE.test(line) ||
    UNORDERED_LIST_ITEM_RE.test(line) ||
    ORDERED_LIST_ITEM_RE.test(line) ||
    HTML_BLOCK_START_RE.test(line)
  );
}

function createHeadingRecord({ level, rawText, line, style, slug }) {
  return {
    level,
    rawText,
    text: stripInlineMarkdown(rawText),
    slug: slug(rawText),
    line,
    style,
  };
}

function updateParagraphState(rawLine, maskedLine, lineNumber, state) {
  if (state.inNonParagraphBlock) {
    return;
  }
  if (state.paragraphLines.length === 0) {
    if (INDENTED_CODE_RE.test(rawLine) || LINK_REF_DEF_RE.test(rawLine)) {
      return;
    }
    if (isNonParagraphBlockStart(rawLine)) {
      state.inNonParagraphBlock = true;
      return;
    }
    state.paragraphLines = [maskedLine];
    state.paragraphStartLine = lineNumber;
    state.firstRawParagraphLine = rawLine;
    return;
  }
  const startsTable =
    state.paragraphLines.length === 1 &&
    state.firstRawParagraphLine.includes("|") &&
    GFM_TABLE_SEPARATOR_RE.test(rawLine);
  if (startsTable || isParagraphInterruptingBlock(rawLine)) {
    state.paragraphLines = [];
    state.inNonParagraphBlock = true;
    return;
  }
  state.paragraphLines.push(maskedLine);
}

function processHeadingLine({ rawLine, maskedLine, kind, lineNumber }, state, context) {
  if (kind === LINE_KIND.BLANK || kind === LINE_KIND.IGNORED) {
    state.paragraphLines = [];
    state.inNonParagraphBlock = false;
    return;
  }

  if (kind === LINE_KIND.ATX) {
    state.paragraphLines = [];
    state.inNonParagraphBlock = false;
    const maskedAtx = HEADING_RE.exec(maskedLine);
    if (maskedAtx) {
      context.headings.push(
        createHeadingRecord({
          level: maskedAtx[1].length,
          rawText: maskedAtx[2].trim(),
          line: lineNumber,
          style: HEADING_STYLE.ATX,
          slug: context.slug,
        }),
      );
    }
    return;
  }

  if (state.paragraphLines.length > 0) {
    const setextMatch = SETEXT_UNDERLINE_RE.exec(rawLine);
    if (setextMatch) {
      const rawText = state.paragraphLines
        .map((item) => item.trim())
        .filter(Boolean)
        .join(" ");
      const startLine = state.paragraphStartLine;
      state.paragraphLines = [];
      state.inNonParagraphBlock = false;
      if (rawText.length > 0) {
        context.headings.push(
          createHeadingRecord({
            level: SETEXT_LEVEL[setextMatch[1][0]],
            rawText,
            line: startLine,
            style: HEADING_STYLE.SETEXT,
            slug: context.slug,
          }),
        );
      }
      return;
    }
  }

  if (THEMATIC_BREAK_RE.test(rawLine)) {
    state.paragraphLines = [];
    state.inNonParagraphBlock = false;
    return;
  }

  updateParagraphState(rawLine, maskedLine, lineNumber, state);
}

export function extractHeadings(text) {
  const { rawLines, maskedLines, kinds } = analyzeMarkdownLines(text);
  const slug = createSlugger();
  const headings = [];
  const state = {
    paragraphLines: [],
    paragraphStartLine: 0,
    firstRawParagraphLine: "",
    inNonParagraphBlock: false,
  };

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    processHeadingLine(
      {
        rawLine: rawLines[idx],
        maskedLine: maskedLines[idx],
        kind: kinds[idx],
        lineNumber: idx + 1,
      },
      state,
      { slug, headings },
    );
  }

  return headings;
}

function splitLinkTarget(target) {
  const hashIdx = target.indexOf("#");
  if (hashIdx === -1) {
    return { filePart: target, anchor: "" };
  }
  return {
    filePart: target.slice(0, hashIdx),
    anchor: target.slice(hashIdx + 1),
  };
}

function normalizeRefLabel(label) {
  return label.replaceAll(INLINE_COMMENT_BOUNDARY, "").trim().toLowerCase().replace(/\s+/gu, " ");
}

function parseLinkReferenceDefinitions(maskedLines) {
  const definitions = new Map();
  const definitionLines = new Set();

  for (let idx = 0; idx < maskedLines.length; idx += 1) {
    const match = LINK_REF_DEF_RE.exec(maskedLines[idx]);
    if (!match) {
      continue;
    }
    definitionLines.add(idx);
    const key = normalizeRefLabel(match[1]);
    const target = (match[2] ?? match[3] ?? "").trim();
    if (key.length > 0 && target.length > 0 && !definitions.has(key)) {
      definitions.set(key, target);
    }
  }
  return { definitions, definitionLines };
}

function pushRelativeLink(links, { label, rawTarget, line }) {
  if (rawTarget.length === 0 || EXTERNAL_SCHEME_RE.test(rawTarget)) {
    return;
  }
  const { filePart, anchor } = splitLinkTarget(rawTarget);
  links.push({
    label: label.replaceAll(INLINE_COMMENT_BOUNDARY, ""),
    target: rawTarget,
    filePart,
    anchor,
    line,
  });
}

function extractInlineLinksFromLine(line, lineNumber, links) {
  return replaceInlineLinks(line, ({ isImage, label, rawTarget, length }) => {
    if (!isImage) {
      pushRelativeLink(links, { label, rawTarget, line: lineNumber });
    }
    return " ".repeat(length);
  });
}

function extractReferenceLinksFromLine(line, lineNumber, definitions, links) {
  if (definitions.size === 0) {
    return;
  }
  const afterFullAndCollapsed = line.replace(
    FULL_OR_COLLAPSED_REF_RE,
    (full, bang, label, rawRef) => {
      const refKey = normalizeRefLabel(rawRef || label);
      const rawTarget = definitions.get(refKey);
      if (rawTarget === undefined) {
        return full;
      }
      if (bang !== "!") {
        pushRelativeLink(links, { label, rawTarget, line: lineNumber });
      }
      return " ".repeat(full.length);
    },
  );

  for (const match of afterFullAndCollapsed.matchAll(SHORTCUT_REF_RE)) {
    const isImage = match[1] === "!";
    const label = match[2];
    const rawTarget = definitions.get(normalizeRefLabel(label));
    if (!isImage && rawTarget !== undefined) {
      pushRelativeLink(links, { label, rawTarget, line: lineNumber });
    }
  }
}

export function extractRelativeLinks(text) {
  const { maskedLines } = analyzeMarkdownLines(text, { preserveCommentBoundary: true });
  const { definitions, definitionLines } = parseLinkReferenceDefinitions(maskedLines);
  const links = [];

  for (let idx = 0; idx < maskedLines.length; idx += 1) {
    if (definitionLines.has(idx)) {
      continue;
    }
    const lineNumber = idx + 1;
    const withoutCode = maskedLines[idx].replace(INLINE_CODE_RE, (m) => " ".repeat(m.length));
    const afterInline = extractInlineLinksFromLine(withoutCode, lineNumber, links);
    extractReferenceLinksFromLine(afterInline, lineNumber, definitions, links);
  }

  return links;
}

export function normalizeTermKey(term) {
  return term.trim().toLowerCase().replace(/\s+/gu, " ");
}

export function escapeRegExp(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
