import { extractRelativeLinks, LINK_REF_DEF_RE, replaceInlineLinks } from "./markdown-links.mjs";
import {
  analyzeMarkdownLines,
  BLOCK_QUOTE_RE,
  HEADING_RE,
  HTML_BLOCK_START_RE,
  INDENTED_CODE_RE,
  isParagraphInterruptingBlock,
  LINE_KIND,
  maskIgnoredMarkdown,
  maskInlineInText,
  ORDERED_LIST_ITEM_RE,
  SETEXT_UNDERLINE_RE,
  THEMATIC_BREAK_RE,
  UNORDERED_LIST_ITEM_RE,
} from "./markdown-mask.mjs";

export { extractRelativeLinks, maskIgnoredMarkdown };

export const HEADING_STYLE = Object.freeze({
  ATX: "atx",
  SETEXT: "setext",
});

const SETEXT_LEVEL = Object.freeze({
  "=": 1,
  "-": 2,
});

const GFM_TABLE_SEPARATOR_RE =
  /^[ ]{0,3}(?:\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?|\|\s*:?-+:?\s*\|)[ \t]*$/u;

const STRONG_STAR_RE = /\*\*(\S(?:[^*]*?\S)?)\*\*/gu;
const EM_STAR_RE = /\*(\S(?:[^*]*?\S)?)\*/gu;
const STRIKE_RE = /~~(\S(?:[^~]*?\S)?)~~/gu;
const STRONG_UNDER_RE = /(^|[^\p{L}\p{N}_])__(\S(?:[\s\S]*?\S)?)__(?=$|[^\p{L}\p{N}_])/gu;
const EM_UNDER_RE = /(^|[^\p{L}\p{N}_])_(\S(?:[\s\S]*?\S)?)_(?=$|[^\p{L}\p{N}_])/gu;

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

export function normalizeTermKey(term) {
  return term.trim().toLowerCase().replace(/\s+/gu, " ");
}

export function escapeRegExp(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
