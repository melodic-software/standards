const COMMENT_OR_QUOTED_TEXT_RE =
  /(?<!\S)#.*|(?=["'])(?<=(?:^|[-:?,[{]\s|[[{,]|["'\]}]\s*:|\s[&!]\S*\s)\s*)(?:'(?:[^']+|'')*'?|"(?:[^"\\]+|\\[\s\S]?)*"?)|(?<=\n[ \t]*)(?:'(?:[^'\n]|'')*'|"(?:[^"\\\n]|\\.)*")(?=[ \t]*:(?:\s|$))/gu;

export function findYamlComments(lines) {
  const masked = lines
    .join("\n")
    .replace(COMMENT_OR_QUOTED_TEXT_RE, (text) =>
      text.startsWith("#") ? text : text.replaceAll("#", "_"),
    )
    .split("\n");
  return masked.map((line) => line.search(/(?<!\S)#/u));
}

export function stripYamlCommentsFromLines(rawLines) {
  const comments = findYamlComments(rawLines);
  return rawLines
    .map((line, index) => (comments[index] < 0 ? line : line.slice(0, comments[index]).trimEnd()))
    .filter((line) => line.trim().length > 0);
}

function isWrappedSingleQuoted(text) {
  if (text.length < 2 || !text.startsWith("'") || !text.endsWith("'")) return false;
  for (let i = 1; i < text.length - 1; i += 1) {
    if (text[i] !== "'") continue;
    if (text[i + 1] !== "'") return false;
    i += 1;
  }
  return true;
}

function isWrappedDoubleQuoted(text) {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return false;
  for (let i = 1; i < text.length - 1; i += 1) {
    if (text[i] === "\\") {
      i += 1;
      continue;
    }
    if (text[i] === '"') return false;
  }
  return true;
}

export function unwrapYamlScalarQuotes(raw) {
  const trimmed = raw.trim();
  if (isWrappedSingleQuoted(trimmed)) return trimmed.slice(1, -1).replaceAll("''", "'");
  if (isWrappedDoubleQuoted(trimmed)) return trimmed.slice(1, -1).replace(/\\(.)/gu, "$1");
  return trimmed;
}

function readGhaStringLiteral(expr, startIndex) {
  let content = "";
  let i = startIndex + 1;
  while (i < expr.length) {
    if (expr[i] === "'") {
      if (expr[i + 1] === "'") {
        content += "'";
        i += 2;
        continue;
      }
      return { content, nextIndex: i + 1 };
    }
    content += expr[i];
    i += 1;
  }
  return { content, nextIndex: expr.length };
}

const FORMAT_TOKEN_RE = /\{\{|\}\}|\{(\d+)\}/gu;

function countFormatPlaceholders(formatTemplate) {
  const indices = [...formatTemplate.matchAll(FORMAT_TOKEN_RE)].flatMap(([, index]) =>
    index ? [Number(index)] : [],
  );
  return new Set(indices).size;
}

function skipWhitespace(text, index) {
  let cursor = index;
  while (cursor < text.length && /\s/u.test(text[cursor] ?? "")) cursor += 1;
  return cursor;
}

function inspectFormatCallAt(expr, startIndex) {
  const prev = startIndex > 0 ? expr[startIndex - 1] : "";
  let end = startIndex + 1;
  while (end < expr.length && /[A-Za-z0-9_-]/u.test(expr[end] ?? "")) end += 1;
  const ident = expr.slice(startIndex, end);
  if (ident.toLowerCase() !== "format" || /[A-Za-z0-9_.-]/u.test(prev ?? "")) {
    return { nextIndex: end, packed: 0 };
  }
  const openParen = skipWhitespace(expr, end);
  if (expr[openParen] !== "(") return { nextIndex: end, packed: 0 };
  const firstArg = skipWhitespace(expr, openParen + 1);
  if (expr[firstArg] !== "'") return { nextIndex: openParen + 1, packed: 0 };
  const parsed = readGhaStringLiteral(expr, firstArg);
  const count = countFormatPlaceholders(parsed.content);
  return { nextIndex: parsed.nextIndex, packed: count >= 2 ? count : 0 };
}

export function countPackedFormatPlaceholders(rawExpression) {
  const expr = unwrapYamlScalarQuotes(rawExpression);
  let packedPlaceholders = 0;
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === "'") {
      i = readGhaStringLiteral(expr, i).nextIndex;
    } else if (/[A-Za-z_]/u.test(ch ?? "")) {
      const step = inspectFormatCallAt(expr, i);
      packedPlaceholders += step.packed;
      i = step.nextIndex;
    } else {
      i += 1;
    }
  }
  return packedPlaceholders;
}
