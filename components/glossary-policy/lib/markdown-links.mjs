import { analyzeMarkdownLines, INLINE_COMMENT_BOUNDARY } from "./markdown-mask.mjs";

export const LINK_REF_DEF_RE =
  /^[ ]{0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]+)>|(\S+))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/u;
const FULL_OR_COLLAPSED_REF_RE = /(!?)\[([^\]\n]+)\]\[([^\]\n]*)\]/gu;
const SHORTCUT_REF_RE = /(!?)\[([^\]\n]+)\](?![\s]*[(:[])/gu;
const INLINE_CODE_RE = /`+[^`\n]*`+/gu;
const EXTERNAL_SCHEME_RE = /^(?:https?:|mailto:|tel:|data:|javascript:)/iu;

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

export function replaceInlineLinks(line, onMatch) {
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
