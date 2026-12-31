import { extractRelativeLinks, replaceInlineLinks } from "./markdown-links.mjs";
import {
  analyzeMarkdownLines,
  HEADING_RE,
  LINE_KIND,
  maskIgnoredMarkdown,
  maskInlineInText,
} from "./markdown-mask.mjs";

export { extractRelativeLinks, maskIgnoredMarkdown };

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

export function extractHeadings(text) {
  const { maskedLines, kinds } = analyzeMarkdownLines(text);
  return maskedLines.flatMap((maskedLine, index) => {
    const heading = kinds[index] === LINE_KIND.ATX && HEADING_RE.exec(maskedLine);
    if (!heading) return [];
    const [, marker, content] = heading;
    return [{ level: marker.length, text: stripInlineMarkdown(content), line: index + 1 }];
  });
}

export function normalizeTermKey(term) {
  return term.trim().toLowerCase().replace(/\s+/gu, " ");
}

export function escapeRegExp(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
