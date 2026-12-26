const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/u;
const HEADING_RE = /^[ ]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/u;
const LINK_REF_DEF_RE =
  /^[ ]{0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]+)>|(\S+))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/u;
const INLINE_LINK_RE =
  /(!?)\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/gu;
const FULL_OR_COLLAPSED_REF_RE = /(!?)\[([^\]\n]+)\]\[([^\]\n]*)\]/gu;
const SHORTCUT_REF_RE = /(!?)\[([^\]\n]+)\](?![\s]*[(:[])/gu;
const INLINE_CODE_RE = /`+[^`\n]*`+/gu;
const EXTERNAL_SCHEME_RE = /^(?:https?:|mailto:|tel:|data:|javascript:)/iu;

const STRONG_STAR_RE = /\*\*(\S(?:[^*]*?\S)?)\*\*/gu;
const EM_STAR_RE = /\*(\S(?:[^*]*?\S)?)\*/gu;
const STRIKE_RE = /~~(\S(?:[^~]*?\S)?)~~/gu;
const STRONG_UNDER_RE = /(^|[^\p{L}\p{N}_])__(\S(?:[\s\S]*?\S)?)__(?=$|[^\p{L}\p{N}_])/gu;
const EM_UNDER_RE = /(^|[^\p{L}\p{N}_])_(\S(?:[\s\S]*?\S)?)_(?=$|[^\p{L}\p{N}_])/gu;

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
  const codeSpans = [];
  const protectedCode = text.replace(/`([^`]+)`/gu, (_, inner) => {
    const token = `\uE000CODE${codeSpans.length}\uE001`;
    codeSpans.push(inner);
    return token;
  });

  const withoutLinksAndHtml = protectedCode
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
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

function normalizeRefLabel(label) {
  return label.trim().toLowerCase().replace(/\s+/gu, " ");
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
  links.push({ label, target: rawTarget, filePart, anchor, line });
}

function extractInlineLinksFromLine(line, lineNumber, links) {
  return line.replace(INLINE_LINK_RE, (full, bang, label, angleTarget, bareTarget) => {
    const rawTarget = (angleTarget ?? bareTarget ?? "").trim();
    if (bang !== "!") {
      pushRelativeLink(links, { label, rawTarget, line: lineNumber });
    }
    return " ".repeat(full.length);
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
  const maskedLines = maskFencedCodeBlocks(text);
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
