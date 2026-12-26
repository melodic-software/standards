const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/u;
const HEADING_RE = /^[ ]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/u;
const MARKDOWN_LINK_RE =
  /(!?)\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/gu;
const INLINE_CODE_RE = /`+[^`\n]*`+/gu;
const EXTERNAL_SCHEME_RE = /^(?:https?:|mailto:|tel:|data:|javascript:)/iu;

export function maskFencedCodeBlocks(text) {
  const lines = text.split(/\r?\n/u);
  const masked = [];
  let fenceChar = "";
  let fenceLength = 0;

  for (const line of lines) {
    if (fenceChar === "") {
      const openMatch = FENCE_OPEN_RE.exec(line);
      if (openMatch) {
        fenceChar = openMatch[1][0];
        fenceLength = openMatch[1].length;
        masked.push("");
        continue;
      }
      masked.push(line);
      continue;
    }

    const closePattern = new RegExp(`^[ ]{0,3}${fenceChar}{${fenceLength},}[ \\t]*$`, "u");
    if (closePattern.test(line)) {
      fenceChar = "";
      fenceLength = 0;
    }
    masked.push("");
  }

  return masked;
}

export function stripInlineMarkdown(text) {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/<\/?[A-Za-z][^>]*>/gu, "")
    .replace(/(\*\*|__|~~|\*|_)/gu, "")
    .trim();
}

export function githubHeadingSlug(headingText) {
  const plain = stripInlineMarkdown(headingText).toLowerCase();
  const stripped = plain.replace(/[^\p{L}\p{N}\s_-]/gu, "");
  return stripped.replace(/ /gu, "-");
}

export function createSlugger() {
  const counts = new Map();
  return function slug(headingText) {
    const base = githubHeadingSlug(headingText);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen}`;
  };
}

export function extractHeadings(text) {
  const lines = maskFencedCodeBlocks(text);
  const slug = createSlugger();
  const headings = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const match = HEADING_RE.exec(lines[idx]);
    if (!match) {
      continue;
    }
    const level = match[1].length;
    const rawText = match[2].trim();
    const cleanText = stripInlineMarkdown(rawText);
    headings.push({
      level,
      rawText,
      text: cleanText,
      slug: slug(rawText),
      line: idx + 1,
    });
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

export function extractRelativeLinks(text, lineOffset = 0) {
  const lines = maskFencedCodeBlocks(text);
  const links = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const withoutInlineCode = lines[idx].replace(INLINE_CODE_RE, "");
    for (const match of withoutInlineCode.matchAll(MARKDOWN_LINK_RE)) {
      const isImage = match[1] === "!";
      const label = match[2];
      const rawTarget = (match[3] ?? match[4] ?? "").trim();
      if (isImage || rawTarget.length === 0 || EXTERNAL_SCHEME_RE.test(rawTarget)) {
        continue;
      }
      const { filePart, anchor } = splitLinkTarget(rawTarget);
      links.push({
        label,
        target: rawTarget,
        filePart,
        anchor,
        line: idx + 1 + lineOffset,
      });
    }
  }

  return links;
}

export function normalizeTermKey(term) {
  return term.trim().toLowerCase().replace(/\s+/gu, " ");
}

export function escapeRegExp(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
