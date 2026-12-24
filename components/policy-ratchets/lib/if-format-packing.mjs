function advanceQuotedIndex(line, index, state) {
  const ch = line[index];
  if (state.quote === "'") {
    if (ch !== "'") return index;
    if (line[index + 1] === "'") return index + 1;
    state.quote = null;
    return index;
  }
  if (ch === "\\" && index + 1 < line.length) return index + 1;
  if (ch === '"') {
    state.quote = null;
    state.allowDouble = false;
  }
  return index;
}

function isYamlCommentStart(line, index) {
  return line[index] === "#" && (index === 0 || /\s/u.test(line[index - 1] ?? ""));
}

function stripSingleLineComment(line, state) {
  for (let i = 0; i < line.length; i += 1) {
    if (state.quote !== null) {
      i = advanceQuotedIndex(line, i, state);
      continue;
    }
    const ch = line[i];
    if (ch === "'") state.quote = "'";
    else if (ch === '"' && state.allowDouble) state.quote = '"';
    else if (isYamlCommentStart(line, i)) return line.slice(0, i).trimEnd();
  }
  return line;
}

export function stripYamlCommentsFromLines(rawLines) {
  const firstNonEmpty = rawLines.find((line) => line.trim().length > 0) ?? "";
  const state = { quote: null, allowDouble: firstNonEmpty.trimStart().startsWith('"') };
  const cleaned = [];
  for (const line of rawLines) {
    const stripped = stripSingleLineComment(line, state);
    if (stripped.trim().length > 0) cleaned.push(stripped);
  }
  return cleaned;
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

function countFormatPlaceholders(formatTemplate) {
  const indices = new Set();
  for (let i = 0; i < formatTemplate.length; i += 1) {
    const ch = formatTemplate[i];
    if (ch === "{" && formatTemplate[i + 1] === "{") {
      i += 1;
      continue;
    }
    if (ch === "}" && formatTemplate[i + 1] === "}") {
      i += 1;
      continue;
    }
    if (ch !== "{") continue;
    let end = i + 1;
    while (
      end < formatTemplate.length &&
      formatTemplate[end] >= "0" &&
      formatTemplate[end] <= "9"
    ) {
      end += 1;
    }
    if (end > i + 1 && formatTemplate[end] === "}") {
      indices.add(Number(formatTemplate.slice(i + 1, end)));
      i = end;
    }
  }
  return indices.size;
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
